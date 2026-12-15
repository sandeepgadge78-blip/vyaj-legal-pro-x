import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  initLegalWasm,
  isWasmActive,
  resetWasmForTesting,
  calcSimpleInterestPaise,
  daysBetween,
  validateWithdrawal,
  depositStatusCode,
  allocateRecoveryPaise,
  cpc60AttachableSalary,
  executionLimitation,
  sha256Hex,
  tsCalcSimpleInterestPaise,
  tsDaysBetween,
  tsValidateWithdrawal,
  tsDepositStatusCode,
  tsAllocateRecoveryPaise,
  tsCpc60AttachableSalary,
  tsExecutionLimitation,
} from '../.build-test/core/wasm-bridge.js';
import {
  buildCaseFinancialSummary,
  calculateCourtInterestSchedule,
  checkCourtWithdrawalGuard,
  formatRupeesFromPaise,
} from '../.build-test/core/legal-case-engine.js';
import {
  generateMasterVaultKey,
  encryptDocumentEnvelope,
  decryptDocumentEnvelope,
} from '../.build-test/data/legal-document-vault.js';

const wasmBytes = fs.readFileSync('public/wasm/legal_engine.wasm');

test('Rust WASM vs TypeScript BigInt 100% golden parity across financial vectors', async () => {
  const loaded = await initLegalWasm(wasmBytes);
  assert.equal(loaded, true);
  assert.equal(isWasmActive(), true);

  // 1. Sample case interest separation: 18% vs 9% on Rs 2,80,000
  const interestVectors = [
    [28_000_000, 1800, 365, 365, 5_040_000],
    [28_000_000, 900, 365, 365, 2_520_000],
    [28_000_000, 900, 183, 365, 1_263_452],
    [100_000_000, 1250, 730, 365, 25_000_000],
    [0, 900, 365, 365, 0],
  ];
  for (const [p, r, d, basis, expected] of interestVectors) {
    assert.equal(calcSimpleInterestPaise(p, r, d, basis), expected);
    assert.equal(tsCalcSimpleInterestPaise(p, r, d, basis), expected);
  }

  // 2. Date day count parity (leap & non-leap)
  assert.equal(daysBetween(2024, 1, 1, 2025, 1, 1), 366);
  assert.equal(tsDaysBetween(2024, 1, 1, 2025, 1, 1), 366);
  assert.equal(daysBetween(2025, 1, 1, 2026, 1, 1), 365);
  assert.equal(tsDaysBetween(2025, 1, 1, 2026, 1, 1), 365);

  // 3. Deposit & Withdrawal guards parity
  assert.equal(validateWithdrawal(5_000_000, 2_000_000, 3_000_000), tsValidateWithdrawal(5_000_000, 2_000_000, 3_000_000));
  assert.equal(validateWithdrawal(5_000_000, 2_000_000, 3_000_001), 2);
  assert.equal(tsValidateWithdrawal(5_000_000, 2_000_000, 3_000_001), 2);
  assert.equal(depositStatusCode(5_000_000, 2_000_000), tsDepositStatusCode(5_000_000, 2_000_000));

  // 4. Legal appropriation order parity: Costs -> Interest -> Principal
  assert.deepEqual(
    allocateRecoveryPaise(5_000_000, 500_000, 1_500_000, 28_000_000),
    tsAllocateRecoveryPaise(5_000_000, 500_000, 1_500_000, 28_000_000),
  );

  // 5. CPC Sec 60(1)(i) & 12yr/2yr Execution Limitation parity
  assert.equal(cpc60AttachableSalary(4_000_000), tsCpc60AttachableSalary(4_000_000));
  assert.deepEqual(
    executionLimitation(2024, 1, 1, 2026, 2, 1),
    tsExecutionLimitation(2024, 1, 1, 2026, 2, 1),
  );

  // 6. SHA-256 Rust WASM vs WebCrypto fallback parity
  const input = new TextEncoder().encode('VYAJ LEGAL PRO X');
  const wasmHash = await sha256Hex(input);
  resetWasmForTesting();
  const webCryptoHash = await sha256Hex(input);
  assert.equal(wasmHash, webCryptoHash);
  await initLegalWasm(wasmBytes);
});

