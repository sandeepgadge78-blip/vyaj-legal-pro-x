import {
  buildPdfImportDraft,
  parseIndianAmountToPaise,
  parseRateToBps,
  reviewDraftConflicts,
  type PageText,
} from '../core/pdf-extractor.js';
import type { LegalCaseRepository } from '../data/legal-case-repo.js';
import { storeEncryptedVaultFile } from '../data/vault-service.js';
import type { DocumentCategory, LegalCase, PdfImportDraft } from '../types/legal.js';
import { clearNode, el, makeId, showToast, todayIso } from '../ui/dom-utils.js';
import { registerModalBack, unregisterModalBack } from '../ui/nav-history.js';
import { extractPagesRealPdf } from '../workers/pdf-ocr.worker.js';

const FIELD_LABELS: Array<[string, string]> = [
  ['caseNumber', 'Case Number'], ['cnr', 'CNR Number'], ['caseType', 'Case Type'],
  ['filingDate', 'Filing / Lodging Date'], ['registrationDate', 'Admission / Reg Date'],
  ['courtName', 'Court Name'], ['courtroom', 'Court Room No'], ['judgeName', 'Judge Name'],
  ['plaintiffName', 'Plaintiff Name'], ['plaintiffAddress', 'Plaintiff Address'],
  ['constitutedAttorney', 'Constituted Attorney (POA)'], ['moneyLendingLicense', 'Money-Lending License No'],
  ['defendantName', 'Defendant Name'], ['defendantHomeAddress', 'Defendant Home Address'],
  ['defendantOfficeAddress', 'Defendant Office Address'], ['defendantEmployeeId', 'Defendant Employee ID'],
  ['advocateName', 'Advocate Name'], ['advocateContact', 'Advocate Contact'],
  ['loanDate', 'Loan Date'], ['originalPrincipal', 'Original Principal (Rs)'],
  ['agreementInterestRate', 'Agreement Interest (%)'], ['claimedAmount', 'Claim Amount (Rs)'],
  ['courtFeePaid', 'Court Fee Paid (Rs)'], ['courtFeeGrn', 'Court Fee GRN No'],
  ['judgmentDate', 'Judgment Date'], ['judgmentResult', 'Judgment Result'],
  ['awardedAmount', 'Awarded Amount (Rs)'], ['decreeDate', 'Decree Date'],
  ['decreePrincipal', 'Decree Principal (Rs)'], ['courtInterestRate', 'Court Interest (%)'],
  ['courtInterestStartDate', 'Court Interest Start Date'], ['paymentPeriod', 'Payment Period'],
  ['noticeDate', 'Legal Notice Date'], ['exhibitNumbers', 'Exhibits'], ['courtCosts', 'Court Costs (Rs)'],
];

