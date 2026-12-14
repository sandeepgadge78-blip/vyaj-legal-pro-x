import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initLegalWasm } from '../.build-test/core/wasm-bridge.js';
import {
  buildPdfImportDraft,
  extractSalarySlipFromPages,
  preprocessImageForOcr,
  reviewDraftConflicts,
} from '../.build-test/core/pdf-extractor.js';
import { extractPagesRealPdf } from '../.build-test/workers/pdf-ocr.worker.js';
import { LegalCaseRepository } from '../.build-test/data/legal-case-repo.js';

const wasmBytes = fs.readFileSync('public/wasm/legal_engine.wasm');

/**
 * Generates a real, spec-valid binary %PDF-1.4 document in memory with selectable text.
 * Proves real pdfjs-dist binary PDF extraction works end-to-end (no dummy JSON!).
 */
function buildRealPdfBytes(lines) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const textOps = [
    'BT',
    '/F1 11 Tf',
    '40 780 Td',
    '14 TL',
    ...lines.map((l, idx) => (idx === 0 ? `(${esc(l)}) Tj` : `T* (${esc(l)}) Tj`)),
    'ET',
  ].join('\n');

  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    `5 0 obj << /Length ${Buffer.byteLength(textOps, 'utf8')} >> stream\n${textOps}\nendstream endobj`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += o + '\n';
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return new Uint8Array(Buffer.from(pdf, 'utf8'));
}

test('Real binary PDF parsing via pdfjs-dist extracts all 13 Court Judgment/Plaint sections', async () => {
  await initLegalWasm(wasmBytes);
  const realPdf = buildRealPdfBytes([
    'IN THE COURT OF City Civil Court, Mumbai',
    'Court Room: CR-14   Before: Honble Judge R. K. Deshmukh',
    'Case Type: Summary Civil Suit   Case No: SCS/247/2024',
    'CNR No: MHCC010145222024   Filing Date: 15/03/2024',
    'Plaintiff: Sandeep Gadge',
    'Defendant: Shashikant D. Ghadigaonkar',
    'Office Address: BMC Water Dept, Kurla West, Mumbai',
    'Advocate for Plaintiff: Adv. M. S. Kulkarni  Mobile: 9820112233',
    'Loan Date: 10/01/2023  Original Principal: Rs. 2,80,000',
    'Agreement Interest: 18%  Claimed Amount: Rs. 2,94,090',
    'Legal Notice dated: 01/02/2024  Exh. No. 12  Exh. No. 14',
    'JUDGMENT   Judgment Date: 23/11/2026   Suit is Decreed with costs',
    'Decree Principal: Rs. 2,80,000   Court Interest: 9%',
    'Payment Period: 60 days   Court Costs: Rs. 15,000',
  ]);

  const pages = await extractPagesRealPdf(realPdf);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].usedOcr, false);

  const draft = await buildPdfImportDraft({ pages, rawPdfBytes: realPdf });
  assert.equal(draft.documentType, 'Judgment');
  assert.equal(draft.fields.cnr?.value, 'MHCC010145222024');
  assert.equal(draft.fields.caseNumber?.value, 'SCS/247/2024');
  assert.equal(draft.fields.defendantName?.value, 'Shashikant D. Ghadigaonkar');
  assert.equal(draft.fields.originalPrincipal?.value, '2,80,000');
  assert.equal(draft.fields.claimedAmount?.value, '2,94,090');
  assert.equal(draft.fields.agreementInterestRate?.value, '18%');
  assert.equal(draft.fields.courtInterestRate?.value, '9%');
  assert.equal(draft.fields.filingDate?.value, '2024-03-15');
  assert.equal(draft.fields.judgmentDate?.value, '2026-11-23');
  assert.equal(draft.fields.courtCosts?.value, '15,000');
  assert.ok(draft.fields.exhibitNumbers?.value.includes('Exh. No. 12'));
  assert.equal(draft.fields.cnr?.sourcePage, 1);
  assert.equal(draft.warnings.length, 0);
});

