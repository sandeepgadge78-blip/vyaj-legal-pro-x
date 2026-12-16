import type {
  CaseFinancialSummary,
  CourtDepositRecord,
  DepositStatus,
  ExpenseRecord,
  FeePaymentRecord,
  LegalCase,
  RateSegment,
  RecoveryRecord,
  WithdrawalRecord,
} from '../types/legal.js';
import {
  allocateRecoveryPaise,
  calcSimpleInterestPaise,
  cpc60AttachableSalary,
  daysBetween,
  depositStatusCode,
  executionLimitation,
  isValidDate,
  validateDateOrder,
  validateFinancialBounds,
  validateWithdrawal,
} from './wasm-bridge.js';

export function parseIsoDate(iso: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!isValidDate(y, mo, d)) return null;
  return [y, mo, d];
}

export function formatRupeesFromPaise(paise: number | null | undefined): string {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) {
    return 'Not verified';
  }
  const neg = paise < 0;
  const abs = Math.abs(Math.trunc(paise));
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const formatted = rupees.toLocaleString('en-IN');
  const suffix = rem === 0 ? '' : `.${String(rem).padStart(2, '0')}`;
  return `${neg ? '-' : ''}₹${formatted}${suffix}`;
}

export function decodeDepositStatus(code: number): DepositStatus {
  switch (code) {
    case 0: return 'Not verified';
    case 1: return 'Pending in Court';
    case 2: return 'Partially Withdrawn';
    case 3: return 'Fully Withdrawn';
    default: return 'Invalid';
  }
}

export interface InterestLineItem {
  stage: RateSegment['stage'];
  startDate: string;
  endDate: string;
  days: number;
  principalPaise: number;
  rateBps: number;
  interestPaise: number;
  note?: string;
}

/**
 * Computes date-wise Court Interest with strict separation of Agreement (e.g. 18%) vs Court (e.g. 9%).
 * Stops interest on principal portion satisfied by Court Deposit once Order 21 Rule 1(4) notice is served.
 */
