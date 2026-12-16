import { normalizeCnr } from '../core/ecourts-sync-core.js';
import {
  applyEcourtsSyncPlanToRepo,
  fetchAndPlanEcourtsSync,
  isEcourtsConfigured,
  loadEcourtsConfig,
  planOfficialEcourtsTextSync,
} from '../data/ecourts-sync-service.js';
import type { LegalCaseRepository } from '../data/legal-case-repo.js';
import type { EcourtsSyncPlan } from '../types/legal.js';
import { clearNode, el, makeId, showToast } from '../ui/dom-utils.js';
import { registerModalBack, unregisterModalBack } from '../ui/nav-history.js';

export function openEcourtsCaseSyncModal(params: {
  repo: LegalCaseRepository;
  caseId: string;
  onSynced?: () => void;
  onOpenSettings?: () => void;
}): void {
  const { repo, caseId, onSynced, onOpenSettings } = params;
  const bundle = repo.getCaseBundle(caseId);
  if (!bundle) {
    showToast('Case not found');
    return;
  }

  const backdrop = el('div', { className: 'modal-backdrop' });
  const box = el('div', { className: 'modal' });
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);

  const modalId = makeId('ecourts-modal');
  let isClosed = false;
  const closeModal = (fromPopstate: boolean = false): void => {
    if (isClosed) return;
    isClosed = true;
    unregisterModalBack(modalId, fromPopstate);
    backdrop.remove();
  };
  registerModalBack(modalId, () => closeModal(true));
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) closeModal();
  });

  const config = loadEcourtsConfig();
  const validCnr = normalizeCnr(bundle.legalCase.cnr);

  if (!validCnr) {
    box.appendChild(
      el('div', {},
        el('div', { className: 'card-header' },
          el('div', { className: 'card-title' }, 'Verified eCourts Sync'),
          el('button', { className: 'btn btn-sm', onClick: () => closeModal() }, 'Close'),
        ),
        el('div', { className: 'alert alert-danger' },
          `Invalid or missing 16-character CNR (${bundle.legalCase.cnr || 'Empty'}). Edit Case Overview to add a valid CNR (e.g. MHCC010012342024).`,
        ),
      ),
    );
    return;
  }

  const proxyReady = isEcourtsConfigured(config);
  let mode: 'live' | 'official' = proxyReady ? 'live' : 'official';
  let plan: EcourtsSyncPlan | null = null;
  let loading = false;
  let errorMsg = '';
  let importHearings = true;
  let pastedText = '';

  const renderPlanSection = (currentPlan: EcourtsSyncPlan): HTMLElement => {
    const wrap = el('div', { style: 'margin-top:10px;' });

    if (currentPlan.incoming.rawWarnings.length > 0) {
      wrap.appendChild(el('div', { className: 'alert alert-warn' }, currentPlan.incoming.rawWarnings.join(' · ')));
    }

    wrap.appendChild(
      el('div', { className: 'kv-grid', style: 'margin-bottom:10px;' },
        kv('Next Hearing Date', currentPlan.incoming.nextHearingDate ?? 'Not listed'),
        kv('eCourts Stage', currentPlan.incoming.caseStage ?? 'Not listed'),
        kv('eCourts Status', currentPlan.incoming.caseStatus ?? 'Pending'),
        kv('Judge / CR', [currentPlan.incoming.courtroom ? `CR ${currentPlan.incoming.courtroom}` : '', currentPlan.incoming.judgeName || ''].filter(Boolean).join(' · ') || 'Not listed'),
      ),
    );

    if (currentPlan.fieldChanges.length === 0) {
      wrap.appendChild(el('div', { className: 'alert alert-info' }, 'All case identity & date fields already match eCourts data.'));
    } else {
      const table = el('table', { className: 'table' },
        el('thead', {},
          el('tr', {},
            el('th', {}, 'Apply'),
            el('th', {}, 'Field'),
            el('th', {}, 'Current Local Value'),
            el('th', {}, 'eCourts Value'),
          ),
        ),
        el('tbody', {},
          ...currentPlan.fieldChanges.map((diff) => {
            const cb = el('input', { type: 'checkbox', checked: diff.selected });
            cb.addEventListener('change', () => { diff.selected = cb.checked; });
            return el('tr', {},
              el('td', {}, cb),
              el('td', {}, diff.label),
              el('td', {}, diff.currentValue),
              el('td', { style: 'font-weight:600;' }, diff.incomingValue),
            );
          }),
        ),
      );
      wrap.appendChild(el('div', { style: 'margin-top:8px;' },
        el('div', { className: 'card-sub', style: 'margin-bottom:4px;font-weight:600;' }, `Detected Field Updates (${currentPlan.fieldChanges.length})`),
        table,
      ));
    }

    const totalHearingChanges = currentPlan.newHearings.length + currentPlan.updatedHearings.length;
    if (totalHearingChanges > 0) {
      const hrCb = el('input', { type: 'checkbox', checked: importHearings });
      hrCb.addEventListener('change', () => { importHearings = hrCb.checked; });
      wrap.appendChild(
        el('div', { style: 'margin-top:12px;' },
          el('label', { style: 'display:flex;align-items:center;gap:6px;font-weight:600;margin-bottom:6px;' },
            hrCb,
            `Sync Hearing History (${currentPlan.newHearings.length} new, ${currentPlan.updatedHearings.length} updated)`,
          ),
          el('table', { className: 'table' },
            el('thead', {},
              el('tr', {},
                el('th', {}, 'Date'),
                el('th', {}, 'Status'),
                el('th', {}, 'Purpose / Business'),
                el('th', {}, 'Next Date'),
              ),
            ),
            el('tbody', {},
              ...[...currentPlan.newHearings, ...currentPlan.updatedHearings.map((u) => u.item)].slice(-8).map((h) =>
                el('tr', {},
                  el('td', {}, h.hearingDate),
                  el('td', {}, h.status),
                  el('td', {}, [h.purpose, h.businessSummary].filter(Boolean).join(' — ') || '—'),
                  el('td', {}, h.nextHearingDate ?? '—'),
                ),
              ),
            ),
          ),
        ),
      );
    }

    if (currentPlan.orders.length > 0) {
      wrap.appendChild(
        el('div', { style: 'margin-top:12px;' },
          el('div', { className: 'card-sub', style: 'margin-bottom:4px;font-weight:600;' }, `Recent Court Orders (${currentPlan.orders.length})`),
          ...currentPlan.orders.slice(0, 5).map((ord) =>
            el('div', { className: 'list-item', style: 'padding:6px 0;display:flex;justify-content:space-between;gap:8px;' },
              el('div', {}, `${ord.orderDate} — ${ord.orderType || 'Order'}${ord.summary ? `: ${ord.summary.slice(0, 120)}` : ''}`),
              ord.pdfUrl
                ? el('a', { href: ord.pdfUrl, target: '_blank', rel: 'noopener noreferrer', className: 'btn btn-sm' }, 'Order PDF')
                : null,
            ),
          ),
        ),
      );
    }

    wrap.appendChild(
      el('div', { className: 'row-actions', style: 'margin-top:14px;' },
        el('button', {
          className: 'btn btn-primary btn-sm',
          onClick: () => {
            const selectedFields = currentPlan.fieldChanges.filter((d) => d.selected).map((d) => d.field);
            const res = applyEcourtsSyncPlanToRepo(repo, caseId, currentPlan, {
              selectedFields,
              importHearings,
            });
            showToast(`eCourts Verified Sync applied: ${res.updatedFields} fields, ${res.addedHearings} new hearings, ${res.updatedHearings} updated.`);
            onSynced?.();
            closeModal();
          },
        }, 'Apply Verified Updates'),
        mode === 'live' ? el('button', { className: 'btn btn-sm', onClick: () => { void runLiveFetch(true); } }, 'Force Live Refresh') : null,
        el('button', { className: 'btn btn-sm', onClick: () => closeModal() }, 'Cancel'),
      ),
    );

    return wrap;
  };

  const render = (): void => {
    clearNode(box);
    box.appendChild(
      el('div', { className: 'card-header' },
        el('div', {},
          el('div', { className: 'card-title' }, `Verified eCourts Sync — ${validCnr}`),
          el('div', { className: 'card-sub' }, `${bundle.legalCase.caseNumber}`),
        ),
        el('button', { className: 'btn btn-sm', onClick: () => closeModal() }, 'Close'),
      ),
    );

    // Mode Tabs: Live Auto API Sync vs Official Free Instant Paste Sync
    box.appendChild(
      el('div', { className: 'tabs', style: 'margin-bottom:10px;' },
        el('button', {
          className: `tab${mode === 'live' ? ' active' : ''}`,
          onClick: () => {
            mode = 'live';
            errorMsg = '';
            plan = null;
            if (proxyReady) void runLiveFetch(false);
            else render();
          },
        }, `Live API Auto-Sync${proxyReady ? ' ✓' : ''}`),
        el('button', {
          className: `tab${mode === 'official' ? ' active' : ''}`,
          onClick: () => {
            mode = 'official';
            errorMsg = '';
            loading = false;
            plan = null;
            render();
          },
        }, 'Official eCourts Free Sync (Instant)'),
      ),
    );

    if (mode === 'live') {
      if (!proxyReady) {
        box.appendChild(
          el('div', { className: 'alert alert-warn' },
            'Live Auto API Proxy is not configured yet. Set your Cloudflare Worker Proxy URL in Settings → Verified eCourts Live API Sync, OR switch to "Official eCourts Free Sync (Instant)" tab right now for ₹0.',
          ),
        );
        box.appendChild(
          el('div', { className: 'row-actions', style: 'margin-top:8px;' },
            onOpenSettings ? el('button', {
              className: 'btn btn-primary btn-sm',
              onClick: () => { closeModal(); onOpenSettings(); },
            }, 'Open Settings') : null,
            el('button', {
              className: 'btn btn-success btn-sm',
              onClick: () => { mode = 'official'; render(); },
            }, 'Use Free Official eCourts Sync Now'),
          ),
        );
        return;
      }

      if (loading) {
        box.appendChild(el('div', { className: 'alert alert-info' }, `Fetching live case status, next hearing date, and orders via ${config.provider}...`));
        return;
      }

      if (errorMsg) {
        box.appendChild(el('div', { className: 'alert alert-danger' }, errorMsg));
        box.appendChild(
          el('div', { className: 'row-actions', style: 'margin-top:10px;' },
            el('button', { className: 'btn btn-primary btn-sm', onClick: () => { void runLiveFetch(false); } }, 'Retry Live Sync'),
            el('button', { className: 'btn btn-success btn-sm', onClick: () => { mode = 'official'; errorMsg = ''; render(); } }, 'Fallback to Free Official Sync'),
          ),
        );
        return;
      }

      if (plan) {
        box.appendChild(renderPlanSection(plan));
      }
      return;
    }

    // Mode: Official Free Instant Sync (100% working on Day 1 with services.ecourts.gov.in)
    const ta = el('textarea', {
      className: 'input',
      rows: '6',
      placeholder: 'On services.ecourts.gov.in, open your case → Select All (Ctrl+A / Long Press) → Copy → Paste here...',
      value: pastedText,
      onInput: (ev: Event) => { pastedText = (ev.target as HTMLTextAreaElement).value; },
    }) as HTMLTextAreaElement;
    ta.value = pastedText;

    box.appendChild(
      el('div', {},
        el('div', { className: 'alert alert-info', style: 'margin-bottom:8px;' },
          'Works 100% free with official services.ecourts.gov.in: 1) Tap "Open Official eCourts" (CNR auto-copied), 2) Solve CAPTCHA & open Case Status, 3) Select All → Copy → Paste below.',
        ),
        el('div', { className: 'row-actions', style: 'margin-bottom:8px;' },
          el('button', {
            className: 'btn btn-sm',
            onClick: () => {
              void navigator.clipboard?.writeText(validCnr).catch(() => {});
              showToast(`CNR ${validCnr} copied — paste in eCourts CNR search`);
              window.open('https://services.ecourts.gov.in/ecourtindia_v6/', '_blank', 'noopener,noreferrer');
            },
          }, '1. Open Official eCourts (Copy CNR)'),
          el('button', {
            className: 'btn btn-primary btn-sm',
            onClick: () => {
              if (!pastedText.trim()) {
                showToast('Paste the copied eCourts Case Status text first');
                return;
              }
              plan = planOfficialEcourtsTextSync(repo, caseId, pastedText);
              render();
            },
          }, '2. Parse & Verify Updates'),
        ),
        ta,
      ),
    );

    if (plan) {
      box.appendChild(renderPlanSection(plan));
    }
  };

  const runLiveFetch = async (forceRefresh: boolean): Promise<void> => {
    loading = true;
    errorMsg = '';
    plan = null;
    render();
    try {
      plan = await fetchAndPlanEcourtsSync(repo, caseId, config, fetch, forceRefresh);
    } catch (e) {
      errorMsg = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
      if (!isClosed) render();
    }
  };

  if (mode === 'live') {
    void runLiveFetch(false);
  } else {
    render();
  }
}