test('Multi-row Recovery PDF detects wrong dates, duplicate payments, and extracts valid rows', async () => {
  await initLegalWasm(wasmBytes);
  const recoveryText = [
    'COURT RECOVERY STATEMENT - SALARY ATTACHMENT',
    '15/10/2026  Salary Attachment  Rs. 25,000  Challan: CHL-101',
    '15/11/2026  Salary Attachment  Rs. 25,000  Challan: CHL-102',
    '15/11/2026  Salary Attachment  Rs. 25,000  Challan: CHL-102',
    '31/02/2026  Wrong Date Row     Rs. 10,000  Challan: CHL-999',
  ].join('\n');

  const draft = await buildPdfImportDraft({
    pages: [{ pageNumber: 1, text: recoveryText, usedOcr: false }],
    rawPdfBytes: new TextEncoder().encode(recoveryText),
  });

  assert.equal(draft.documentType, 'Recovery');
  assert.equal(draft.recoveryRows?.length, 4);
  assert.equal(draft.recoveryRows[0].date, '2026-10-15');
  assert.equal(draft.recoveryRows[0].amountPaise, 2_500_000);
  assert.equal(draft.recoveryRows[0].selected, true);
  // Duplicate row must be flagged & deselected by default
  assert.equal(draft.recoveryRows[2].selected, false);
  assert.ok(draft.recoveryRows[2].warnings.some((w) => w.includes('duplicate')));
  // Invalid date 31/02/2026 must be caught by Rust calendar validator
  assert.equal(draft.recoveryRows[3].selected, false);
  assert.ok(draft.recoveryRows[3].warnings.some((w) => w.includes('Invalid date')));
});

test('Salary Slip extractor, Conflict Review, and OCR preprocessor work accurately', async () => {
  await initLegalWasm(wasmBytes);
  const slip = extractSalarySlipFromPages([{
    pageNumber: 1,
    text: 'SALARY SLIP\nEmployer: BMC Water Works\nDepartment: Hydraulic\nSalary Month: November 2026\nNet Salary: Rs. 40,000',
    usedOcr: false,
  }]);
  assert.equal(slip.salaryMonth?.value, 'November 2026');
  assert.equal(slip.netSalaryPaise?.value, 4_000_000);
  assert.equal(slip.advisoryAttachablePaise, 1_300_000); // CPC Sec 60(1)(i)

  const existingCase = {
    id: 'c1', uid: 'u1', caseNumber: 'SCS/247/2024', cnr: 'MHCC010145222024',
    caseType: 'Summary Civil Suit', category: 'Decreed', courtName: 'City Civil Court, Mumbai',
    filingDate: '2024-03-15', plaintiffs: [], defendants: [],
    primaryDefendantName: 'Shashikant D. Ghadigaonkar',
    originalPrincipalPaise: 28_000_000, originalInterestBps: 1800, claimAmountPaise: 29_409_000,
    courtInterestBps: 900, hasAppeal: false, stayActive: false, createdAt: 1, updatedAt: 1,
  };
  const draft = {
    draftId: 'd1', docSha256: 'a'.repeat(64), documentType: 'Judgment', warnings: [], createdAt: 1,
    fields: {
      courtInterestRate: { value: '6%', confidence: 'high', sourcePage: 2, snippet: '6% p.a.' },
    },
  };
  const conflicts = reviewDraftConflicts(existingCase, draft);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].existingValue, '9%');
  assert.equal(conflicts[0].incomingValue, '6%');

  // OCR binarization check
  const px = new Uint8ClampedArray([50, 50, 50, 255, 230, 230, 230, 255]);
  const proc = preprocessImageForOcr(px, 2, 1, true);
  assert.equal(proc[0], 0);
  assert.equal(proc[4], 255);
});

