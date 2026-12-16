import {
  buildCaseFinancialSummary,
  calculateCourtInterestSchedule,
  formatRupeesFromPaise,
} from '../core/legal-case-engine.js';
import type { LegalCaseBundle } from './legal-case-repo.js';

export type ReportType =
  | 'complete_case'
  | 'court_interest'
  | 'monthly_recovery'
  | 'court_deposit'
  | 'withdrawal'
  | 'pending_court_balance'
  | 'advocate_fee'
  | 'bailiff_expense'
  | 'summons_decree'
  | 'court_expense'
  | 'evidence_index'
  | 'all_case_summary';

export interface ReportDefinition {
  type: ReportType;
  label: string;
  subtitle: string;
  requiresSingleCase: boolean;
}

export const ALL_12_REPORTS: ReportDefinition[] = [
  { type: 'complete_case', label: 'Complete Case Report', subtitle: 'Sampurna case history', requiresSingleCase: true },
  { type: 'court_interest', label: 'Court Interest Statement', subtitle: 'Date-wise interest calculation', requiresSingleCase: true },
  { type: 'monthly_recovery', label: 'Monthly Recovery Report', subtitle: 'Mahinyanusar recovery', requiresSingleCase: true },
  { type: 'court_deposit', label: 'Court Deposit Statement', subtitle: 'Court madhye jama rakkam', requiresSingleCase: true },
  { type: 'withdrawal', label: 'Withdrawal Statement', subtitle: 'Pratyaksh prapt rakkam', requiresSingleCase: true },
  { type: 'pending_court_balance', label: 'Pending Court Balance', subtitle: 'Ajun Court madhye aslele paise', requiresSingleCase: true },
  { type: 'advocate_fee', label: 'Advocate Fee Report', subtitle: 'Paid ani pending fees', requiresSingleCase: true },
  { type: 'bailiff_expense', label: 'Bailiff Expense Report', subtitle: 'Visit-wise expenses', requiresSingleCase: true },
  { type: 'summons_decree', label: 'Summons/Decree Report', subtitle: 'Service history ani status', requiresSingleCase: true },
  { type: 'court_expense', label: 'Court Expense Report', subtitle: 'Total legal expenses', requiresSingleCase: true },
  { type: 'evidence_index', label: 'Evidence Index', subtitle: 'Document ani exhibit list', requiresSingleCase: true },
  { type: 'all_case_summary', label: 'All Case Summary', subtitle: 'Sarva cases cha consolidated report', requiresSingleCase: false },
];

export interface TabularReport {
  title: string;
  generatedAt: string;
  metaLines: string[];
  headers: string[];
  rows: string[][];
  footerLines: string[];
}