export function openEcourtsBulkSyncModal(params: {
  repo: LegalCaseRepository;
  onSynced?: () => void;
  onOpenSettings?: () => void;
}): void {
  const { repo, onSynced, onOpenSettings } = params;
  const config = loadEcourtsConfig();

  const backdrop = el('div', { className: 'modal-backdrop' });
  const box = el('div', { className: 'modal' });
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);

  const modalId = makeId('ecourts-bulk-modal');
  let isClosed = false;
  const closeModal = (fromPopstate: boolean = false): void => {
    if (isClosed) return;
    isClosed = true;
    unregisterModalBack(modalId, fromPopstate);
    backdrop.remove();
  };
  registerModalBack(modalId, () => closeModal(true));
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) closeModal();
  });

  if (!isEcourtsConfigured(config)) {
    box.appendChild(
      el('div', {},
        el('div', { className: 'card-header' },
          el('div', { className: 'card-title' }, 'Bulk eCourts Live Sync'),
          el('button', { className: 'btn btn-sm', onClick: () => closeModal() }, 'Close'),
        ),
        el('div', { className: 'alert alert-warn' },
          'Configure your eCourts Backend Proxy URL in Settings → Verified eCourts Live API Sync for 1-click Bulk Sync across all cases. For individual free sync right now, open any case and tap "Sync eCourts".',
        ),
        el('div', { className: 'row-actions', style: 'margin-top:10px;' },
          onOpenSettings ? el('button', {
            className: 'btn btn-primary btn-sm',
            onClick: () => { closeModal(); onOpenSettings(); },
          }, 'Open Settings') : null,
          el('button', { className: 'btn btn-sm', onClick: () => closeModal() }, 'Close'),
        ),
      ),
    );
    return;
  }

  const eligible = repo.listCases().filter(
    (b) => b.legalCase.category !== 'Closed' && normalizeCnr(b.legalCase.cnr) !== null,
  );

  interface BulkRow {
    caseId: string;
    caseNumber: string;
    cnr: string;
    status: 'Pending' | 'Syncing' | 'Ready' | 'No Changes' | 'Error';
    summary: string;
    plan?: EcourtsSyncPlan;
  }

  const rows: BulkRow[] = eligible.map((b) => ({
    caseId: b.legalCase.id,
    caseNumber: b.legalCase.caseNumber,
    cnr: normalizeCnr(b.legalCase.cnr) ?? b.legalCase.cnr,
    status: 'Pending',
    summary: 'Queued',
  }));

  let running = false;

  const render = (): void => {
    clearNode(box);
    const readyRows = rows.filter((r) => r.status === 'Ready' && r.plan);
    box.appendChild(
      el('div', { className: 'card-header' },
        el('div', {},
          el('div', { className: 'card-title' }, `Bulk eCourts Sync (${rows.length} Active Cases with Valid CNR)`),
          el('div', { className: 'card-sub' }, `Provider: ${config.provider} · Verifies every diff before applying`),
        ),
        el('button', { className: 'btn btn-sm', onClick: () => closeModal() }, 'Close'),
      ),
    );

    if (rows.length === 0) {
      box.appendChild(el('div', { className: 'alert alert-info' }, 'No active (non-Closed) cases with a valid 16-character CNR found.'));
      return;
    }

    box.appendChild(
      el('table', { className: 'table' },
        el('thead', {},
          el('tr', {},
            el('th', {}, 'Case No'),
            el('th', {}, 'CNR'),
            el('th', {}, 'Status'),
            el('th', {}, 'Summary'),
          ),
        ),
        el('tbody', {},
          ...rows.map((r) =>
            el('tr', {},
              el('td', {}, r.caseNumber),
              el('td', {}, r.cnr),
              el('td', {}, r.status),
              el('td', {}, r.summary),
            ),
          ),
        ),
      ),
    );

    box.appendChild(
      el('div', { className: 'row-actions', style: 'margin-top:12px;' },
        el('button', {
          className: 'btn btn-primary btn-sm',
          disabled: running,
          onClick: () => { void runAll(); },
        }, running ? 'Syncing...' : 'Fetch All Live Updates'),
        readyRows.length > 0 ? el('button', {
          className: 'btn btn-success btn-sm',
          disabled: running,
          onClick: () => {
            let appliedCases = 0;
            for (const r of readyRows) {
              if (!r.plan) continue;
              applyEcourtsSyncPlanToRepo(repo, r.caseId, r.plan, {
                selectedFields: r.plan.fieldChanges.map((d) => d.field),
                importHearings: true,
              });
              appliedCases += 1;
            }
            showToast(`Applied verified eCourts updates to ${appliedCases} cases.`);
            onSynced?.();
            closeModal();
          },
        }, `Apply Updates (${readyRows.length} Cases)`) : null,
      ),
    );
  };

  const runAll = async (): Promise<void> => {
    running = true;
    render();
    for (const row of rows) {
      if (isClosed) break;
      row.status = 'Syncing';
      row.summary = 'Fetching...';
      render();
      try {
        const p = await fetchAndPlanEcourtsSync(repo, row.caseId, config);
        row.plan = p;
        const changes = p.fieldChanges.length + p.newHearings.length + p.updatedHearings.length;
        if (changes > 0) {
          row.status = 'Ready';
          row.summary = `${p.fieldChanges.length} fields, ${p.newHearings.length} new hearings${p.incoming.nextHearingDate ? ` (Next: ${p.incoming.nextHearingDate})` : ''}`;
        } else {
          row.status = 'No Changes';
          row.summary = p.incoming.nextHearingDate ? `Up to date (Next: ${p.incoming.nextHearingDate})` : 'Up to date';
        }
      } catch (e) {
        row.status = 'Error';
        row.summary = e instanceof Error ? e.message.slice(0, 90) : 'Failed';
      }
      if (!isClosed) render();
    }
    running = false;
    if (!isClosed) render();
  };

  render();
}

function kv(label: string, value: string): HTMLElement {
  return el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, label), el('div', { className: 'kv-v' }, value));
}