test('LegalCaseRepository enforces idempotency, audited reversals, stay guard, and listener cleanup', () => {
  const repo = new LegalCaseRepository();
  const unsub = repo.subscribe('c1', () => {});
  assert.equal(repo.getActiveListenerCount(), 1);

  repo.createCase({
    id: 'c1', uid: 'u1', caseNumber: 'SCS/247/2024', cnr: 'MHCC010145222024',
    caseType: 'Summary Civil Suit', category: 'Decreed', courtName: 'City Civil Court, Mumbai',
    filingDate: '2024-03-15', plaintiffs: [], defendants: [],
    primaryDefendantName: 'Shashikant D. Ghadigaonkar',
    originalPrincipalPaise: 28_000_000, originalInterestBps: 1800, claimAmountPaise: 29_409_000,
    hasAppeal: false, stayActive: true, createdAt: 1, updatedAt: 1,
  });

  // Stay must not be active automatically without verified Stay Order
  assert.equal(repo.getCaseBundle('c1').legalCase.stayActive, false);

  // Advocate fee payment + duplicate block + audited reversal (no delete!)
  repo.addFeePayment('c1', {
    id: 'f1', caseId: 'c1', advocateId: 'a1', clientTxId: 'tx-f1',
    feeType: 'Advance', amountPaise: 1_500_000, date: '2024-03-15',
    isReversal: false, createdAt: 1,
  });
  assert.throws(() => repo.addFeePayment('c1', {
    id: 'f2', caseId: 'c1', advocateId: 'a1', clientTxId: 'tx-f1',
    feeType: 'Advance', amountPaise: 1_500_000, date: '2024-03-15',
    isReversal: false, createdAt: 2,
  }), /Duplicate financial transaction/);

  repo.reverseFeePayment('c1', 'f1', 'Entered wrong amount', 'tx-rev-f1');
  const bundle = repo.getCaseBundle('c1');
  assert.equal(bundle.feePayments.length, 2);
  const netFee = bundle.feePayments.reduce((s, x) => s + x.amountPaise, 0);
  assert.equal(netFee, 0);

  // Appeal without Stay Order must NOT flip stayActive to true
  repo.addAppeal('c1', {
    id: 'ap1', caseId: 'c1', appealNumber: 'FA/10/2027', filingDate: '2027-01-10',
    appealCourt: 'Bombay High Court', hearingDates: [], stayOrderUploaded: false, createdAt: 1,
  });
  assert.equal(repo.getCaseBundle('c1').legalCase.stayActive, false);

  // Execution attachment without verified Court Order document must throw
  assert.throws(() => repo.addExecutionCase('c1', {
    id: 'ex1', caseId: 'c1', darkhastNumber: 'DK/55/2027', filingDate: '2027-02-01',
    executionCourt: 'City Civil Court', orderHistory: '', attachmentOrderVerified: true,
    recoveryStatus: 'Pending', createdAt: 1,
  }), /requires an uploaded Court Order/);

  unsub();
  repo.cleanupScopeListeners('c1');
  assert.equal(repo.getActiveListenerCount(), 0);
});