test('Case financial summary enforces Not verified, O21 R1(4) stop, and anti-double-count', async () => {
  await initLegalWasm(wasmBytes);

  const sampleCase = {
    id: 'case-1',
    uid: 'user-1',
    caseNumber: 'SCS 247/2024',
    cnr: 'MHCC010145222024',
    caseType: 'Summary Civil Suit',
    category: 'Decreed',
    courtName: 'City Civil Court, Mumbai',
    filingDate: '2024-03-01',
    plaintiffs: [{ id: 'p1', role: 'plaintiff', name: 'Sandeep Gadge' }],
    defendants: [{ id: 'd1', role: 'defendant', name: 'Shashikant D. Ghadigaonkar' }],
    primaryDefendantName: 'Shashikant D. Ghadigaonkar',
    originalPrincipalPaise: 28_000_000, // Rs 2,80,000
    originalInterestBps: 1800,          // 18%
    claimAmountPaise: 29_409_000,       // Rs 2,94,090
    judgmentDate: '2026-11-23',
    decreeDate: '2026-11-23',
    decreePrincipalPaise: 28_000_000,
    courtInterestBps: 900,              // 9%
    courtInterestStartDate: '2026-11-23',
    interestBasis: 'principal_adjudged',
    courtAwardedCostsPaise: 1_500_000,
    hasAppeal: false,
    stayActive: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  // Without payment records -> must be Not verified (null), NOT 0!
  const emptySummary = buildCaseFinancialSummary({
    legalCase: sampleCase,
    asOfDate: '2027-11-23',
    recoveries: [],
    deposits: [],
    withdrawals: [],
    expenses: [],
    feePayments: [],
  });
  assert.equal(emptySummary.totalRecoveryPaise, null);
  assert.equal(emptySummary.courtDepositedPaise, null);
  assert.equal(emptySummary.courtDepositStatus, 'Not verified');
  assert.equal(formatRupeesFromPaise(emptySummary.totalRecoveryPaise), 'Not verified');
  assert.equal(emptySummary.pendingCourtInterestPaise, 2_520_000); // Exact 9% of Rs 2,80,000

  // With Rs 50,000 deposit & Rs 20,000 withdrawal -> Recovery stays Rs 50,000 (no double count!)
  const deposit = {
    id: 'dep-1',
    caseId: 'case-1',
    clientTxId: 'tx-dep-1',
    depositDate: '2027-05-24',
    noticeServiceDate: '2027-05-24',
    depositedPaise: 5_000_000,
    createdAt: Date.now(),
  };
  const withdrawal = {
    id: 'wd-1',
    caseId: 'case-1',
    depositId: 'dep-1',
    clientTxId: 'tx-wd-1',
    withdrawalDate: '2027-06-01',
    amountPaise: 2_000_000,
    isReversal: false,
    createdAt: Date.now(),
  };
  const recovery = {
    id: 'rec-1',
    caseId: 'case-1',
    clientTxId: 'tx-rec-1',
    date: '2027-05-24',
    month: '2027-05',
    amountPaise: 5_000_000,
    source: 'Salary',
    depositedInCourt: true,
    courtDepositId: 'dep-1',
    paymentNoticeServiceDate: '2027-05-24',
    allocatedCostsPaise: 0,
    allocatedInterestPaise: 0,
    allocatedPrincipalPaise: 5_000_000,
    isReversal: false,
    createdAt: Date.now(),
  };

  // Guard must block over-withdrawal (> Rs 30,000 remaining)
  const overCheck = checkCourtWithdrawalGuard(deposit, [withdrawal], 3_000_001);
  assert.equal(overCheck.allowed, false);
  const validCheck = checkCourtWithdrawalGuard(deposit, [withdrawal], 3_000_000);
  assert.equal(validCheck.allowed, true);

  const activeSummary = buildCaseFinancialSummary({
    legalCase: sampleCase,
    asOfDate: '2027-11-23',
    recoveries: [recovery],
    deposits: [deposit],
    withdrawals: [withdrawal],
    expenses: [{
      id: 'exp-1',
      caseId: 'case-1',
      clientTxId: 'tx-exp-1',
      category: 'Bailiff visit expenditure',
      sourceModule: 'summons',
      date: '2027-02-01',
      amountPaise: 250_000,
      courtRecoverable: false,
      isReversal: false,
      createdAt: Date.now(),
    }],
    advocateAgreedFeePaise: 3_500_000,
    feePayments: [{
      id: 'fee-1',
      caseId: 'case-1',
      advocateId: 'adv-1',
      clientTxId: 'tx-fee-1',
      feeType: 'Advance',
      amountPaise: 1_500_000,
      date: '2024-03-01',
      isReversal: false,
      createdAt: Date.now(),
    }],
  });

  assert.equal(activeSummary.totalRecoveryPaise, 5_000_000);     // NOT 7,000,000!
  assert.equal(activeSummary.courtDepositedPaise, 5_000_000);
  assert.equal(activeSummary.withdrawnPaise, 2_000_000);
  assert.equal(activeSummary.pendingInCourtPaise, 3_000_000);
  assert.equal(activeSummary.courtDepositStatus, 'Partially Withdrawn');
  assert.equal(activeSummary.advocateFeePendingPaise, 2_000_000);
  assert.equal(activeSummary.actualExpensesPaise, 250_000);
  assert.equal(activeSummary.courtAwardedCostsPaise, 1_500_000);

  // O21 R1(4) interest stop check: interest after 2027-05-24 must be computed on Rs 2,30,000, not Rs 2,80,000
  const sched = calculateCourtInterestSchedule({
    legalCase: sampleCase,
    asOfDate: '2027-11-23',
    recoveries: [recovery],
  });
  assert.equal(sched.lines.length, 2);
  assert.equal(sched.lines[0].principalPaise, 28_000_000);
  assert.equal(sched.lines[1].principalPaise, 23_000_000);
  assert.ok(sched.totalCourtInterestPaise < 2_520_000);
});

test('Court rate segments split interest periods and reject overlapping orders', () => {
  const legalCase = {
    id: 'rate-case', uid: 'u1', caseNumber: 'SCS/1/2026', cnr: 'CNR',
    caseType: 'Civil Suit', category: 'Decreed', courtName: 'Court',
    filingDate: '2026-01-01', plaintiffs: [], defendants: [], primaryDefendantName: 'Party',
    originalPrincipalPaise: 10_000_000, originalInterestBps: 1800, claimAmountPaise: 10_000_000,
    decreePrincipalPaise: 10_000_000, courtInterestBps: 900, courtInterestStartDate: '2026-01-01',
    hasAppeal: false, stayActive: false, createdAt: 1, updatedAt: 1,
  };
  const rateChanges = [{
    startDate: '2026-01-05', endDate: '2026-01-08', rateBps: 1800,
    stage: 'order_modified',
  }];
  const schedule = calculateCourtInterestSchedule({
    legalCase, asOfDate: '2026-01-11', recoveries: [], rateChanges,
  });
  assert.deepEqual(schedule.lines.map((line) => [line.startDate, line.endDate, line.rateBps]), [
    ['2026-01-01', '2026-01-05', 900],
    ['2026-01-05', '2026-01-08', 1800],
    ['2026-01-08', '2026-01-11', 900],
  ]);
  assert.equal(schedule.totalCourtInterestPaise, schedule.lines.reduce((sum, line) => sum + line.interestPaise, 0));

  const overlap = calculateCourtInterestSchedule({
    legalCase, asOfDate: '2026-01-11', recoveries: [],
    rateChanges: [...rateChanges, { ...rateChanges[0], startDate: '2026-01-07', endDate: '2026-01-09' }],
  });
  assert.match(overlap.warnings[0], /overlap/);
  assert.equal(overlap.lines.length, 0);
});

test('Envelope AES-256-GCM PDF vault encrypts, verifies SHA-256, and blocks duplicates', async () => {
  await initLegalWasm(wasmBytes);
  const masterKey = await generateMasterVaultKey();
  const samplePdf = new TextEncoder().encode('%PDF-1.4\nSample Plaint Document\n%%EOF');

  const seenHashes = new Set();
  const { meta, cipherBytes } = await encryptDocumentEnvelope({
    caseId: 'case-1',
    docId: 'doc-1',
    category: 'Plaint',
    fileName: 'plaint.pdf',
    mimeType: 'application/pdf',
    plainBytes: samplePdf,
    masterKey,
    existingSha256Set: seenHashes,
  });
  seenHashes.add(meta.sha256);

  // Duplicate PDF must be rejected
  await assert.rejects(
    encryptDocumentEnvelope({
      caseId: 'case-1',
      docId: 'doc-2',
      category: 'Plaint',
      fileName: 'plaint-copy.pdf',
      mimeType: 'application/pdf',
      plainBytes: samplePdf,
      masterKey,
      existingSha256Set: seenHashes,
    }),
    /Duplicate document blocked/,
  );

  // Decrypt & verify exact byte equality
  const restored = await decryptDocumentEnvelope(meta, cipherBytes, masterKey);
  assert.deepEqual(restored, samplePdf);
});

test('firestore.rules covers all 19 subcollections, blocks dataUrl, and enforces append-only finance', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const requiredSubcollections = [
    'documents', 'advocates', 'feePayments', 'hearings', 'tasks', 'summons', 'bailiffVisits',
    'judgments', 'decrees', 'decreeServices', 'executionCases', 'showCauseNotices',
    'garnisheeNotices', 'recoveries', 'courtDeposits', 'withdrawals', 'expenses', 'auditLogs', 'appeals',
  ];
  for (const sub of requiredSubcollections) {
    assert.ok(rules.includes(`match /${sub}/{docId}`), `Missing subcollection rule: ${sub}`);
  }
  assert.ok(rules.includes("!('dataUrl' in request.resource.data)"), 'Missing dataUrl block');
  assert.ok(rules.includes('allow update, delete: if false;'), 'Missing append-only enforcement');
});
