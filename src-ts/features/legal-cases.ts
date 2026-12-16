import { buildCaseFinancialSummary, formatRupeesFromPaise, validateCaseFinancialInput } from '../core/legal-case-engine.js';
import type { LegalCaseRepository } from '../data/legal-case-repo.js';
import type { CaseCategory, LegalCase } from '../types/legal.js';
import { clearNode, el, makeId, showToast, todayIso } from '../ui/dom-utils.js';
import { mountVirtualList } from '../ui/virtual-list.js';
import { openEcourtsBulkSyncModal } from './legal-ecourts-sync.js';
import { openSmartPdfImportModal } from './legal-pdf-import.js';

export function renderCasesDashboard(params: {
  container: HTMLElement;
  repo: LegalCaseRepository;
  onOpenCase: (caseId: string) => void;
  onOpenCalendar: () => void;
  onOpenTasks: () => void;
  onOpenReports: (caseId?: string) => void;
  onOpenSettings: () => void;
}): () => void {
  const { container, repo, onOpenCase, onOpenCalendar, onOpenTasks, onOpenReports, onOpenSettings } = params;
  let activeCategory: 'All Cases' | CaseCategory = 'All Cases';
  let searchQuery = '';
  let showSearch = false;
  let showNewForm = false;
  let courtFilter = '';
  let yearFilter = '';
  let showFilters = false;
  let cleanupVirtual: (() => void) | null = null;

  const render = (): void => {
    if (cleanupVirtual) { cleanupVirtual(); cleanupVirtual = null; }
    clearNode(container);

    const allBundles = repo.listCases();
    const today = todayIso();
    let totalClaim = 0;
    let totalDecreed = 0;
    let totalRecovery = 0;
    let totalPendingCourt = 0;
    let hasAnyRecovery = false;
    let hasAnyCourtDeposit = false;
    let nextHearing: string | null = null;

    const summaries = new Map<string, ReturnType<typeof buildCaseFinancialSummary>>();
    for (const b of allBundles) {
      const agreedFee = b.advocates.length > 0 ? b.advocates.reduce((s, a) => s + a.agreedTotalFeePaise, 0) : null;
      const sum = buildCaseFinancialSummary({
        legalCase: b.legalCase, asOfDate: today, recoveries: b.recoveries,
        deposits: b.courtDeposits, withdrawals: b.withdrawals, expenses: b.expenses,
        advocateAgreedFeePaise: agreedFee, feePayments: b.feePayments,
      });
      summaries.set(b.legalCase.id, sum);
      totalClaim += b.legalCase.claimAmountPaise;
      if (b.legalCase.decreePrincipalPaise) totalDecreed += b.legalCase.decreePrincipalPaise;
      if (sum.totalRecoveryPaise !== null) { totalRecovery += sum.totalRecoveryPaise; hasAnyRecovery = true; }
      if (sum.pendingInCourtPaise !== null) { totalPendingCourt += sum.pendingInCourtPaise; hasAnyCourtDeposit = true; }
      if (b.legalCase.nextHearingDate && b.legalCase.nextHearingDate >= today && (!nextHearing || b.legalCase.nextHearingDate < nextHearing)) {
        nextHearing = b.legalCase.nextHearingDate;
      }
    }

    // Main Screen Summary Bar (Section 3)
    container.appendChild(
      el('div', { className: 'summary-grid' },
        stat('Total Cases', String(allBundles.length)),
        stat('Total Claim', formatRupeesFromPaise(totalClaim)),
        stat('Decreed Principal', totalDecreed > 0 ? formatRupeesFromPaise(totalDecreed) : 'Not verified'),
        stat('Total Recovery', hasAnyRecovery ? formatRupeesFromPaise(totalRecovery) : 'Not verified'),
        stat('Pending in Court', hasAnyCourtDeposit ? formatRupeesFromPaise(totalPendingCourt) : 'Not verified'),
        stat('Next Hearing', nextHearing ?? 'None scheduled'),
      ),
    );

    // Main workspace actions
    container.appendChild(
      el('div', { className: 'action-grid' },
        el('button', { className: 'btn btn-primary', onClick: () => { showNewForm = !showNewForm; render(); } }, '+ New Case'),
        el('button', {
          className: 'btn btn-success',
          onClick: () => openSmartPdfImportModal({ repo, onClose: () => {}, onCaseCreated: (id) => onOpenCase(id) }),
        }, 'Smart PDF Import'),
        el('button', { className: 'btn', onClick: () => { showSearch = !showSearch; render(); } }, 'Search Cases'),
        el('button', { className: 'btn', onClick: () => { showFilters = !showFilters; render(); } }, 'Filters'),
        el('button', {
          className: 'btn btn-primary',
          onClick: () => openEcourtsBulkSyncModal({
            repo,
            onSynced: () => render(),
            onOpenSettings,
          }),
        }, 'Sync eCourts'),
        el('button', { className: 'btn', onClick: onOpenCalendar }, 'Hearing Calendar'),
        el('button', { className: 'btn', onClick: onOpenTasks }, 'Tasks & Deadlines'),
        el('button', { className: 'btn', onClick: () => onOpenReports() }, 'Legal Reports'),
        el('button', { className: 'btn', onClick: () => { activeCategory = 'Closed'; render(); } }, 'Closed Cases'),
        el('button', { className: 'btn', onClick: onOpenSettings }, 'Settings & Backup'),
      ),
    );

    const listSlot = el('div');

    if (showSearch) {
      const sIn = el('input', {
        className: 'input', value: searchQuery,
        placeholder: 'Search by Defendant Name, Case No, CNR, Advocate, or Office...',
        onInput: (ev: Event) => { searchQuery = (ev.target as HTMLInputElement).value; renderCaseListOnly(); },
      });
      container.appendChild(el('div', { className: 'card' }, sIn));
    }

    if (showFilters) {
      const cIn = el('input', { className: 'input', value: courtFilter, placeholder: 'Filter by Court Name', onInput: (ev: Event) => { courtFilter = (ev.target as HTMLInputElement).value; renderCaseListOnly(); } });
      const yIn = el('input', { className: 'input', value: yearFilter, placeholder: 'Filing Year (e.g. 2024)', onInput: (ev: Event) => { yearFilter = (ev.target as HTMLInputElement).value; renderCaseListOnly(); } });
      container.appendChild(el('div', { className: 'card' }, el('div', { className: 'form-grid' }, cIn, yIn)));
    }

    if (showNewForm) {
      renderManualNewCaseForm(container, repo, () => { showNewForm = false; render(); }, onOpenCase);
    }

    // 5 Case Category Tabs (Section 3)
    const cats: Array<'All Cases' | CaseCategory> = ['All Cases', 'Pending', 'Decreed', 'Execution', 'Closed'];
    container.appendChild(
      el('div', { className: 'tabs' },
        ...cats.map((cat) =>
          el('button', {
            className: `tab${activeCategory === cat ? ' active' : ''}`,
            onClick: () => { activeCategory = cat; render(); },
          }, cat),
        ),
      ),
    );

    container.appendChild(listSlot);

    function renderCaseListOnly(): void {
      if (cleanupVirtual) { cleanupVirtual(); cleanupVirtual = null; }
      clearNode(listSlot);
      const filtered = allBundles.filter((b) => {
        const c = b.legalCase;
        if (activeCategory !== 'All Cases' && c.category !== activeCategory) return false;
        if (courtFilter.trim() && !c.courtName.toLowerCase().includes(courtFilter.trim().toLowerCase())) return false;
        if (yearFilter.trim() && !c.filingDate.startsWith(yearFilter.trim())) return false;
        if (searchQuery.trim()) {
          const hay = [
            c.primaryDefendantName, c.caseNumber, c.cnr, c.courtName,
            ...b.advocates.map((a) => a.name),
            ...c.defendants.map((d) => d.officeAddress ?? ''),
          ].join(' ').toLowerCase();
          if (!hay.includes(searchQuery.trim().toLowerCase())) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        listSlot.appendChild(
          el('div', { className: 'card' },
            el('div', { className: 'card-title' }, 'No Civil Court Cases yet'),
            el('div', { className: 'card-sub', style: 'margin:6px 0 10px;' }, 'Upload a real Plaint/Judgment PDF using Smart PDF Import, add manually, or load a sample case to verify calculations.'),
            el('button', {
              className: 'btn btn-sm',
              onClick: () => {
                seedSampleJudgmentCase(repo);
                showToast('Sample case loaded (Shashikant D. Ghadigaonkar)');
              },
            }, 'Load Sample Judgment Case (Demo)'),
          ),
        );
        return;
      }

      const listWrap = el('div');
      listSlot.appendChild(listWrap);
      cleanupVirtual = mountVirtualList({
        container: listWrap,
        items: filtered,
        rowHeightPx: 230,
        renderItem: (b) => {
          const c = b.legalCase;
          const sum = summaries.get(c.id)!;
          return el('div', { className: 'card' },
            el('div', { className: 'card-header' },
              el('div', {},
                el('div', { className: 'card-title' }, c.primaryDefendantName),
                el('div', { className: 'card-sub' }, `${c.caseNumber} · CNR: ${c.cnr} · ${c.courtName}`),
              ),
              el('span', { className: c.category === 'Decreed' ? 'badge badge-success' : 'badge badge-primary' }, c.category),
            ),
            el('div', { className: 'kv-grid' },
              kv('Mool Muddal', formatRupeesFromPaise(sum.originalPrincipalPaise)),
              kv('Claim Amount', formatRupeesFromPaise(sum.claimAmountPaise)),
              kv('Original / Court Interest', `${c.originalInterestBps / 100}% / ${c.courtInterestBps !== undefined ? `${c.courtInterestBps / 100}%` : 'Not verified'}`),
              kv('Judgment Date', c.judgmentDate ?? 'Not verified'),
              kv('Baki Court Interest', formatRupeesFromPaise(sum.pendingCourtInterestPaise)),
              kv('Total Recovery', formatRupeesFromPaise(sum.totalRecoveryPaise)),
              kv('Pending in Court', formatRupeesFromPaise(sum.pendingInCourtPaise)),
              kv('Next Hearing', c.nextHearingDate ?? 'Not scheduled'),
            ),
            el('div', { className: 'row-actions' },
              el('button', { className: 'btn btn-primary btn-sm', onClick: () => onOpenCase(c.id) }, 'Complete Case Details'),
              el('button', { className: 'btn btn-sm', onClick: () => onOpenReports(c.id) }, 'Reports'),
            ),
          );
        },
      });
    }

    renderCaseListOnly();
  };

  function stat(label: string, val: string): HTMLElement {
    return el('div', { className: 'stat-card' }, el('div', { className: 'stat-label' }, label), el('div', { className: 'stat-value' }, val));
  }
  function kv(label: string, val: string): HTMLElement {
    return el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, label), el('div', { className: 'kv-v' }, val));
  }

  const unsub = repo.subscribe('all', render);
  render();
  return () => {
    unsub();
    if (cleanupVirtual) cleanupVirtual();
  };
}