test('Real Bombay City Civil Court multi-line Judgment extracts full Suit No, Versus parties, 18% vs 9% & ORDER block', async () => {
  await initLegalWasm(wasmBytes);
  const page1 = [
    'IN THE BOMBAY CITY CIVIL COURT AT MUMBAI',
    'SUMMARY SUIT NO. 847 OF 2024',
    '(CNR NO. MHCC010145222024)',
    'Shri Sandeep R. Gadge',
    'Age: 33 years, Occ: Business, R/at Kurla West, Mumbai 400070',
    '... Plaintiff',
    'Versus',
    'Shri Shashikant D. Ghadigaonkar',
    'Age: 45 years, Occ: Service, Residing at Ghatkopar, Mumbai',
    'Office at: BMC Water Department, Kurla, Mumbai',
    '... Defendant',
    'Mr. M. S. Kulkarni, Advocate for the Plaintiff',
    'Date of Institution: 15th day of March, 2024',
  ].join('\n');

  const page2 = [
    'CORAM : K. A. BHENDWADE',
    'JUDGMENT',
    '1. The plaintiff filed this suit for recovery of a total sum of Rs. 2,94,090/-.',
    '2. The plaintiff advanced a hand loan of Rs. 2,80,000/- on Promissory Note dated 10/01/2023 carrying interest @ 18% p.a. (Exh. 12).',
    '3. Legal Notice dated 01/02/2024 was sent by RPAD.',
    'O R D E R',
    '1. Summary Suit No. 847 of 2024 is hereby decreed with costs.',
    '2. The defendant do pay to the plaintiff a sum of Rs. 2,94,090/- along with future interest at the rate of 9% per annum on the principal sum of Rs. 2,80,000/- from the date of filing till realization within 60 days.',
    'Dated this 23rd day of November, 2026',
    '(K. A. BHENDWADE)',
    'Judge, City Civil Court, Mumbai',
  ].join('\n');

  const draft = await buildPdfImportDraft({
    pages: [
      { pageNumber: 1, text: page1, usedOcr: false },
      { pageNumber: 2, text: page2, usedOcr: false },
    ],
    rawPdfBytes: new TextEncoder().encode(page1 + page2),
  });

  assert.equal(draft.documentType, 'Judgment');
  assert.equal(draft.fields.caseNumber?.value, 'SUMMARY SUIT NO. 847 OF 2024');
  assert.equal(draft.fields.caseType?.value, 'Summary Suit');
  assert.equal(draft.fields.cnr?.value, 'MHCC010145222024');
  assert.equal(draft.fields.courtName?.value, 'BOMBAY CITY CIVIL COURT AT MUMBAI');
  assert.equal(draft.fields.filingDate?.value, '2024-03-15');
  assert.equal(draft.fields.judgeName?.value, 'K. A. BHENDWADE');
  assert.equal(draft.fields.plaintiffName?.value, 'Shri Sandeep R. Gadge');
  assert.equal(draft.fields.defendantName?.value, 'Shri Shashikant D. Ghadigaonkar');
  assert.ok(draft.fields.defendantOfficeAddress?.value.includes('BMC Water Department'));
  assert.equal(draft.fields.advocateName?.value, 'M. S. Kulkarni');
  assert.equal(draft.fields.loanDate?.value, '2023-01-10');
  assert.equal(draft.fields.originalPrincipal?.value, '2,80,000');
  assert.equal(draft.fields.agreementInterestRate?.value, '18%');
  assert.equal(draft.fields.claimedAmount?.value, '2,94,090');
  assert.equal(draft.fields.judgmentDate?.value, '2026-11-23');
  assert.equal(draft.fields.decreePrincipal?.value, '2,80,000');
  assert.equal(draft.fields.courtInterestRate?.value, '9%');
  assert.equal(draft.fields.paymentPeriod?.value, '60 days');
  assert.equal(draft.fields.noticeDate?.value, '2024-02-01');
  assert.ok(draft.fields.exhibitNumbers?.value.includes('Exh. 12'));
  assert.equal(draft.warnings.length, 0);
});

test('eCourts v3.0 quirks: hyphenated CNR, no-space Suit No, CORAM HIS HONOUR JUDGE, C.R. NO., superscript date, percent words & Form No. 10', async () => {
  await initLegalWasm(wasmBytes);
  const text = [
    'IN THE BOMBAY CITY CIVIL COURT AT GREATER BOMBAY',
    'SUMMARY SUIT NO.797 OF 2019',
    '(CNR NO.MHCC01-006936-2018)',
    'CORAM : HIS HONOUR JUDGE SHRI. U. C. DESHMUKH (C.R. NO. 59)',
    'DATE : 14 th February, 2020',
    ': J U D G M E N T :',
    '1. The plaintiff advanced a loan of Rs. 2,80,000/- (Rupees Two Lakhs Eighty Thousand Only) under Form No. 10 and Exhibit-18 carrying agreed interest at the rate of 18 percent per annum.',
    ': O R D E R :',
    '1. Summary Suit No.797 of 2019 is hereby decreed with costs.',
    '2. Defendant directed to pay Rs. 2,80,000/- with future interest at the rate of 9 percent per annum on the principal sum of Rs. 2,80,000/- within 2 months.',
  ].join('\n');

  const draft = await buildPdfImportDraft({
    pages: [{ pageNumber: 1, text, usedOcr: false }],
    rawPdfBytes: new TextEncoder().encode(text),
  });

  assert.equal(draft.documentType, 'Judgment');
  assert.equal(draft.fields.cnr?.value, 'MHCC010069362018');
  assert.equal(draft.fields.caseNumber?.value, 'SUMMARY SUIT NO.797 OF 2019');
  assert.equal(draft.fields.caseType?.value, 'Summary Suit');
  assert.equal(draft.fields.courtName?.value, 'BOMBAY CITY CIVIL COURT AT GREATER BOMBAY');
  assert.equal(draft.fields.judgeName?.value, 'U. C. DESHMUKH');
  assert.equal(draft.fields.courtroom?.value, '59');
  assert.equal(draft.fields.judgmentDate?.value, '2020-02-14');
  assert.equal(draft.fields.agreementInterestRate?.value, '18%');
  assert.equal(draft.fields.courtInterestRate?.value, '9%');
  assert.equal(draft.fields.paymentPeriod?.value, '2 months');
  assert.ok(draft.fields.exhibitNumbers?.value.includes('Form No. 10'));
  assert.equal(draft.warnings.length, 0);

  // Verify OCR digit-vs-words mismatch alert works
  const badOcr = 'Principal Amount: Rs. 2,80,000/- (Rupees Three Lakhs Only)';
  const badDraft = await buildPdfImportDraft({
    pages: [{ pageNumber: 1, text: badOcr, usedOcr: true }],
    rawPdfBytes: new TextEncoder().encode(badOcr),
  });
  assert.ok(badDraft.warnings.some((w) => w.includes('OCR number vs words mismatch')));
});

