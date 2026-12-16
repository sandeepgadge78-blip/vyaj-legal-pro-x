import type {
  CaseTaskRecord,
  CourtDepositRecord,
  ExpenseRecord,
  FeePaymentRecord,
  HearingRecord,
  LegalCase,
  PdfImportDraft,
  RecoveryRecord,
  VaultDocumentMeta,
  WithdrawalRecord,
} from '../types/legal.js';
import { checkCourtWithdrawalGuard, parseIsoDate } from '../core/legal-case-engine.js';

export interface AdvocateRecord {
  id: string;
  caseId: string;
  name: string;
  phone?: string;
  agreedTotalFeePaise: number;
  createdAt: number;
}

export interface SummonsRecord {
  id: string;
  caseId: string;
  summonsNumber: string;
  issueDate: string;
  defendantName: string;
  summonsDocId?: string;
  serviceDeadline?: string;
  createdAt: number;
}

export interface BailiffVisitRecord {
  id: string;
  caseId: string;
  summonsId: string;
  bailiffName: string;
  officialRef?: string;
  visitDateTime: string;
  visitPlace: string;
  addressType: 'Home' | 'Office';
  servedTo?: string;
  serviceResult: 'Served' | 'Pending' | 'Refused' | 'Not Found';
  processFeePaise: number;
  travelExpensePaise: number;
  additionalLawfulExpensePaise: number;
  receiptDocId?: string;
  bailiffReportDocId?: string;
  serviceAffidavitDocId?: string;
  nextVisitDate?: string;
  createdAt: number;
}

export interface DecreeServiceRecord {
  id: string;
  caseId: string;
  decreeId?: string;
  bailiffName?: string;
  serviceDate: string;
  officeName: string;
  department?: string;
  receivingOfficer?: string;
  designation?: string;
  inwardNumber?: string;
  ackDocId?: string;
  serviceProofDocId?: string;
  expensePaise: number;
  nextFollowUpDate?: string;
  createdAt: number;
}

export interface ExecutionCaseRecord {
  id: string;
  caseId: string;
  darkhastNumber: string;
  filingDate: string;
  executionCourt: string;
  applicationDocId?: string;
  orderHistory: string;
  bailiffStatus?: string;
  warrantDetails?: string;
  attachmentOrderVerified: boolean;
  attachmentOrderDocId?: string;
  nextExecutionHearing?: string;
  recoveryStatus: string;
  closureOrderDocId?: string;
  createdAt: number;
}

export interface ShowCauseNoticeRecord {
  id: string;
  caseId: string;
  noticeNumber: string;
  noticeDate: string;
  purpose: string;
  servedPersonName: string;
  address: string;
  replyDeadline?: string;
  replyDocId?: string;
  hearingDate?: string;
  serviceStatus: string;
  expensePaise: number;
  finalOrder?: string;
  createdAt: number;
}

export interface GarnisheeNoticeRecord {
  id: string;
  caseId: string;
  garnisheeName: string;
  organization: string;
  officeAddress: string;
  departmentContact?: string;
  noticeDocId?: string;
  courtOrderNumber: string;
  authorizedRecoveryPaise: number;
  depositRef?: string;
  garnisheeReply?: string;
  courtStatus: string;
  linkedRecoveryId?: string;
  createdAt: number;
}

export interface AppealRecord {
  id: string;
  caseId: string;
  appealNumber: string;
  filingDate: string;
  appealCourt: string;
  hearingDates: string[];
  stayOrderUploaded: boolean;
  stayOrderDocId?: string;
  stayScope?: string;
  stayExpiryDate?: string;
  finalOrder?: string;
  updatedDecreeTerms?: string;
  createdAt: number;
}

export interface AuditLogEntry {
  id: string;
  caseId: string;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
  timestamp: number;
}