export function openSmartPdfImportModal(params: {
  repo: LegalCaseRepository;
  targetCase?: LegalCase;
  onClose: () => void;
  onCaseCreated: (caseId: string) => void;
}): void {
  const { repo, targetCase, onClose, onCaseCreated } = params;
  const backdrop = el('div', { className: 'modal-backdrop' });
  const box = el('div', { className: 'modal' });
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);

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

  let rawPdfBytes: Uint8Array | null = null;
  let uploadedFileName = '';
  let extractedPages: PageText[] = [];
  let draft: PdfImportDraft | null = null;
  let statusText = 'Upload a real Indian Court PDF (Judgment, Plaint, Decree, Recovery, Salary Slip).';
  let sourceViewField: string | null = null;
  let showConflicts = false;
  let showRawText = false;
  const editedValues = new Map<string, string>();
  const fileInput = el('input', { type: 'file', accept: 'application/pdf,.pdf', style: 'display:none' });

  async function processFile(forceOcr: boolean, highContrast: boolean, scanAllPages: boolean = false): Promise<void> {
    if (!rawPdfBytes) { showToast('Upload a PDF file first'); return; }
    statusText = forceOcr ? 'Running high-contrast OCR...' : 'Extracting real PDF text & layout...';
    render();
    try {
      extractedPages = await extractPagesRealPdf(rawPdfBytes, {
        forceOcr, highContrastRetry: highContrast, scanAllPages,
        onProgress: (stage, pct) => { statusText = `${stage} (${pct}%)`; render(); },
      });
      draft = await buildPdfImportDraft({ pages: extractedPages, rawPdfBytes });
      editedValues.clear();
      for (const [k, f] of Object.entries(draft.fields)) editedValues.set(k, f.value);
      const filled = FIELD_LABELS.filter(([k]) => Boolean(draft?.fields[k]?.value)).length;
      statusText = `Extracted ${draft.documentType} (${extractedPages.length} page(s)) · Auto-filled ${filled}/${FIELD_LABELS.length} fields`;
    } catch (err) {
      statusText = `Extraction error: ${err instanceof Error ? err.message : String(err)}`;
    }
    render();
  }

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    uploadedFileName = file.name;
    rawPdfBytes = new Uint8Array(await file.arrayBuffer());
    fileInput.value = '';
    await processFile(false, false, false);
  });

  async function confirmAndApply(): Promise<void> {
    if (!draft) { showToast('Upload and extract a PDF before confirming'); return; }
    const val = (k: string): string | undefined => {
      const v = (editedValues.get(k) ?? draft?.fields[k]?.value ?? '').trim();
      return v.length > 0 && v !== 'Not verified' ? v : undefined;
    };
    const origPrin = val('originalPrincipal') ? parseIndianAmountToPaise(val('originalPrincipal')!) ?? 0 : 0;
    const claimed = val('claimedAmount') ? parseIndianAmountToPaise(val('claimedAmount')!) ?? origPrin : origPrin;
    const decPrin = val('decreePrincipal') ? parseIndianAmountToPaise(val('decreePrincipal')!) ?? undefined : undefined;
    const origRate = val('agreementInterestRate') ? parseRateToBps(val('agreementInterestRate')!) ?? 1800 : 1800;
    const courtRate = val('courtInterestRate') ? parseRateToBps(val('courtInterestRate')!) ?? undefined : undefined;
    const courtCosts = val('courtCosts') ? parseIndianAmountToPaise(val('courtCosts')!) ?? undefined : undefined;
    const courtFeePaid = val('courtFeePaid') ? parseIndianAmountToPaise(val('courtFeePaid')!) ?? undefined : undefined;
    const courtIntStart = val('courtInterestStartDate') ?? val('judgmentDate') ?? val('filingDate');
    const targetId = targetCase?.id ?? makeId('case');

    if (targetCase) {
      repo.updateCase(targetCase.id, {
        caseNumber: val('caseNumber') ?? targetCase.caseNumber, cnr: val('cnr') ?? targetCase.cnr,
        caseType: val('caseType') ?? targetCase.caseType, courtName: val('courtName') ?? targetCase.courtName,
        courtroom: val('courtroom') ?? targetCase.courtroom, judgeName: val('judgeName') ?? targetCase.judgeName,
        filingDate: val('filingDate') ?? targetCase.filingDate, registrationDate: val('registrationDate') ?? targetCase.registrationDate,
        constitutedAttorneyName: val('constitutedAttorney') ?? targetCase.constitutedAttorneyName,
        moneyLendingLicenseNo: val('moneyLendingLicense') ?? targetCase.moneyLendingLicenseNo,
        defendantEmployeeId: val('defendantEmployeeId') ?? targetCase.defendantEmployeeId,
        courtFeePaidPaise: courtFeePaid ?? targetCase.courtFeePaidPaise, courtFeeGrn: val('courtFeeGrn') ?? targetCase.courtFeeGrn,
        loanDate: val('loanDate') ?? targetCase.loanDate, judgmentDate: val('judgmentDate') ?? targetCase.judgmentDate,
        decreeDate: val('decreeDate') ?? targetCase.decreeDate, decreePrincipalPaise: decPrin ?? targetCase.decreePrincipalPaise,
        courtInterestBps: courtRate ?? targetCase.courtInterestBps, courtInterestStartDate: courtIntStart ?? targetCase.courtInterestStartDate,
        courtAwardedCostsPaise: courtCosts ?? targetCase.courtAwardedCostsPaise, decreePaymentPeriod: val('paymentPeriod') ?? targetCase.decreePaymentPeriod,
        category: val('judgmentDate') || draft.documentType === 'Judgment' ? 'Decreed' : targetCase.category,
      });
    } else {
      const defName = val('defendantName') ?? 'Defendant (Verify Name)';
      repo.createCase({
        id: targetId, uid: 'local-user', caseNumber: val('caseNumber') ?? `SUIT-${Date.now().toString().slice(-4)}`,
        cnr: val('cnr') ?? 'Not verified', caseType: val('caseType') ?? 'Summary Suit',
        category: val('judgmentDate') || draft.documentType === 'Judgment' ? 'Decreed' : 'Pending',
        order37Stage: val('judgmentDate') || draft.documentType === 'Judgment' ? 'Decreed' : 'Plaint Filed',
        courtName: val('courtName') ?? 'Not verified', courtroom: val('courtroom'), judgeName: val('judgeName'),
        filingDate: val('filingDate') ?? todayIso(), registrationDate: val('registrationDate'),
        constitutedAttorneyName: val('constitutedAttorney'), moneyLendingLicenseNo: val('moneyLendingLicense'),
        defendantEmployeeId: val('defendantEmployeeId'), courtFeePaidPaise: courtFeePaid, courtFeeGrn: val('courtFeeGrn'),
        plaintiffs: val('plaintiffName') ? [{ id: makeId('pty'), role: 'plaintiff', name: val('plaintiffName')!, homeAddress: val('plaintiffAddress'), occupation: val('plaintiffOccupation') }] : [],
        defendants: [{ id: makeId('pty'), role: 'defendant', name: defName, homeAddress: val('defendantHomeAddress'), officeAddress: val('defendantOfficeAddress'), occupation: val('defendantOccupation') }],
        primaryDefendantName: defName, loanDate: val('loanDate'), originalPrincipalPaise: origPrin,
        originalInterestBps: origRate, claimAmountPaise: claimed, judgmentDate: val('judgmentDate'),
        decreeDate: val('decreeDate'), decreePrincipalPaise: decPrin ?? (val('judgmentDate') ? origPrin : undefined),
        courtInterestBps: courtRate, courtInterestStartDate: courtIntStart, courtAwardedCostsPaise: courtCosts,
        decreePaymentPeriod: val('paymentPeriod'), interestBasis: 'principal_adjudged',
        hasAppeal: false, stayActive: false, createdAt: Date.now(), updatedAt: Date.now(),
      });
      if (val('advocateName')) repo.addAdvocate(targetId, { id: makeId('adv'), caseId: targetId, name: val('advocateName')!, phone: val('advocateContact'), agreedTotalFeePaise: 0, createdAt: Date.now() });
      if (courtFeePaid && courtFeePaid > 0) repo.addExpense(targetId, { id: makeId('exp'), caseId: targetId, clientTxId: makeId('tx-cfee'), category: 'Court fees', sourceModule: 'manual_expense', date: val('filingDate') ?? todayIso(), amountPaise: courtFeePaid, courtRecoverable: true, notes: `Court Fee${val('courtFeeGrn') ? ` (GRN: ${val('courtFeeGrn')})` : ''}`, isReversal: false, createdAt: Date.now() });
    }

    let vaultNote = '';
    if (rawPdfBytes && uploadedFileName) {
      const catMap: Record<PdfImportDraft['documentType'], DocumentCategory> = { Judgment: 'Judgment', Decree: 'Decree', Plaint: 'Plaint', Recovery: 'Recovery Proof', SalarySlip: 'Salary Slip', Unknown: 'Other Documents' };
      try {
        const meta = await storeEncryptedVaultFile({ caseId: targetId, docId: makeId('doc'), category: catMap[draft.documentType], fileName: uploadedFileName, mimeType: 'application/pdf', plainBytes: rawPdfBytes, existingDocs: repo.getCaseBundle(targetId)?.documents ?? [], documentDate: val('judgmentDate') ?? val('filingDate') ?? todayIso() });
        repo.addDocument(targetId, meta);
        vaultNote = ' & PDF archived in Vault';
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes('duplicate')) {
          vaultNote = ' (PDF already in Vault)';
        } else {
          vaultNote = ` (PDF NOT saved in Vault: ${msg})`;
        }
      }
    }
    showToast(`${targetCase ? 'Case updated' : 'Case created'}${vaultNote}`);
    onCaseCreated(targetId);
    closeModal(false);
  }

  function render(): void {
    clearNode(box);
    box.appendChild(el('div', { className: 'card-header' },
      el('div', {}, el('div', { className: 'card-title' }, 'Smart PDF Import & OCR v4.0'), el('div', { className: 'card-sub' }, 'Indian Court Parser · Auto-Vault Encryption')),
      el('button', { className: 'btn btn-sm', onClick: () => closeModal(false) }, '← Back'),
    ));
    box.appendChild(fileInput);
    box.appendChild(el('div', { className: 'alert alert-info' }, `${statusText}${uploadedFileName ? ` — File: ${uploadedFileName}` : ''}`));
    box.appendChild(el('div', { className: 'row-actions', style: 'margin-bottom:10px;' },
      el('button', { className: 'btn btn-primary btn-sm', onClick: () => fileInput.click() }, 'Upload PDF'),
      el('button', { className: 'btn btn-sm', onClick: () => { void processFile(true, true, false); } }, 'Retry OCR'),
      el('button', { className: 'btn btn-sm', onClick: () => { void processFile(false, false, true); } }, 'Scan All Pages'),
      targetCase ? el('button', { className: 'btn btn-sm', onClick: () => { showConflicts = !showConflicts; render(); } }, 'Review Conflicts') : null,
      el('button', { className: 'btn btn-sm', onClick: () => { showRawText = !showRawText; render(); } }, showRawText ? 'Hide Raw Text' : 'View Raw Text'),
      el('button', { className: 'btn btn-success btn-sm', onClick: () => { void confirmAndApply(); } }, targetCase ? 'Confirm & Update Case' : 'Confirm & Create Case'),
      el('button', { className: 'btn btn-danger btn-sm', onClick: () => closeModal(false) }, 'Cancel Import'),
    ));
    if (showRawText && extractedPages.length > 0) {
      box.appendChild(el('div', { className: 'card', style: 'max-height:220px;overflow-y:auto;font-family:monospace;font-size:11px;white-space:pre-wrap;' },
        extractedPages.map((p) => `--- PAGE ${p.pageNumber}${p.usedOcr ? ' (OCR)' : ''} ---\n${p.text}`).join('\n\n'),
      ));
    }
    if (!draft) return;
    if (draft.warnings.length > 0) box.appendChild(el('div', { className: 'alert alert-warn' }, draft.warnings.join(' | ')));
    if (showConflicts && targetCase) {
      const cf = reviewDraftConflicts(targetCase, draft);
      box.appendChild(el('div', { className: 'alert alert-warn' }, cf.length === 0 ? 'No conflicts detected.' : cf.map((x) => `${x.label}: "${x.existingValue}" vs "${x.incomingValue}" (P.${x.sourcePage})`).join(' | ')));
    }
    if (sourceViewField && draft.fields[sourceViewField]) {
      const sf = draft.fields[sourceViewField]!;
      box.appendChild(el('div', { className: 'alert alert-info' }, `Source Page ${sf.sourcePage}: "${sf.snippet}"`, el('button', { className: 'btn btn-sm', style: 'margin-left:8px;', onClick: () => { sourceViewField = null; render(); } }, 'Hide')));
    }
    const form = el('div', { className: 'form-grid' });
    for (const [key, label] of FIELD_LABELS) {
      const f = draft.fields[key];
      const inp = el('input', { className: 'input', value: editedValues.get(key) ?? f?.value ?? '', placeholder: 'Not verified', onInput: (ev: Event) => { editedValues.set(key, (ev.target as HTMLInputElement).value); } });
      form.appendChild(el('div', { className: 'field' },
        el('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:4px;' },
          el('label', {}, label),
          el('div', { style: 'display:flex;gap:4px;align-items:center;' },
            !f ? el('span', { className: 'badge' }, 'Not verified') : el('span', { className: f.confidence === 'high' ? 'badge badge-success' : 'badge badge-warn' }, `${f.confidence.toUpperCase()} · P.${f.sourcePage}`),
            f ? el('button', { className: 'btn btn-sm', onClick: () => { sourceViewField = key; render(); } }, 'View Source') : null,
          ),
        ),
        inp,
      ));
    }
    box.appendChild(form);
  }
  render();
}