export function buildLegalReport(params: {
  type: ReportType;
  bundles: LegalCaseBundle[];
  caseId?: string;
  asOfDate: string;
}): TabularReport {
  const { type, bundles, caseId, asOfDate } = params;
  const nowStr = new Date().toLocaleString('en-IN');

  if (type === 'all_case_summary') {
    const rows = bundles.map((b) => {
      const agreed = b.advocates.length ? b.advocates.reduce((s, a) => s + a.agreedTotalFeePaise, 0) : null;
      const sum = buildCaseFinancialSummary({
        legalCase: b.legalCase, asOfDate, recoveries: b.recoveries, deposits: b.courtDeposits,
        withdrawals: b.withdrawals, expenses: b.expenses, advocateAgreedFeePaise: agreed, feePayments: b.feePayments,
      });
      return [
        b.legalCase.caseNumber,
        b.legalCase.primaryDefendantName,
        b.legalCase.category,
        formatRupeesFromPaise(sum.originalPrincipalPaise),
        formatRupeesFromPaise(sum.claimAmountPaise),
        formatRupeesFromPaise(sum.pendingCourtInterestPaise),
        formatRupeesFromPaise(sum.totalRecoveryPaise),
        formatRupeesFromPaise(sum.pendingInCourtPaise),
        b.legalCase.nextHearingDate ?? 'None',
      ];
    });
    return {
      title: 'All Case Summary — VYAJ LEGAL PRO X',
      generatedAt: nowStr,
      metaLines: [`As-of Date: ${asOfDate}`, `Total Cases: ${bundles.length}`],
      headers: ['Case No', 'Defendant', 'Status', 'Mool Muddal', 'Claim', 'Baki Court Int.', 'Total Recovery', 'Pending in Court', 'Next Hearing'],
      rows,
      footerLines: ['Note: Unverified payment records are shown as "Not verified" (never guessed).'],
    };
  }

  const bundle = bundles.find((b) => b.legalCase.id === caseId) ?? bundles[0];
  if (!bundle) {
    return {
      title: 'No Case Selected',
      generatedAt: nowStr,
      metaLines: [],
      headers: ['Info'],
      rows: [['No court case available to generate report.']],
      footerLines: [],
    };
  }

  const c = bundle.legalCase;
  const agreed = bundle.advocates.length ? bundle.advocates.reduce((s, a) => s + a.agreedTotalFeePaise, 0) : null;
  const sum = buildCaseFinancialSummary({
    legalCase: c, asOfDate, recoveries: bundle.recoveries, deposits: bundle.courtDeposits,
    withdrawals: bundle.withdrawals, expenses: bundle.expenses, advocateAgreedFeePaise: agreed, feePayments: bundle.feePayments,
  });
  const baseMeta = [
    `Case: ${c.caseNumber} | CNR: ${c.cnr} | Status: ${c.category}`,
    `Defendant: ${c.primaryDefendantName} | Court: ${c.courtName} | As-of: ${asOfDate}`,
  ];

  switch (type) {
    case 'complete_case':
      return {
        title: 'Complete Case Report',
        generatedAt: nowStr,
        metaLines: baseMeta,
        headers: ['Particulars', 'Verified Value'],
        rows: [
          ['Mool Muddal', formatRupeesFromPaise(sum.originalPrincipalPaise)],
          ['Claim Amount', formatRupeesFromPaise(sum.claimAmountPaise)],
          ['Original Agreement Rate', `${c.originalInterestBps / 100}%`],
          ['Court-Approved Interest Rate', c.courtInterestBps !== undefined ? `${c.courtInterestBps / 100}%` : 'Not verified'],
          ['Judgment / Decree Date', `${c.judgmentDate ?? 'Not verified'} / ${c.decreeDate ?? 'Not verified'}`],
          ['Baki Court Interest', formatRupeesFromPaise(sum.pendingCourtInterestPaise)],
          ['Total Recoverable', formatRupeesFromPaise(sum.totalRecoverablePaise)],
          ['Total Recovery', formatRupeesFromPaise(sum.totalRecoveryPaise)],
          ['Deposited in Court', formatRupeesFromPaise(sum.courtDepositedPaise)],
          ['Withdrawn', formatRupeesFromPaise(sum.withdrawnPaise)],
          ['Pending in Court', `${formatRupeesFromPaise(sum.pendingInCourtPaise)} (${sum.courtDepositStatus})`],
          ['Advocate Fee Pending', formatRupeesFromPaise(sum.advocateFeePendingPaise)],
          ['Actual Expenses / Court Awarded Costs', `${formatRupeesFromPaise(sum.actualExpensesPaise)} / ${formatRupeesFromPaise(sum.courtAwardedCostsPaise)}`],
          ['Next Hearing Date', c.nextHearingDate ?? 'None scheduled'],
        ],
        footerLines: [`Documents: ${bundle.documents.length} | Hearings: ${bundle.hearings.length} | Audit Logs: ${bundle.auditLogs.length}`],
      };

    case 'court_interest': {
      const sched = calculateCourtInterestSchedule({ legalCase: c, asOfDate, recoveries: bundle.recoveries });
      return {
        title: 'Court Interest Statement (Date-Wise)',
        generatedAt: nowStr,
        metaLines: baseMeta,
        headers: ['Stage', 'From', 'To', 'Days', 'Principal Base', 'Rate', 'Interest'],
        rows: sched.lines.map((l) => [
          l.stage, l.startDate, l.endDate, String(l.days),
          formatRupeesFromPaise(l.principalPaise), `${l.rateBps / 100}%`, formatRupeesFromPaise(l.interestPaise),
        ]),
        footerLines: [
          `Total Court Interest Computed: ${formatRupeesFromPaise(sched.totalCourtInterestPaise)}`,
          `Pending Court Interest: ${formatRupeesFromPaise(sum.pendingCourtInterestPaise)}`,
        ],
      };
    }

    case 'monthly_recovery': {
      const byMonth = new Map<string, { count: number; total: number }>();
      for (const r of bundle.recoveries) {
        const cur = byMonth.get(r.month) ?? { count: 0, total: 0 };
        cur.count += 1;
        cur.total += r.amountPaise;
        byMonth.set(r.month, cur);
      }
      const rows = Array.from(byMonth.entries()).sort().map(([m, v]) => [m, String(v.count), formatRupeesFromPaise(v.total)]);
      return {
        title: 'Monthly Recovery Report',
        generatedAt: nowStr,
        metaLines: baseMeta,
        headers: ['Month', 'Transactions', 'Net Recovery'],
        rows: rows.length ? rows : [['-', '0', 'Not verified']],
        footerLines: [`Total Recovery: ${formatRupeesFromPaise(sum.totalRecoveryPaise)}`],
      };
    }

    case 'court_deposit':
      return {
        title: 'Court Deposit Statement',
        generatedAt: nowStr,
        metaLines: baseMeta,
        headers: ['Deposit Date', 'Reference', 'O21 R1(4) Notice Date', 'Deposited Amount'],
        rows: bundle.courtDeposits.map((d) => [d.depositDate, d.referenceNumber ?? d.id, d.noticeServiceDate ?? '-', formatRupeesFromPaise(d.depositedPaise)]),
        footerLines: [`Total Deposited in Court: ${formatRupeesFromPaise(sum.courtDepositedPaise)}`],
      };

    case 'withdrawal':
      return {
        title: 'Court Withdrawal Statement',
        generatedAt: nowStr,
        metaLines: baseMeta,
        headers: ['Withdrawal Date', 'Deposit ID', 'Voucher Ref', 'Amount'],
        rows: bundle.withdrawals.map((w) => [w.withdrawalDate, w.depositId, w.referenceNumber ?? '-', formatRupeesFromPaise(w.amountPaise)]),
        footerLines: [`Total Withdrawn: ${formatRupeesFromPaise(sum.withdrawnPaise)}`],
      };

    case 'pending_court_balance':
      return {
        title: 'Pending Court Balance Statement',
        generatedAt: nowStr,
        metaLines: baseMeta,
        headers: ['Deposit ID', 'Date', 'Deposited', 'Withdrawn', 'Pending in Court'],
        rows: bundle.courtDeposits.map((d) => {
          const wd = bundle.withdrawals.filter((w) => w.depositId === d.id).reduce((s, w) => s + w.amountPaise, 0);
          return [d.id, d.depositDate, formatRupeesFromPaise(d.depositedPaise), formatRupeesFromPaise(wd), formatRupeesFromPaise(Math.max(0, d.depositedPaise - wd))];
        }),
        footerLines: [`Total Pending in Court: ${formatRupeesFromPaise(sum.pendingInCourtPaise)} (${sum.courtDepositStatus})`],
      };

    case 'advocate_fee':
      return {
        title: 'Advocate Fee Report (Audited Ledger)',
        generatedAt: nowStr,
        metaLines: baseMeta,
        headers: ['Date', 'Fee Type', 'Amount', 'Audit Note'],
        rows: bundle.feePayments.map((f) => [f.date, f.feeType, formatRupeesFromPaise(f.amountPaise), f.isReversal ? `REVERSAL: ${f.reversalReason ?? ''}` : 'Verified']),
        footerLines: [
          `Agreed Total Fee: ${formatRupeesFromPaise(sum.advocateFeeAgreedPaise)} | Paid: ${formatRupeesFromPaise(sum.advocateFeePaidPaise)} | Pending: ${formatRupeesFromPaise(sum.advocateFeePendingPaise)}`,
        ],
      };

    case 'bailiff_expense':
      return {
        title: 'Bailiff Expense Report (Visit-Wise)',
        generatedAt: nowStr,
        metaLines: baseMeta,
        headers: ['Date/Time', 'Bailiff', 'Place', 'Result', 'Process Fee', 'Travel', 'Total'],
        rows: bundle.bailiffVisits.map((v) => {
          const tot = v.processFeePaise + v.travelExpensePaise + v.additionalLawfulExpensePaise;
          return [v.visitDateTime, v.bailiffName, v.visitPlace, v.serviceResult, formatRupeesFromPaise(v.processFeePaise), formatRupeesFromPaise(v.travelExpensePaise), formatRupeesFromPaise(tot)];
        }),
        footerLines: [`Total Visits: ${bundle.bailiffVisits.length}`],
      };

    case 'summons_decree':
      return {
        title: 'Summons & Decree Service Report',
        generatedAt: nowStr,
        metaLines: baseMeta,
        headers: ['Type', 'Number / Office', 'Date', 'Officer / Defendant', 'Status / Inward'],
        rows: [
          ...bundle.summons.map((s) => ['Summons', s.summonsNumber, s.issueDate, s.defendantName, s.serviceDeadline ?? 'Issued']),
          ...bundle.decreeServices.map((ds) => ['Decree Service', ds.officeName, ds.serviceDate, ds.receivingOfficer ?? '-', ds.inwardNumber ?? 'Served']),
        ],
        footerLines: [`Summons: ${bundle.summons.length} | Decree Services: ${bundle.decreeServices.length}`],
      };

    case 'court_expense':
      return {
        title: 'Court Expense Report (Actual vs Court-Awarded)',
        generatedAt: nowStr,
        metaLines: baseMeta,
        headers: ['Date', 'Category', 'Source Module', 'Amount', 'Notes'],
        rows: bundle.expenses.map((e) => [e.date, e.category, e.sourceModule, formatRupeesFromPaise(e.amountPaise), e.notes ?? '-']),
        footerLines: [
          `Total Actual Expenses: ${formatRupeesFromPaise(sum.actualExpensesPaise)} | Court-Awarded Recoverable Costs: ${formatRupeesFromPaise(sum.courtAwardedCostsPaise)}`,
        ],
      };

    case 'evidence_index':
      return {
        title: 'Evidence & Document Index',
        generatedAt: nowStr,
        metaLines: baseMeta,
        headers: ['Category', 'Ver', 'File Name', 'Doc Date', 'Exhibit No', 'SHA-256 (Short)'],
        rows: bundle.documents.map((d) => [d.category, `v${d.version}`, d.fileName, d.documentDate ?? '-', d.exhibitNumber ?? '-', d.sha256.slice(0, 16)]),
        footerLines: [`Total Vault Documents: ${bundle.documents.length}`],
      };
  }
}