export interface LegalCaseBundle {
  legalCase: LegalCase;
  documents: VaultDocumentMeta[];
  advocates: AdvocateRecord[];
  feePayments: FeePaymentRecord[];
  hearings: HearingRecord[];
  summons: SummonsRecord[];
  bailiffVisits: BailiffVisitRecord[];
  decreeServices: DecreeServiceRecord[];
  executionCases: ExecutionCaseRecord[];
  showCauseNotices: ShowCauseNoticeRecord[];
  garnisheeNotices: GarnisheeNoticeRecord[];
  appeals: AppealRecord[];
  recoveries: RecoveryRecord[];
  courtDeposits: CourtDepositRecord[];
  withdrawals: WithdrawalRecord[];
  expenses: ExpenseRecord[];
  tasks: CaseTaskRecord[];
  auditLogs: AuditLogEntry[];
}

export interface LegalWorkspaceSnapshot {
  schemaVersion: 1;
  exportedAt: number;
  cases: Record<string, LegalCaseBundle>;
  drafts: Record<string, PdfImportDraft>;
}

/**
 * Offline-first repository enforcing:
 * - Append-only financial ledger with clientTxId idempotency (prevents duplicate saves)
 * - Audited reversals instead of destructive deletes
 * - Active listener cleanup registry
 * - Zero financial writes on cancelled imports
 */
export class LegalCaseRepository {
  private cases = new Map<string, LegalCaseBundle>();
  private drafts = new Map<string, PdfImportDraft>();
  private seenTxIds = new Set<string>();
  private listeners = new Map<string, Set<() => void>>();