export function calculateCourtInterestSchedule(params: {
  legalCase: LegalCase;
  asOfDate: string;
  rateChanges?: RateSegment[];
  recoveries: RecoveryRecord[];
  dayBasis?: number;
}): {
  lines: InterestLineItem[];
  totalCourtInterestPaise: number;
  remainingPrincipalPaise: number;
  warnings: string[];
} {
  const { legalCase, asOfDate, recoveries, dayBasis = 365 } = params;
  const rateChanges = params.rateChanges ?? legalCase.courtRateSegments ?? [];
  const warnings: string[] = [];
  const invalidSegment = rateChanges.some((segment) => {
    const start = parseIsoDate(segment.startDate);
    const end = parseIsoDate(segment.endDate);
    return !start || !end ||
      segment.startDate >= segment.endDate ||
      !Number.isInteger(segment.rateBps) || segment.rateBps < 0 || segment.rateBps > 10_000 ||
      !['pre_suit', 'pendente_lite', 'post_decree', 'order_modified'].includes(segment.stage);
  });
  const orderedSegments = [...rateChanges].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const overlappingSegments = orderedSegments.some((segment, index) =>
    index > 0 && segment.startDate < orderedSegments[index - 1]!.endDate,
  );
  if (invalidSegment || overlappingSegments) {
    return {
      lines: [],
      totalCourtInterestPaise: 0,
      remainingPrincipalPaise: legalCase.interestBasis === 'decreetal_amount'
        ? legalCase.claimAmountPaise
        : (legalCase.decreePrincipalPaise ?? legalCase.originalPrincipalPaise),
      warnings: [invalidSegment ? 'One or more court rate segments are invalid.' : 'Court rate segments overlap; interest was not estimated.'],
    };
  }

  const principalBase =
    legalCase.interestBasis === 'decreetal_amount'
      ? legalCase.claimAmountPaise
      : (legalCase.decreePrincipalPaise ?? legalCase.originalPrincipalPaise);

  const startIso = legalCase.courtInterestStartDate ?? legalCase.decreeDate ?? legalCase.judgmentDate;
  const endIso = legalCase.courtInterestEndDate && legalCase.courtInterestEndDate < asOfDate
    ? legalCase.courtInterestEndDate
    : asOfDate;

  if (!startIso || legalCase.courtInterestBps === undefined || legalCase.courtInterestBps === null) {
    return {
      lines: [],
      totalCourtInterestPaise: 0,
      remainingPrincipalPaise: principalBase,
      warnings: ['Court interest start date or court-approved rate is not verified.'],
    };
  }

  const pStart = parseIsoDate(startIso);
  const pEnd = parseIsoDate(endIso);
  if (!pStart || !pEnd) {
    return {
      lines: [],
      totalCourtInterestPaise: 0,
      remainingPrincipalPaise: principalBase,
      warnings: ['Invalid start or end date for interest calculation.'],
    };
  }
  if (validateDateOrder(pStart[0], pStart[1], pStart[2], pEnd[0], pEnd[1], pEnd[2]) !== 0) {
    return {
      lines: [],
      totalCourtInterestPaise: 0,
      remainingPrincipalPaise: principalBase,
      warnings: ['As-of date is earlier than court interest start date.'],
    };
  }

  // Build ordered timeline boundaries (rate changes + principal-reducing payments / O21 R1(4) notice dates)
  const reversedRecoveryIds = new Set(recoveries.filter((r) => r.isReversal && r.reversesId).map((r) => r.reversesId!));
  const effectiveReductions = recoveries
    .filter((r) => !r.isReversal && !reversedRecoveryIds.has(r.id) && r.allocatedPrincipalPaise > 0)
    .filter((r) => !r.depositedInCourt || Boolean(r.paymentNoticeServiceDate))
    .map((r) => ({
      effectiveDate: r.depositedInCourt ? r.paymentNoticeServiceDate! : r.date,
      principalReducedPaise: r.allocatedPrincipalPaise,
      isO21Stop: Boolean(r.depositedInCourt && r.paymentNoticeServiceDate),
    }))
    .filter((x) => parseIsoDate(x.effectiveDate) !== null)
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));

  const dateSet = new Set<string>([startIso, endIso]);
  for (const seg of rateChanges) {
    if (seg.startDate > startIso && seg.startDate < endIso) dateSet.add(seg.startDate);
    if (seg.endDate > startIso && seg.endDate < endIso) dateSet.add(seg.endDate);
  }
  for (const red of effectiveReductions) {
    if (red.effectiveDate > startIso && red.effectiveDate < endIso) dateSet.add(red.effectiveDate);
  }

  const boundaries = Array.from(dateSet).sort();
  let runningPrincipal = principalBase;
  let totalInterest = 0;
  const lines: InterestLineItem[] = [];

  for (let i = 0; i < boundaries.length - 1; i++) {
    const segStart = boundaries[i]!;
    const segEnd = boundaries[i + 1]!;

    // Apply principal reductions effective on or before segStart (once per boundary)
    if (i === 0) {
      for (const red of effectiveReductions) {
        if (red.effectiveDate <= segStart) {
          runningPrincipal = Math.max(0, runningPrincipal - red.principalReducedPaise);
        }
      }
    } else {
      for (const red of effectiveReductions) {
        if (red.effectiveDate === segStart) {
          runningPrincipal = Math.max(0, runningPrincipal - red.principalReducedPaise);
        }
      }
    }

    const activeOverride = rateChanges.find((rc) => rc.startDate <= segStart && rc.endDate >= segEnd);
    const rateBps = activeOverride ? activeOverride.rateBps : legalCase.courtInterestBps;
    const stage = activeOverride ? activeOverride.stage : 'post_decree';

    const d1 = parseIsoDate(segStart)!;
    const d2 = parseIsoDate(segEnd)!;
    const days = daysBetween(d1[0], d1[1], d1[2], d2[0], d2[1], d2[2]);
    const interest = calcSimpleInterestPaise(runningPrincipal, rateBps, days, dayBasis);

    if (days > 0) {
      totalInterest += interest;
      lines.push({
        stage,
        startDate: segStart,
        endDate: segEnd,
        days,
        principalPaise: runningPrincipal,
        rateBps,
        interestPaise: interest,
      });
    }
  }

  // Apply reductions occurring on endIso (or <= endIso when startIso === endIso)
  if (boundaries.length === 1) {
    for (const red of effectiveReductions) {
      if (red.effectiveDate <= endIso) {
        runningPrincipal = Math.max(0, runningPrincipal - red.principalReducedPaise);
      }
    }
  } else {
    for (const red of effectiveReductions) {
      if (red.effectiveDate === endIso) {
        runningPrincipal = Math.max(0, runningPrincipal - red.principalReducedPaise);
      }
    }
  }

  return {
    lines,
    totalCourtInterestPaise: totalInterest,
    remainingPrincipalPaise: runningPrincipal,
    warnings,
  };
}