/**
 * Safe Excel-compatible CSV serializer (neutralizes CSV formula injection: =, +, -, @, tab, CR).
 */
export function sanitizeExcelCell(raw: string): string {
  const s = String(raw ?? '');
  const trimmed = s.trimStart();
  const safe = /^[=+\-@\t\r]/.test(trimmed) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function reportToSafeExcelCsv(report: TabularReport): string {
  const lines: string[] = [];
  lines.push(sanitizeExcelCell(report.title));
  for (const m of report.metaLines) lines.push(sanitizeExcelCell(m));
  lines.push('');
  lines.push(report.headers.map(sanitizeExcelCell).join(','));
  for (const row of report.rows) {
    lines.push(row.map(sanitizeExcelCell).join(','));
  }
  lines.push('');
  for (const f of report.footerLines) lines.push(sanitizeExcelCell(f));
  return '\uFEFF' + lines.join('\r\n'); // UTF-8 BOM for clean Marathi/Rupee display in Excel
}

export interface ReminderSlot {
  hearingId: string;
  caseId: string;
  caseNumber: string;
  defendantName: string;
  hearingDate: string;
  reminderDate: string; // Day before hearing
  timeIst: '10:00' | '16:00' | '18:00';
  label: 'First Reminder' | 'Second Reminder' | 'Final Reminder';
}

function minusOneDayIso(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - 1));
  return d.toISOString().slice(0, 10);
}