test('Deep audit regression: narrative prose never overwrites party/advocate names & reversed recovery restores interest principal', async () => {
  await initLegalWasm(wasmBytes);
  const { calculateCourtInterestSchedule } = await import('../.build-test/core/legal-case-engine.js');

  const text = [
    'IN THE BOMBAY CITY CIVIL COURT AT MUMBAI',
    'SUMMARY SUIT NO. 847 OF 2024',
    '(CNR NO. MHCC010145222024)',
    'Shri Sandeep R. Gadge',
    '... Plaintiff',
    'Versus',
    'Shri Shashikant D. Ghadigaonkar',
    '... Defendant',
    'Adv. M. S. Kulkarni, Advocate for the Plaintiff',
    'Date of Institution: 15/03/2024',
    'Plaintiff filed this suit for recovery.',
    'Defendant failed to repay the loan.',
  ].join('\n');

  const draft = await buildPdfImportDraft({
    pages: [{ pageNumber: 1, text, usedOcr: false }],
    rawPdfBytes: new TextEncoder().encode(text),
  });
  assert.equal(draft.fields.plaintiffName?.value, 'Shri Sandeep R. Gadge');
  assert.equal(draft.fields.defendantName?.value, 'Shri Shashikant D. Ghadigaonkar');
  assert.equal(draft.fields.advocateName?.value, 'M. S. Kulkarni');

  // Reversed recovery must restore full principal in court interest schedule
  const repo = new LegalCaseRepository();
  repo.createCase({
    id: 'c-rev', uid: 'u1', caseNumber: 'SCS/847/2024', cnr: 'MHCC010145222024',
    caseType: 'Summary Suit', category: 'Decreed', courtName: 'Bombay City Civil Court',
    filingDate: '2024-03-15', plaintiffs: [], defendants: [],
    primaryDefendantName: 'Shashikant D. Ghadigaonkar',
    originalPrincipalPaise: 28_000_000, originalInterestBps: 1800, claimAmountPaise: 29_409_000,
    judgmentDate: '2026-11-23', decreeDate: '2026-11-23', decreePrincipalPaise: 28_000_000,
    courtInterestBps: 900, courtInterestStartDate: '2026-11-23', interestBasis: 'principal_adjudged',
    hasAppeal: false, stayActive: false, createdAt: 1, updatedAt: 1,
  });
  repo.addRecovery('c-rev', {
    id: 'r1', caseId: 'c-rev', clientTxId: 'tx-r1', date: '2027-01-01', month: '2027-01',
    amountPaise: 10_000_000, source: 'Direct Payment', depositedInCourt: false,
    allocatedCostsPaise: 0, allocatedInterestPaise: 0, allocatedPrincipalPaise: 10_000_000,
    isReversal: false, createdAt: 1,
  });
  repo.reverseRecovery('c-rev', 'r1', 'Cheque dishonoured', 'tx-rev-r1');
  const b = repo.getCaseBundle('c-rev');
  const sched = calculateCourtInterestSchedule({
    legalCase: b.legalCase, asOfDate: '2027-11-23', recoveries: b.recoveries,
  });
  assert.equal(sched.totalCourtInterestPaise, 2_520_000); // Full 9% of Rs 2,80,000 restored!
});