/**
 * Validates a new Court Withdrawal against existing deposits (prevents over-withdrawal & double-counting).
 */
export function checkCourtWithdrawalGuard(
  deposit: CourtDepositRecord,
  existingWithdrawals: WithdrawalRecord[],
  newWithdrawalPaise: number,
): { allowed: true } | { allowed: false; reason: string } {
  const netWithdrawn = existingWithdrawals
    .filter((w) => w.depositId === deposit.id)
    .reduce((sum, w) => sum + w.amountPaise, 0);

  const code = validateWithdrawal(deposit.depositedPaise, netWithdrawn, newWithdrawalPaise);
  if (code === 1) return { allowed: false, reason: 'Withdrawal amount must be greater than zero.' };
  if (code === 2) {
    const remaining = Math.max(0, deposit.depositedPaise - netWithdrawn);
    return {
      allowed: false,
      reason: `Withdrawal exceeds pending Court deposit balance (${formatRupeesFromPaise(remaining)} available).`,
    };
  }
  return { allowed: true };
}

/**
 * Allocates a recovery payment strictly in legal order: Costs -> Interest -> Principal -> Excess.
 */
export function computeRecoveryAllocation(
  paymentPaise: number,
  pendingCostsPaise: number,
  pendingInterestPaise: number,
  pendingPrincipalPaise: number,
): {
  allocatedCostsPaise: number;
  allocatedInterestPaise: number;
  allocatedPrincipalPaise: number;
  excessPaise: number;
} {
  const [c, i, p, ex] = allocateRecoveryPaise(
    paymentPaise,
    pendingCostsPaise,
    pendingInterestPaise,
    pendingPrincipalPaise,
  );
  return {
    allocatedCostsPaise: c,
    allocatedInterestPaise: i,
    allocatedPrincipalPaise: p,
    excessPaise: ex,
  };
}

/**
 * Builds complete Case Card Summary.
 * Spec rule: Never fills zero or guesses if actual verified records do not exist -> returns null ("Not verified").
 * Deposit & Withdrawal are NEVER double-counted as two separate recoveries.
 */