function renderManualNewCaseForm(
  parent: HTMLElement,
  repo: LegalCaseRepository,
  onDone: () => void,
  onOpenCase: (id: string) => void,
): void {
  const defIn = el('input', { className: 'input', placeholder: 'Defendant Name' });
  const caseNo = el('input', { className: 'input', placeholder: 'Case No (e.g. SCS/247/2024)' });
  const cnr = el('input', { className: 'input', placeholder: 'CNR (16 chars)' });
  const court = el('input', { className: 'input', placeholder: 'Court Name', value: 'City Civil Court, Mumbai' });
  const prin = el('input', { className: 'input', type: 'number', placeholder: 'Mool Muddal (Rs)' });
  const claim = el('input', { className: 'input', type: 'number', placeholder: 'Claim Amount (Rs)' });
  const origRate = el('input', { className: 'input', type: 'number', value: '18' });
  const courtRate = el('input', { className: 'input', type: 'number', placeholder: 'Court Rate % (optional)' });

  parent.appendChild(
    el('div', { className: 'card' },
      el('div', { className: 'card-title' }, 'Create New Court Case Manually'),
      el('div', { className: 'form-grid' },
        el('div', { className: 'field' }, el('label', {}, 'Defendant Name'), defIn),
        el('div', { className: 'field' }, el('label', {}, 'Case Number'), caseNo),
        el('div', { className: 'field' }, el('label', {}, 'CNR Number'), cnr),
        el('div', { className: 'field' }, el('label', {}, 'Court Name'), court),
        el('div', { className: 'field' }, el('label', {}, 'Mool Muddal (Rs)'), prin),
        el('div', { className: 'field' }, el('label', {}, 'Claim Amount (Rs)'), claim),
        el('div', { className: 'field' }, el('label', {}, 'Original Interest (%)'), origRate),
        el('div', { className: 'field' }, el('label', {}, 'Court Interest (%)'), courtRate),
      ),
      el('div', { className: 'row-actions' },
        el('button', {
          className: 'btn btn-primary btn-sm',
          onClick: () => {
            if (!defIn.value.trim() || !caseNo.value.trim()) { showToast('Enter Defendant Name & Case No'); return; }
            const parsePositiveAmount = (raw: string): number | null => {
              if (!raw.trim()) return null;
              const rupees = Number(raw);
              if (!Number.isFinite(rupees) || rupees <= 0) return null;
              const paise = Math.round(rupees * 100);
              return Number.isSafeInteger(paise) ? paise : null;
            };
            const pPaise = parsePositiveAmount(prin.value);
            if (pPaise === null) { showToast('Enter a valid principal amount greater than zero.'); return; }
            const cPaise = claim.value.trim() ? parsePositiveAmount(claim.value) : pPaise;
            if (cPaise === null) { showToast('Enter a valid claim amount greater than zero.'); return; }
            const originalRate = Number(origRate.value);
            if (!Number.isFinite(originalRate) || originalRate <= 0 || originalRate > 100) {
              showToast('Original interest rate must be greater than 0% and no more than 100%.');
              return;
            }
            const originalInterestBps = Math.round(originalRate * 100);
            const amountError = validateCaseFinancialInput(pPaise, originalInterestBps)
              ?? validateCaseFinancialInput(cPaise, originalInterestBps);
            if (amountError) { showToast(amountError); return; }
            const courtRateBps = courtRateInputToBps(courtRate.value);
            if (courtRateBps === 'invalid') { showToast('Court interest rate must be between 0% and 100%.'); return; }
            const id = makeId('case');
            const lc: LegalCase = {
              id, uid: 'local-owner', caseNumber: caseNo.value.trim(), cnr: cnr.value.trim() || 'Not verified',
              caseType: 'Civil Suit', category: 'Pending', courtName: court.value.trim(),
              filingDate: todayIso(), plaintiffs: [{ id: makeId('pl'), role: 'plaintiff', name: 'Plaintiff' }],
              defendants: [{ id: makeId('df'), role: 'defendant', name: defIn.value.trim() }],
              primaryDefendantName: defIn.value.trim(), originalPrincipalPaise: pPaise,
              originalInterestBps,
              claimAmountPaise: cPaise, courtInterestBps: courtRateBps, interestBasis: 'principal_adjudged',
              hasAppeal: false, stayActive: false, createdAt: Date.now(), updatedAt: Date.now(),
            };
            repo.createCase(lc);
            showToast(`Created case ${lc.caseNumber}`);
            onDone();
            onOpenCase(id);
          },
        }, 'Create Case'),
        el('button', { className: 'btn btn-sm', onClick: onDone }, 'Cancel'),
      ),
    ),
  );
}