/**
 * Builds 10:00 AM / 4:00 PM / 6:00 PM day-before reminders only for active Scheduled hearings.
 * Rescheduled/Adjourned/Completed hearings automatically cancel previous reminders.
 */
export function buildHearingReminderSlots(bundles: LegalCaseBundle[]): ReminderSlot[] {
  const slots: ReminderSlot[] = [];
  const times: Array<['10:00' | '16:00' | '18:00', 'First Reminder' | 'Second Reminder' | 'Final Reminder']> = [
    ['10:00', 'First Reminder'],
    ['16:00', 'Second Reminder'],
    ['18:00', 'Final Reminder'],
  ];

  for (const b of bundles) {
    for (const h of b.hearings) {
      if (h.status !== 'Scheduled' || !h.remindersScheduled) continue;
      const dayBefore = minusOneDayIso(h.hearingDate);
      for (const [timeIst, label] of times) {
        slots.push({
          hearingId: h.id,
          caseId: b.legalCase.id,
          caseNumber: b.legalCase.caseNumber,
          defendantName: b.legalCase.primaryDefendantName,
          hearingDate: h.hearingDate,
          reminderDate: dayBefore,
          timeIst,
          label,
        });
      }
    }
  }
  return slots.sort((a, b) => `${a.reminderDate} ${a.timeIst}`.localeCompare(`${b.reminderDate} ${b.timeIst}`));
}

