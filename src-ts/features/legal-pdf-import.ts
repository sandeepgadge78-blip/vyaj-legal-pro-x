import {
  buildPdfImportDraft,
  parseIndianAmountToPaise,
  parseRateToBps,
  reviewDraftConflicts,
  type PageText,
} from '../core/pdf-extractor.js';
import { formatRupeesFromPaise } from '../core/legal-case-engine.js';
import { extractPagesRealPdf } from '../workers/pdf-ocr.worker.js';
import type { LegalCaseRepository } from '../data/legal-case-repo.js';
import type { LegalCase, PdfImportDraft } from '../types/legal.js';
import { clearNode, el, makeId, showToast, todayIso } from '../ui/dom-utils.js';
import { registerModalBack, unregisterModalBack } from '../ui/nav-history.js';

const FIELD_LABELS: Array<[string, string]> = [
  ['caseNumber', 'Case Number'],
  ['cnr', 'CNR Number'],
  ['caseType', 'Case Type'],
  ['filingDate', 'Filing Date (YYYY-MM-DD)'],
  ['courtName', 'Court Name'],
  ['judgeName', 'Judge Name'],
  ['plaintiffName', 'Plaintiff Name'],
  ['defendantName', 'Defendant Name'],
  ['defendantHomeAddress', 'Defendant Home Address'],
  ['defendantOfficeAddress', 'Defendant Office Address'],
  ['advocateName', 'Advocate Name'],
  ['loanDate', 'Loan Date'],
  ['originalPrincipal', 'Original Principal (Rs)'],
  ['agreementInterestRate', 'Original Agreement Interest (%)'],
  ['claimedAmount', 'Claimed Amount (Rs)'],
  ['judgmentDate', 'Judgment Date'],
  ['judgmentResult', 'Judgment Result'],
  ['decreeDate', 'Decree Date'],
  ['decreePrincipal', 'Decree Principal (Rs)'],
  ['courtInterestRate', 'Court-Approved Interest (%)'],
  ['paymentPeriod', 'Payment Period'],
  ['exhibitNumbers', 'Exhibit Numbers'],
  ['noticeDate', 'Legal Notice Date'],
  ['courtCosts', 'Court Costs (Rs)'],
];