function courtRateInputToBps(raw: string): number | undefined | 'invalid' {
  if (!raw.trim()) return undefined;
  const rate = Number(raw);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return 'invalid';
  return Math.round(rate * 100);
}

function seedSampleJudgmentCase(repo: LegalCaseRepository): void {
  const id = 'sample-ghadigaonkar';
  if (repo.getCaseBundle(id)) return;
  repo.createCase({
    id, uid: 'local-owner', caseNumber: 'SCS/247/2024', cnr: 'MHCC010145222024',
    caseType: 'Summary Civil Suit', category: 'Decreed', courtName: 'City Civil Court, Mumbai',
    filingDate: '2024-03-15',
    plaintiffs: [{ id: 'pl-1', role: 'plaintiff', name: 'Sandeep Gadge' }],
    defendants: [{ id: 'df-1', role: 'defendant', name: 'Shashikant D. Ghadigaonkar', officeAddress: 'Mumbai Office' }],
    primaryDefendantName: 'Shashikant D. Ghadigaonkar',
    originalPrincipalPaise: 28_000_000, originalInterestBps: 1800, claimAmountPaise: 29_409_000,
    judgmentDate: '2026-11-23', decreeDate: '2026-11-23', decreePrincipalPaise: 28_000_000,
    courtInterestBps: 900, courtInterestStartDate: '2026-11-23', interestBasis: 'principal_adjudged',
    courtAwardedCostsPaise: 1_500_000, hasAppeal: false, stayActive: false,
    createdAt: Date.now(), updatedAt: Date.now(),
  });
}