export function buildCaseFinancialSummary(params: {
  legalCase: LegalCase;
  asOfDate: string;
  recoveries: RecoveryRecord[];
  deposits: CourtDepositRecord[];
  withdrawals: WithdrawalRecord[];
  expenses: ExpenseRecord[];
  advocateAgreedFeePaise?: number | null;
  feePayments: FeePaymentRecord[];
  rateChanges?: RateSegment[];
}): CaseFinancialSummary {
  const {
    legalCase,
    asOfDate,
    recoveries,
    deposits,
    withdrawals,
    expenses,
    advocateAgreedFeePaise = null,
    feePayments,
    rateChanges = [],
  } = params;
  const effectiveRateChanges = rateChanges.length > 0 ? rateChanges : legalCase.courtRateSegments ?? [];

  const reversedRecoveryIds = new Set(
    recoveries.filter((r) => r.isReversal && r.reversesId).map((r) => r.reversesId!),
  );
  const activeDeposits = deposits.filter((d) => !d.recoveryId || !reversedRecoveryIds.has(d.recoveryId));
  const activeDepositIds = new Set(activeDeposits.map((d) => d.id));
  const hasVerifiedPaymentRecords = recoveries.length > 0 || activeDeposits.length > 0;

  // Net recovery (reversals carry negative amountPaise; withdrawals are NOT added to recovery!)
  const totalRecoveryPaise = hasVerifiedPaymentRecords
    ? recoveries.reduce((sum, r) => sum + r.amountPaise, 0)
    : null;

  const totalDepositedPaise = activeDeposits.length > 0
    ? activeDeposits.reduce((sum, d) => sum + d.depositedPaise, 0)
    : null;

  const totalWithdrawnPaise = activeDeposits.length > 0
    ? withdrawals.filter((w) => activeDepositIds.has(w.depositId)).reduce((sum, w) => sum + w.amountPaise, 0)
    : null;

  const pendingInCourtPaise =
    totalDepositedPaise !== null && totalWithdrawnPaise !== null
      ? Math.max(0, totalDepositedPaise - totalWithdrawnPaise)
      : null;

  const statusCode =
    totalDepositedPaise !== null && totalWithdrawnPaise !== null
      ? depositStatusCode(totalDepositedPaise, totalWithdrawnPaise)
      : 0;

  const interestResult = calculateCourtInterestSchedule({
    legalCase,
    asOfDate,
    rateChanges: effectiveRateChanges,
    recoveries,
  });

  const interestVerified =
    interestResult.warnings.length === 0 &&
    legalCase.courtInterestBps !== undefined &&
    legalCase.courtInterestBps !== null &&
    Boolean(legalCase.courtInterestStartDate ?? legalCase.decreeDate ?? legalCase.judgmentDate);

  const interestPaidPaise = recoveries.reduce((s, r) => s + r.allocatedInterestPaise, 0);
  const pendingCourtInterestPaise = interestVerified
    ? Math.max(0, interestResult.totalCourtInterestPaise - interestPaidPaise)
    : null;

  const awardedCosts = legalCase.courtAwardedCostsPaise ?? null;
  const costsPaidPaise = recoveries.reduce((s, r) => s + r.allocatedCostsPaise, 0);
  const pendingAwardedCosts = awardedCosts !== null ? Math.max(0, awardedCosts - costsPaidPaise) : 0;

  const totalRecoverablePaise =
    pendingCourtInterestPaise !== null
      ? interestResult.remainingPrincipalPaise + pendingCourtInterestPaise + pendingAwardedCosts
      : null;

  const feePaidPaise = feePayments.length > 0
    ? feePayments.reduce((s, f) => s + f.amountPaise, 0)
    : null;

  const advocateFeePendingPaise =
    advocateAgreedFeePaise !== null
      ? Math.max(0, advocateAgreedFeePaise - (feePaidPaise ?? 0))
      : null;

  // Actual expenses tracked separately from Court-awarded recoverable costs
  const actualExpensesPaise = expenses.reduce((s, e) => s + e.amountPaise, 0);

  let darkhastDaysRemaining: number | null = null;
  let requiresOrder21Rule22ShowCause = false;
  const decreeAnchor = legalCase.decreeDate ?? legalCase.judgmentDate;
  if (decreeAnchor) {
    const pDec = parseIsoDate(decreeAnchor);
    const pAsOf = parseIsoDate(asOfDate);
    if (pDec && pAsOf) {
      const [daysLeft, needsSc] = executionLimitation(
        pDec[0], pDec[1], pDec[2],
        pAsOf[0], pAsOf[1], pAsOf[2],
      );
      if (daysLeft > -999000) {
        darkhastDaysRemaining = daysLeft;
        requiresOrder21Rule22ShowCause = needsSc === 1;
      }
    }
  }

  return {
    originalPrincipalPaise: legalCase.originalPrincipalPaise,
    claimAmountPaise: legalCase.claimAmountPaise,
    decreePrincipalPaise: legalCase.decreePrincipalPaise ?? null,
    originalInterestBps: legalCase.originalInterestBps,
    courtInterestBps: legalCase.courtInterestBps ?? null,
    pendingCourtInterestPaise,
    totalRecoverablePaise,
    totalRecoveryPaise,
    courtDepositedPaise: totalDepositedPaise,
    withdrawnPaise: totalWithdrawnPaise,
    pendingInCourtPaise,
    courtDepositStatus: decodeDepositStatus(statusCode),
    advocateFeeAgreedPaise: advocateAgreedFeePaise,
    advocateFeePaidPaise: feePaidPaise,
    advocateFeePendingPaise,
    actualExpensesPaise,
    courtAwardedCostsPaise: awardedCosts,
    darkhastDaysRemaining,
    requiresOrder21Rule22ShowCause,
    hasVerifiedPaymentRecords,
  };
}