  subscribe(scopeKey: string, listener: () => void): () => void {
    let set = this.listeners.get(scopeKey);
    if (!set) {
      set = new Set();
      this.listeners.set(scopeKey, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.listeners.delete(scopeKey);
    };
  }

  cleanupScopeListeners(scopeKey: string): void {
    this.listeners.delete(scopeKey);
  }

  getActiveListenerCount(): number {
    let total = 0;
    for (const s of this.listeners.values()) total += s.size;
    return total;
  }

  private notify(scopeKey: string): void {
    for (const cb of this.listeners.get(scopeKey) ?? []) cb();
    if (scopeKey !== 'all') {
      for (const cb of this.listeners.get('all') ?? []) cb();
    }
  }

  private localTodayIso(): string {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  private appendAudit(bundle: LegalCaseBundle, action: string, entityType: string, entityId: string, details: string): void {
    bundle.legalCase.updatedAt = Date.now();
    bundle.auditLogs.push({
      id: `aud-${Date.now()}-${bundle.auditLogs.length + 1}`,
      caseId: bundle.legalCase.id,
      action,
      entityType,
      entityId,
      details,
      timestamp: Date.now(),
    });
  }

  private assertNewTxId(clientTxId: string): void {
    if (!clientTxId.trim()) throw new Error('clientTxId is mandatory for financial idempotency.');
    if (this.seenTxIds.has(clientTxId)) {
      throw new Error(`Duplicate financial transaction blocked (clientTxId: ${clientTxId}).`);
    }
  }

  saveDraft(draft: PdfImportDraft): void {
    this.drafts.set(draft.draftId, draft);
    this.notify('drafts');
  }

  deleteDraft(draftId: string): void {
    this.drafts.delete(draftId);
    this.notify('drafts');
  }

  listDrafts(): PdfImportDraft[] {
    return Array.from(this.drafts.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  createCase(legalCase: LegalCase): LegalCaseBundle {
    if (this.cases.has(legalCase.id)) {
      throw new Error(`Case ${legalCase.id} already exists.`);
    }
    const bundle: LegalCaseBundle = {
      legalCase: { ...legalCase, stayActive: false }, // Never assume stay automatically
      documents: [],
      advocates: [],
      feePayments: [],
      hearings: [],
      summons: [],
      bailiffVisits: [],
      decreeServices: [],
      executionCases: [],
      showCauseNotices: [],
      garnisheeNotices: [],
      appeals: [],
      recoveries: [],
      courtDeposits: [],
      withdrawals: [],
      expenses: [],
      tasks: [],
      auditLogs: [],
    };
    this.appendAudit(bundle, 'CREATE_CASE', 'legalCase', legalCase.id, `Created case ${legalCase.caseNumber}`);
    this.cases.set(legalCase.id, bundle);
    this.notify(legalCase.id);
    return bundle;
  }

  getCaseBundle(caseId: string): LegalCaseBundle | null {
    return this.cases.get(caseId) ?? null;
  }

  listCases(): LegalCaseBundle[] {
    return Array.from(this.cases.values()).sort((a, b) => b.legalCase.updatedAt - a.legalCase.updatedAt);
  }

  updateCase(caseId: string, patch: Partial<LegalCase>): LegalCase {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    bundle.legalCase = {
      ...bundle.legalCase,
      ...patch,
      id: bundle.legalCase.id,
      updatedAt: Date.now(),
    };
    this.appendAudit(bundle, 'UPDATE_CASE', 'legalCase', caseId, `Updated fields: ${Object.keys(patch).join(', ')}`);
    this.notify(caseId);
    return bundle.legalCase;
  }

  addDocument(caseId: string, meta: VaultDocumentMeta): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    if (bundle.documents.some((d) => d.sha256 === meta.sha256)) {
      throw new Error(`Duplicate document blocked for case ${caseId}.`);
    }
    // Original Plaint/Orders are never deleted; new versions simply increment version number
    bundle.documents.push(meta);
    this.appendAudit(bundle, 'UPLOAD_DOC', 'document', meta.id, `${meta.category} v${meta.version} (${meta.fileName})`);
    this.notify(caseId);
  }

  addAdvocate(caseId: string, advocate: AdvocateRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    bundle.advocates.push(advocate);
    this.appendAudit(bundle, 'ADD_ADVOCATE', 'advocate', advocate.id, advocate.name);
    this.notify(caseId);
  }

  addFeePayment(caseId: string, payment: FeePaymentRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    this.assertNewTxId(payment.clientTxId);
    this.seenTxIds.add(payment.clientTxId);
    bundle.feePayments.push(payment);
    // Auto-track Advocate fee into Court Expenses (Section 19)
    bundle.expenses.push({
      id: `exp-fee-${payment.id}`,
      caseId,
      clientTxId: `exp-${payment.clientTxId}`,
      category: 'Advocate fee',
      sourceModule: 'advocate_fee',
      date: payment.date,
      amountPaise: payment.amountPaise,
      courtRecoverable: false,
      receiptDocId: payment.receiptDocId,
      notes: `${payment.feeType} fee${payment.isReversal ? ` (Reversal: ${payment.reversalReason ?? ''})` : ''}`,
      isReversal: payment.isReversal,
      reversesId: payment.reversesId ? `exp-fee-${payment.reversesId}` : undefined,
      createdAt: Date.now(),
    });
    this.appendAudit(bundle, payment.isReversal ? 'REVERSE_FEE' : 'ADD_FEE', 'feePayment', payment.id, `Paise: ${payment.amountPaise}`);
    this.notify(caseId);
  }

  reverseFeePayment(caseId: string, originalPaymentId: string, reason: string, clientTxId: string): FeePaymentRecord {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    const orig = bundle.feePayments.find((p) => p.id === originalPaymentId && !p.isReversal);
    if (!orig) throw new Error('Original fee payment not found.');
    if (bundle.feePayments.some((p) => p.reversesId === originalPaymentId)) {
      throw new Error('This fee payment has already been reversed.');
    }
    const rev: FeePaymentRecord = {
      id: `rev-${originalPaymentId}-${Date.now()}`,
      caseId,
      advocateId: orig.advocateId,
      clientTxId,
      feeType: orig.feeType,
      amountPaise: -Math.abs(orig.amountPaise),
      date: this.localTodayIso(),
      isReversal: true,
      reversesId: orig.id,
      reversalReason: reason,
      createdAt: Date.now(),
    };
    this.addFeePayment(caseId, rev);
    return rev;
  }

  addRecovery(caseId: string, recovery: RecoveryRecord, autoCreateCourtDeposit: boolean = false): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    this.assertNewTxId(recovery.clientTxId);
    this.seenTxIds.add(recovery.clientTxId);
    bundle.recoveries.push(recovery);

    if (autoCreateCourtDeposit && recovery.depositedInCourt && recovery.amountPaise > 0) {
      const depId = recovery.courtDepositId ?? `dep-${recovery.id}`;
      recovery.courtDepositId = depId;
      bundle.courtDeposits.push({
        id: depId,
        caseId,
        clientTxId: `dep-${recovery.clientTxId}`,
        recoveryId: recovery.id,
        depositDate: recovery.date,
        noticeServiceDate: recovery.paymentNoticeServiceDate,
        depositedPaise: recovery.amountPaise,
        referenceNumber: recovery.referenceNumber,
        supportingDocId: recovery.supportingDocId,
        createdAt: Date.now(),
      });
    }
    this.appendAudit(bundle, 'ADD_RECOVERY', 'recovery', recovery.id, `${recovery.source} paise=${recovery.amountPaise}`);
    this.notify(caseId);
  }

  reverseRecovery(caseId: string, originalRecoveryId: string, reason: string, clientTxId: string): RecoveryRecord {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    const orig = bundle.recoveries.find((r) => r.id === originalRecoveryId && !r.isReversal);
    if (!orig) throw new Error('Original recovery entry not found.');
    if (bundle.recoveries.some((r) => r.reversesId === originalRecoveryId)) {
      throw new Error('This recovery entry has already been reversed.');
    }
    const rev: RecoveryRecord = {
      id: `rev-${originalRecoveryId}-${Date.now()}`,
      caseId,
      clientTxId,
      date: this.localTodayIso(),
      month: orig.month,
      amountPaise: -Math.abs(orig.amountPaise),
      source: orig.source,
      referenceNumber: orig.referenceNumber,
      depositedInCourt: false,
      allocatedCostsPaise: -Math.abs(orig.allocatedCostsPaise),
      allocatedInterestPaise: -Math.abs(orig.allocatedInterestPaise),
      allocatedPrincipalPaise: -Math.abs(orig.allocatedPrincipalPaise),
      notes: `Audited Reversal: ${reason}`,
      isReversal: true,
      reversesId: orig.id,
      createdAt: Date.now(),
    };
    this.addRecovery(caseId, rev, false);
    return rev;
  }

  addWithdrawal(caseId: string, withdrawal: WithdrawalRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    this.assertNewTxId(withdrawal.clientTxId);
    const deposit = bundle.courtDeposits.find((d) => d.id === withdrawal.depositId);
    if (!deposit) throw new Error('Target Court Deposit not found.');
    if (deposit.recoveryId && bundle.recoveries.some((r) => r.isReversal && r.reversesId === deposit.recoveryId)) {
      throw new Error('Cannot withdraw from a Court Deposit whose linked recovery has been reversed.');
    }

    if (!withdrawal.isReversal) {
      const guard = checkCourtWithdrawalGuard(deposit, bundle.withdrawals, withdrawal.amountPaise);
      if (!guard.allowed) throw new Error(guard.reason);
    }

    this.seenTxIds.add(withdrawal.clientTxId);
    bundle.withdrawals.push(withdrawal);
    this.appendAudit(bundle, 'ADD_WITHDRAWAL', 'withdrawal', withdrawal.id, `Deposit=${deposit.id} paise=${withdrawal.amountPaise}`);
    this.notify(caseId);
  }

  addBailiffVisit(caseId: string, visit: BailiffVisitRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    bundle.bailiffVisits.push(visit);
    const totalVisitCost = visit.processFeePaise + visit.travelExpensePaise + visit.additionalLawfulExpensePaise;
    if (totalVisitCost > 0) {
      bundle.expenses.push({
        id: `exp-bailiff-${visit.id}`,
        caseId,
        clientTxId: `exp-bailiff-${visit.id}`,
        category: 'Bailiff visit expenditure',
        sourceModule: 'bailiff_visit',
        date: visit.visitDateTime.slice(0, 10),
        amountPaise: totalVisitCost,
        courtRecoverable: false,
        receiptDocId: visit.receiptDocId,
        notes: `Bailiff: ${visit.bailiffName} (${visit.serviceResult})`,
        isReversal: false,
        createdAt: Date.now(),
      });
    }
    this.appendAudit(bundle, 'ADD_BAILIFF_VISIT', 'bailiffVisit', visit.id, `${visit.serviceResult} cost=${totalVisitCost}`);
    this.notify(caseId);
  }

  addExpense(caseId: string, expense: ExpenseRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    this.assertNewTxId(expense.clientTxId);
    this.seenTxIds.add(expense.clientTxId);
    bundle.expenses.push(expense);
    this.appendAudit(bundle, 'ADD_EXPENSE', 'expense', expense.id, `${expense.category} paise=${expense.amountPaise}`);
    this.notify(caseId);
  }

  addTask(caseId: string, task: CaseTaskRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    if (!task.title.trim()) throw new Error('Task title is required.');
    if (!parseIsoDate(task.dueDate)) throw new Error('Task due date must be a valid YYYY-MM-DD date.');
    if (bundle.tasks.some((existing) => existing.id === task.id)) throw new Error(`Task ${task.id} already exists.`);
    bundle.tasks.push(task);
    this.appendAudit(bundle, 'ADD_TASK', 'task', task.id, `${task.title} due ${task.dueDate}`);
    this.notify(caseId);
  }

  updateTask(caseId: string, taskId: string, patch: Partial<CaseTaskRecord>): CaseTaskRecord {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    const task = bundle.tasks.find((candidate) => candidate.id === taskId);
    if (!task) throw new Error(`Task ${taskId} not found.`);
    if (patch.title !== undefined && !patch.title.trim()) throw new Error('Task title is required.');
    if (patch.dueDate !== undefined && !parseIsoDate(patch.dueDate)) {
      throw new Error('Task due date must be a valid YYYY-MM-DD date.');
    }
    Object.assign(task, patch, { id: task.id, caseId, updatedAt: Date.now() });
    this.appendAudit(bundle, 'UPDATE_TASK', 'task', task.id, `${task.status}: ${task.title}`);
    this.notify(caseId);
    return task;
  }

  upsertHearing(caseId: string, hearing: HearingRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    const idx = bundle.hearings.findIndex((h) => h.id === hearing.id);
    if (idx >= 0) bundle.hearings[idx] = hearing;
    else bundle.hearings.push(hearing);

    // Sync case's nextHearingDate from earliest scheduled hearing
    const upcoming = bundle.hearings
      .filter((h) => h.status === 'Scheduled')
      .map((h) => h.hearingDate)
      .sort();
    bundle.legalCase.nextHearingDate = upcoming[0] ?? hearing.nextHearingDate;
    bundle.legalCase.updatedAt = Date.now();
    this.appendAudit(bundle, 'UPSERT_HEARING', 'hearing', hearing.id, `${hearing.hearingDate} (${hearing.status})`);
    this.notify(caseId);
  }

  addAppeal(caseId: string, appeal: AppealRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    bundle.appeals.push(appeal);
    bundle.legalCase.hasAppeal = true;
    // Spec rule Section 21: Appeal filed does NOT automatically mean Stay is active!
    if (appeal.stayOrderUploaded && appeal.stayOrderDocId) {
      bundle.legalCase.stayActive = true;
      bundle.legalCase.stayOrderDocId = appeal.stayOrderDocId;
      bundle.legalCase.stayScope = appeal.stayScope;
      bundle.legalCase.stayExpiryDate = appeal.stayExpiryDate;
    }
    this.appendAudit(bundle, 'ADD_APPEAL', 'appeal', appeal.id, `Appeal ${appeal.appealNumber}, stay=${appeal.stayOrderUploaded}`);
    this.notify(caseId);
  }

  addSummons(caseId: string, summons: SummonsRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    bundle.summons.push(summons);
    this.appendAudit(bundle, 'ADD_SUMMONS', 'summons', summons.id, summons.summonsNumber);
    this.notify(caseId);
  }

  addDecreeService(caseId: string, ds: DecreeServiceRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    bundle.decreeServices.push(ds);
    if (ds.expensePaise > 0) {
      bundle.expenses.push({
        id: `exp-ds-${ds.id}`,
        caseId,
        clientTxId: `exp-ds-${ds.id}`,
        category: 'Decree charges',
        sourceModule: 'decree_service',
        date: ds.serviceDate,
        amountPaise: ds.expensePaise,
        courtRecoverable: false,
        receiptDocId: ds.serviceProofDocId,
        notes: `Decree service at ${ds.officeName}`,
        isReversal: false,
        createdAt: Date.now(),
      });
    }
    this.appendAudit(bundle, 'ADD_DECREE_SERVICE', 'decreeService', ds.id, ds.officeName);
    this.notify(caseId);
  }

  addExecutionCase(caseId: string, exec: ExecutionCaseRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    // Spec Section 14: Never start attachment without court order upload/verification
    if (exec.attachmentOrderVerified && !exec.attachmentOrderDocId) {
      throw new Error('Verified attachment order requires an uploaded Court Order document.');
    }
    bundle.executionCases.push(exec);
    bundle.legalCase.category = 'Execution';
    this.appendAudit(bundle, 'ADD_DARKHAST', 'executionCase', exec.id, exec.darkhastNumber);
    this.notify(caseId);
  }

  addShowCauseNotice(caseId: string, notice: ShowCauseNoticeRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    bundle.showCauseNotices.push(notice);
    this.appendAudit(bundle, 'ADD_SHOW_CAUSE', 'showCauseNotice', notice.id, notice.noticeNumber);
    this.notify(caseId);
  }

  addGarnisheeNotice(caseId: string, notice: GarnisheeNoticeRecord): void {
    const bundle = this.cases.get(caseId);
    if (!bundle) throw new Error(`Case ${caseId} not found.`);
    bundle.garnisheeNotices.push(notice);
    this.appendAudit(bundle, 'ADD_GARNISHEE', 'garnisheeNotice', notice.id, notice.garnisheeName);
    this.notify(caseId);
  }

  exportSnapshot(): LegalWorkspaceSnapshot {
    const casesObj: Record<string, LegalCaseBundle> = {};
    for (const [id, bundle] of this.cases.entries()) {
      casesObj[id] = bundle;
    }
    const draftsObj: Record<string, PdfImportDraft> = {};
    for (const [id, d] of this.drafts.entries()) {
      draftsObj[id] = d;
    }
    return {
      schemaVersion: 1,
      exportedAt: Date.now(),
      cases: casesObj,
      drafts: draftsObj,
    };
  }

  importSnapshot(snapshot: LegalWorkspaceSnapshot): void {
    this.cases.clear();
    this.drafts.clear();
    this.seenTxIds.clear();
    for (const [id, incoming] of Object.entries(snapshot.cases)) {
      const bundle: LegalCaseBundle = {
        ...incoming,
        tasks: incoming.tasks ?? [],
      };
      this.cases.set(id, bundle);
      for (const f of bundle.feePayments) this.seenTxIds.add(f.clientTxId);
      for (const r of bundle.recoveries) this.seenTxIds.add(r.clientTxId);
      for (const d of bundle.courtDeposits) this.seenTxIds.add(d.clientTxId);
      for (const w of bundle.withdrawals) this.seenTxIds.add(w.clientTxId);
      for (const e of bundle.expenses) this.seenTxIds.add(e.clientTxId);
    }
    for (const [id, draft] of Object.entries(snapshot.drafts)) {
      this.drafts.set(id, draft);
    }
    this.notify('all');
  }
}