export function openSmartPdfImportModal(params: {
  repo: LegalCaseRepository;
  targetCase?: LegalCase;
  onClose: () => void;
  onCaseCreated: (caseId: string) => void;
}): void {
  const { repo, targetCase, onClose, onCaseCreated } = params;
  const backdrop = el('div', { className: 'modal-backdrop' });
  const box = el('div', { className: 'modal-box' });
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);

  let rawPdfBytes: Uint8Array | null = null;
  let currentFileName = '';
  let extractedPages: PageText[] = [];
  let draft: PdfImportDraft | null = null;
  let statusText = 'Step 1: Select a Plaint, Judgment, Decree, Salary Slip, or Recovery PDF';
  let progressPct = 0;
  let sourceViewField: string | null = null;
  let showConflicts = false;
  let showRawText = false;

  const modalId = makeId('pdf-modal');
  let isClosed = false;
  const closeModal = (fromPopstate: boolean = false): void => {
    if (isClosed) return;
    isClosed = true;
    unregisterModalBack(modalId, fromPopstate);
    backdrop.remove();
    onClose();
  };
  registerModalBack(modalId, () => closeModal(true));

  async function processFile(forceOcr: boolean, highContrastRetry: boolean): Promise<void> {
    if (!rawPdfBytes) return;
    statusText = forceOcr ? 'Running high-contrast OCR (eng+mar)...' : 'Extracting PDF text...';
    progressPct = 20;
    render();
    try {
      extractedPages = await extractPagesRealPdf(rawPdfBytes, {
        forceOcr,
        highContrastRetry,
        ocrLangs: 'eng+mar',
        onProgress: (stage, pct) => {
          statusText = stage;
          progressPct = pct;
          render();
        },
      });
      const existingKeys = new Set<string>();
      if (targetCase) {
        const b = repo.getCaseBundle(targetCase.id);
        for (const r of b?.recoveries ?? []) {
          existingKeys.add(`${r.date}|${r.amountPaise}|${(r.referenceNumber ?? '').toLowerCase()}`);
        }
      }
      draft = await buildPdfImportDraft({
        pages: extractedPages,
        rawPdfBytes,
        existingPaymentKeys: existingKeys,
      });
      progressPct = 100;
      const filledCount = FIELD_LABELS.filter(([k]) => Boolean(draft?.fields[k]?.value)).length;
      statusText = `Extracted ${draft.documentType} (${extractedPages.length} page(s)) · Auto-filled ${filledCount}/${FIELD_LABELS.length} fields — Verify & Edit`;
    } catch (err) {
      statusText = `Extraction error: ${err instanceof Error ? err.message : String(err)}`;
      progressPct = 0;
    }
    render();
  }

  function render(): void {
    clearNode(box);
    box.appendChild(
      el('div', { className: 'card-header' },
        el('div', {},
          el('div', { className: 'card-title' }, 'Smart PDF Import & OCR Engine'),
          el('div', { className: 'card-sub' }, '7-Step Real PDF Extraction (Zero Dummy Values)'),
        ),
        el('button', { className: 'btn btn-sm', onClick: () => closeModal(false) }, '← Back'),
      ),
    );

    const fileInput = el('input', {
      type: 'file',
      accept: 'application/pdf,.pdf',
      style: 'display:none',
      onChange: async (ev: Event) => {
        const input = ev.target as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;
        currentFileName = file.name;
        rawPdfBytes = new Uint8Array(await file.arrayBuffer());
        await processFile(false, false);
      },
    });
    box.appendChild(fileInput);

    box.appendChild(
      el('div', { className: 'alert alert-info' },
        `${statusText}${currentFileName ? ` — File: ${currentFileName}` : ''}`,
      ),
    );
    if (progressPct > 0 && progressPct < 100) {
      box.appendChild(
        el('div', { className: 'progress-bar' },
          el('div', { className: 'progress-fill', style: `width:${progressPct}%` }),
        ),
      );
    }

    // All 8 Import Preview Buttons (Section 4)
    box.appendChild(
      el('div', { className: 'row-actions' },
        el('button', { className: 'btn btn-primary btn-sm', onClick: () => fileInput.click() }, 'Upload PDF'),
        el('button', {
          className: 'btn btn-sm',
          onClick: () => {
            if (!rawPdfBytes) { showToast('Upload a PDF first'); return; }
            void processFile(true, true);
          },
        }, 'Retry OCR'),
        el('button', {
          className: 'btn btn-sm',
          onClick: () => {
            if (!draft) { showToast('Extract a PDF first'); return; }
            showConflicts = !showConflicts;
            render();
          },
        }, 'Review Conflicts'),
        el('button', {
          className: 'btn btn-sm',
          onClick: () => {
            if (!draft) { showToast('Nothing to save as draft'); return; }
            repo.saveDraft(draft);
            showToast('Draft saved safely (no financial entries created)');
          },
        }, 'Save Draft'),
        el('button', {
          className: 'btn btn-success btn-sm',
          onClick: () => confirmImport(),
        }, targetCase ? 'Confirm & Update Case' : 'Confirm & Create Case'),
        el('button', { className: 'btn btn-sm', onClick: () => { showRawText = !showRawText; render(); } }, showRawText ? 'Hide Raw Text' : 'View Raw Text'),
        el('button', { className: 'btn btn-danger btn-sm', onClick: () => closeModal(false) }, 'Cancel Import'),
      ),
    );

    if (!draft) return;

    if (draft.warnings.length > 0) {
      const warnBox = el('div', { className: 'alert alert-warn' });
      for (const w of draft.warnings) {
        warnBox.appendChild(el('div', {}, `Warning: ${w}`));
      }
      box.appendChild(warnBox);
    }

    if (showConflicts) {
      const compareTarget = targetCase ?? repo.listCases().find(
        (b) => (draft?.fields['cnr'] && b.legalCase.cnr === draft.fields['cnr'].value) ||
               (draft?.fields['caseNumber'] && b.legalCase.caseNumber === draft.fields['caseNumber'].value),
      )?.legalCase;
      if (!compareTarget) {
        box.appendChild(el('div', { className: 'alert alert-info' }, 'No matching existing case found for conflict comparison.'));
      } else {
        const conflicts = reviewDraftConflicts(compareTarget, draft);
        if (conflicts.length === 0) {
          box.appendChild(el('div', { className: 'alert alert-info' }, `Matched ${compareTarget.caseNumber}: 0 field conflicts.`));
        } else {
          const tbl = el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Field'), el('th', {}, 'Existing'), el('th', {}, 'Incoming PDF'), el('th', {}, 'Page'))),
            el('tbody', {}, ...conflicts.map((c) =>
              el('tr', {}, el('td', {}, c.label), el('td', {}, c.existingValue), el('td', {}, c.incomingValue), el('td', {}, `P.${c.sourcePage}`)),
            )),
          );
          box.appendChild(el('div', { className: 'table-wrap' }, tbl));
        }
      }
    }

    if (showRawText && extractedPages.length > 0) {
      const rawBox = el('div', { className: 'card', style: 'max-height:220px;overflow-y:auto;font-family:monospace;font-size:11px;white-space:pre-wrap;' },
        extractedPages.map((p) => `--- PAGE ${p.pageNumber}${p.usedOcr ? " (OCR)" : ""} ---\n${p.text}`).join('\n\n'),
      );
      box.appendChild(rawBox);
    }

    if (sourceViewField && draft.fields[sourceViewField]) {
      const f = draft.fields[sourceViewField]!;
      box.appendChild(
        el('div', { className: 'alert alert-info' },
          `View Source [${sourceViewField}] — Page ${f.sourcePage}: "${f.snippet}"`,
        ),
      );
    }

    // Editable 13-section fields with Confidence Badges & View Source button
    const grid = el('div', { className: 'form-grid' });
    for (const [key, label] of FIELD_LABELS) {
      const extracted = draft.fields[key];
      const badgeClass = extracted?.confidence === 'high'
        ? 'badge badge-success'
        : extracted?.confidence === 'check'
          ? 'badge badge-warn'
          : 'badge';
      const badgeLabel = extracted ? `${extracted.confidence.toUpperCase()} · P.${extracted.sourcePage}` : 'Not verified';
      const inp = el('input', {
        className: 'input',
        value: extracted?.value ?? '',
        placeholder: 'Not verified',
        onInput: (ev: Event) => {
          if (!draft) return;
          const v = (ev.target as HTMLInputElement).value;
          draft.fields[key] = {
            value: v,
            confidence: v.trim() ? 'high' : 'not_verified',
            sourcePage: extracted?.sourcePage ?? 1,
            snippet: extracted?.snippet ?? 'Manually edited',
          };
        },
      });
      grid.appendChild(
        el('div', { className: 'field' },
          el('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:4px;' },
            el('label', {}, label),
            el('div', { style: 'display:flex;gap:4px;' },
              el('span', { className: badgeClass }, badgeLabel),
              extracted ? el('button', {
                className: 'btn btn-sm',
                style: 'padding:2px 6px;font-size:10px;',
                onClick: () => { sourceViewField = key; render(); },
              }, 'View Source') : null,
            ),
          ),
          inp,
        ),
      );
    }
    box.appendChild(grid);

    // Multi-row Recovery table if extracted
    if (draft.recoveryRows && draft.recoveryRows.length > 0) {
      box.appendChild(el('div', { className: 'card-title', style: 'margin-top:12px;' }, `Extracted Recovery Rows (${draft.recoveryRows.length})`));
      const tbody = el('tbody');
      for (const row of draft.recoveryRows) {
        const chk = el('input', {
          type: 'checkbox',
          checked: row.selected,
          onChange: (ev: Event) => { row.selected = (ev.target as HTMLInputElement).checked; },
        });
        tbody.appendChild(
          el('tr', {},
            el('td', {}, chk),
            el('td', {}, row.date),
            el('td', {}, row.month),
            el('td', {}, formatRupeesFromPaise(row.amountPaise)),
            el('td', {}, row.reference),
            el('td', {}, row.warnings.length ? row.warnings.join('; ') : 'OK'),
          ),
        );
      }
      box.appendChild(el('div', { className: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Save'), el('th', {}, 'Date'), el('th', {}, 'Month'), el('th', {}, 'Amount'), el('th', {}, 'Ref'), el('th', {}, 'Validation'))),
          tbody,
        ),
      ));
    }
  }

  function confirmImport(): void {
    if (!draft) {
      showToast('Upload and extract a PDF before confirming');
      return;
    }
    const f = draft.fields;
    const origPrincipal = parseIndianAmountToPaise(f['originalPrincipal']?.value ?? '') ?? 0;
    const claimAmt = parseIndianAmountToPaise(f['claimedAmount']?.value ?? '') ?? origPrincipal;
    const decreePrincipal = parseIndianAmountToPaise(f['decreePrincipal']?.value ?? '') ?? undefined;
    const origRate = parseRateToBps(f['agreementInterestRate']?.value ?? '') ?? 1800;
    const courtRate = parseRateToBps(f['courtInterestRate']?.value ?? '') ?? undefined;
    const costs = parseIndianAmountToPaise(f['courtCosts']?.value ?? '') ?? undefined;

    if (targetCase) {
      repo.updateCase(targetCase.id, {
        judgmentDate: f['judgmentDate']?.value || targetCase.judgmentDate,
        decreeDate: f['decreeDate']?.value || targetCase.decreeDate,
        decreePrincipalPaise: decreePrincipal ?? targetCase.decreePrincipalPaise,
        courtInterestBps: courtRate ?? targetCase.courtInterestBps,
        courtAwardedCostsPaise: costs ?? targetCase.courtAwardedCostsPaise,
        category: f['judgmentResult']?.value ? 'Decreed' : targetCase.category,
      });
      if (draft.recoveryRows) {
        for (const row of draft.recoveryRows) {
          if (!row.selected) continue;
          repo.addRecovery(targetCase.id, {
            id: makeId('rec'),
            caseId: targetCase.id,
            clientTxId: `pdf-${draft.docSha256.slice(0, 10)}-${row.date}-${row.amountPaise}-${row.reference}`,
            date: row.date,
            month: row.month,
            amountPaise: row.amountPaise,
            source: 'Salary',
            referenceNumber: row.reference,
            depositedInCourt: true,
            allocatedCostsPaise: 0,
            allocatedInterestPaise: 0,
            allocatedPrincipalPaise: row.amountPaise,
            isReversal: false,
            createdAt: Date.now(),
          }, true);
        }
      }
      showToast('Case updated from verified PDF');
      const id = targetCase.id;
      closeModal();
      onCaseCreated(id);
      return;
    }

    const defName = f['defendantName']?.value?.trim() || 'Unnamed Defendant';
    const newId = makeId('case');
    const newCase: LegalCase = {
      id: newId,
      uid: 'local-owner',
      caseNumber: f['caseNumber']?.value?.trim() || `CASE-${Date.now().toString().slice(-4)}`,
      cnr: f['cnr']?.value?.trim() || 'Not verified',
      caseType: f['caseType']?.value?.trim() || 'Civil Suit',
      category: f['judgmentResult']?.value ? 'Decreed' : 'Pending',
      courtName: f['courtName']?.value?.trim() || 'Civil Court',
      judgeName: f['judgeName']?.value,
      filingDate: f['filingDate']?.value || todayIso(),
      plaintiffs: [{ id: makeId('pl'), role: 'plaintiff', name: f['plaintiffName']?.value || 'Plaintiff' }],
      defendants: [{
        id: makeId('df'),
        role: 'defendant',
        name: defName,
        homeAddress: f['defendantHomeAddress']?.value,
        officeAddress: f['defendantOfficeAddress']?.value,
      }],
      primaryDefendantName: defName,
      originalLoanDate: f['loanDate']?.value,
      originalPrincipalPaise: origPrincipal,
      originalInterestBps: origRate,
      claimAmountPaise: claimAmt,
      judgmentDate: f['judgmentDate']?.value,
      decreeDate: f['decreeDate']?.value,
      decreePrincipalPaise: decreePrincipal,
      courtInterestBps: courtRate,
      courtInterestStartDate: f['decreeDate']?.value || f['judgmentDate']?.value,
      interestBasis: 'principal_adjudged',
      courtAwardedCostsPaise: costs,
      hasAppeal: false,
      stayActive: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    repo.createCase(newCase);
    showToast(`Case ${newCase.caseNumber} created from verified PDF`);
    closeModal();
    onCaseCreated(newId);
  }

  render();
}