export function validateCaseFinancialInput(amountPaise: number, rateBps: number): string | null {
  const code = validateFinancialBounds(amountPaise, rateBps);
  if (code === 3) return 'Amount is outside valid legal bounds.';
  if (code === 4) return 'Interest rate must be between 0% and 100%.';
  return null;
}

export function computeAdvisoryAttachableSalaryPaise(netSalaryPaise: number): number {
  return cpc60AttachableSalary(netSalaryPaise);
}

export function calculateMaharashtraCourtFeeRefund(params: {
  courtFeePaidPaise: number;
  mode: 'Lok Adalat (Sec 21 LSA)' | 'Mediation (Sec 89 CPC)' | 'Court Consent Terms (O23 R3)' | 'Out-of-Court Compromise / OTS';
  preEvidenceStage: boolean;
}): { refundPaise: number; refundPct: number; legalBasis: string } {
  const paid = Math.max(0, Math.round(params.courtFeePaidPaise));
  if (paid === 0) return { refundPaise: 0, refundPct: 0, legalBasis: 'Court fee amount not recorded yet.' };
  if (params.mode === 'Lok Adalat (Sec 21 LSA)' || params.mode === 'Mediation (Sec 89 CPC)') {
    return { refundPaise: paid, refundPct: 100, legalBasis: '100% Refund — Sec 21 LSA Act / Sec 89 CPC' };
  }
  if (params.preEvidenceStage) {
    return { refundPaise: Math.round(paid / 2), refundPct: 50, legalBasis: '50% Refund — Sec 43(1) Maharashtra Court Fees Act, 1959' };
  }
  return { refundPaise: 0, refundPct: 0, legalBasis: 'Post-evidence / post-decree — subject to Court order' };
}

export function calculateSettlementMetrics(params: {
  baselineClaimPaise: number;
  settledAmountPaise: number;
  amountReceivedPaise: number;
}): { waiverPaise: number; waiverPct: number; balancePaise: number } {
  const baseline = Math.max(0, Math.round(params.baselineClaimPaise));
  const settled = Math.max(0, Math.round(params.settledAmountPaise));
  const received = Math.max(0, Math.round(params.amountReceivedPaise));
  const waiverPaise = Math.max(0, baseline - settled);
  const waiverPct = baseline > 0 ? Math.round((waiverPaise / baseline) * 1000) / 10 : 0;
  return { waiverPaise, waiverPct, balancePaise: Math.max(0, settled - received) };
}