/**
 * Exports all Scheduled Court Hearings as a native RFC 5545 .ics calendar file
 * with 10 AM, 4 PM, and 6 PM day-before phone alerts (100% offline-reliable).
 */
function escapeIcsText(raw: string): string {
  return String(raw ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

export function buildHearingsIcs(bundles: LegalCaseBundle[]): string {
  const dtStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//VYAJ LEGAL PRO X//Court Hearing Calendar//EN',
    'CALSCALE:GREGORIAN',
  ];

  for (const b of bundles) {
    for (const h of b.hearings) {
      if (h.status !== 'Scheduled') continue;
      const dt = h.hearingDate.replace(/-/g, '');
      lines.push(
        'BEGIN:VEVENT',
        `UID:${h.id}@vyaj-legal-pro-x`,
        `DTSTAMP:${dtStamp}`,
        `DTSTART;VALUE=DATE:${dt}`,
        `SUMMARY:${escapeIcsText(`Court Hearing: ${b.legalCase.caseNumber} (${b.legalCase.primaryDefendantName})`)}`,
        `LOCATION:${escapeIcsText(b.legalCase.courtName)}`,
        `DESCRIPTION:${escapeIcsText(h.purpose ?? 'Scheduled Court Hearing')}`,
        'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:First Reminder (10 AM Day Before)', 'TRIGGER:-PT14H', 'END:VALARM',
        'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Second Reminder (4 PM Day Before)', 'TRIGGER:-PT8H', 'END:VALARM',
        'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Final Reminder (6 PM Day Before)', 'TRIGGER:-PT6H', 'END:VALARM',
        'END:VEVENT',
      );
    }
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}
