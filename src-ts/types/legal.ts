export type CaseCategory = 'Pending' | 'Decreed' | 'Execution' | 'Closed';

export type FieldConfidence = 'high' | 'check' | 'not_verified';

export type DepositStatus =
  | 'Not verified'
  | 'Pending in Court'
  | 'Partially Withdrawn'
  | 'Fully Withdrawn'
  | 'Invalid';

export type ServiceResult = 'Served' | 'Pending' | 'Refused' | 'Not Found';

export type RecoverySource =
  | 'Salary'
  | 'Property Sale'
  | 'Garnishee'
  | 'Direct Payment'
  | 'Installment'
  | 'Other';

export type ExpenseCategory =
  | 'Advocate fee'
  | 'Summons fee'
  | 'Bailiff visit expenditure'
  | 'Decree charges'
  | 'Certified copy fee'
  | 'Darkhast expenses'
  | 'Court fees'
  | 'Notice/postage'
  | 'Printing'
  | 'Travel'
  | 'Other lawful expenses';

export type DocumentCategory =
  | 'Vachan Chitthi'
  | 'Form No. 10'
  | 'Plaint'
  | 'Amended Plaint'
  | 'Identity Proof'
  | 'Job ID'
  | 'Salary Slip'
  | 'Employer Profile'
  | 'Bank Documents'
  | 'Affidavit'
  | 'Summons'
  | 'Bailiff Report'
  | 'Judgment'
  | 'Decree'
  | 'Decree Service'
  | 'Darkhast'
  | 'Show Cause Notice'
  | 'Garnishee Notice'
  | 'Stay Order'
  | 'Recovery Proof'
  | 'Advocate Receipt'
  | 'Service Affidavit'
  | 'Bailiff Receipt'
  | 'Attachment Order'
  | 'Show Cause Reply'
  | 'Garnishee Reply'
  | 'Court Deposit Challan'
  | 'Withdrawal Voucher'
  | 'Expense Receipt'
  | 'Court Order'
  | 'Settlement / Consent Terms'
  | 'Court Fee Challan'
  | 'Written Statement / Leave to Defend'
  | 'Other Documents';

export interface PartyRecord {
  id: string;
  role: 'plaintiff' | 'defendant';
  name: string;
  homeAddress?: string;
  officeAddress?: string;
  occupation?: string;
  phone?: string;
  employerName?: string;
  department?: string;
}

export interface RateSegment {
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  rateBps: number;   // 9% = 900, 18% = 1800
  stage: 'pre_suit' | 'pendente_lite' | 'post_decree' | 'order_modified';
  orderRef?: string;
}

export type CaseTaskStatus = 'Open' | 'Completed' | 'Cancelled';
export type CaseTaskPriority = 'Low' | 'Normal' | 'High' | 'Urgent';

export interface CaseTaskRecord {
  id: string;
  caseId: string;
  title: string;
  dueDate: string;
  status: CaseTaskStatus;
  priority: CaseTaskPriority;
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

export interface LegalCase {
  id: string;
  uid: string;
  caseNumber: string;
  cnr: string;
  caseType: string;
  category: CaseCategory;
  courtName: string;
  courtroom?: string;
  judgeName?: string;
  jurisdiction?: string;
  filingDate: string;
  registrationDate?: string;
  plaintiffs: PartyRecord[];
  defendants: PartyRecord[];
  primaryDefendantName: string;
  linkedBorrowerId?: string;
  loanDate?: string;
  constitutedAttorneyName?: string;
  moneyLendingLicenseNo?: string;
  defendantEmployeeId?: string;
  courtFeePaidPaise?: number;
  courtFeeGrn?: string;
  order37Stage?: Order37Stage;
  writtenStatementStatus?: WrittenStatementStatus;
  writtenStatementDate?: string;
  writtenStatementNotes?: string;
  decreePaymentPeriod?: string;
  settlement?: SettlementRecord;
  // Financial anchors in exact paise (integer)
  originalLoanDate?: string;
  originalPrincipalPaise: number;
  originalInterestBps: number;       // e.g. 1800 = 18%
  claimAmountPaise: number;
  claimCalculationDate?: string;
  judgmentDate?: string;
  decreeDate?: string;
  decreePrincipalPaise?: number;     // Court adjudged principal
  courtInterestBps?: number;         // e.g. 900 = 9%
  courtInterestStartDate?: string;
  courtInterestEndDate?: string;
  courtRateSegments?: RateSegment[];
  interestBasis?: 'principal_adjudged' | 'decreetal_amount';
  paymentPeriodDays?: number;
  courtAwardedCostsPaise?: number;
  // Appeal & Stay (never assumed automatically)
  hasAppeal: boolean;
  stayActive: boolean;
  stayOrderDocId?: string;
  stayScope?: string;
  stayExpiryDate?: string;
  nextHearingDate?: string;
  ecourtsStage?: string;
  ecourtsStatus?: string;
  ecourtsLastSyncedAt?: number;
  ecourtsLastSyncProvider?: EcourtsProviderId;
  ecourtsLastOrderDate?: string;
  ecourtsLastOrderSummary?: string;
  createdAt: number;
  updatedAt: number;
}

export interface VaultDocumentMeta {
  id: string;
  caseId: string;
  category: DocumentCategory;
  fileName: string;
  mimeType: string;
  byteSize: number;
  sha256: string;          // Plaintext SHA-256 for duplicate & integrity verification
  version: number;
  supersedesDocId?: string;
  documentDate?: string;
  documentNumber?: string;
  exhibitNumber?: string;
  pageCount?: number;
  storageBackend: 'opfs' | 'indexeddb';
  ivBase64: string;
  wrappedDekBase64: string;
  wrappedDekIvBase64: string;
  driveFileId?: string;
  driveSyncedAt?: number;
  uploadedAt: number;
}

export interface FeePaymentRecord {
  id: string;
  caseId: string;
  advocateId: string;
  clientTxId: string;
  feeType: 'Advance' | 'Hearing' | 'Drafting' | 'Darkhast' | 'Other';
  amountPaise: number; // Negative only if isReversal=true
  date: string;
  receiptDocId?: string;
  isReversal: boolean;
  reversesId?: string;
  reversalReason?: string;
  createdAt: number;
}

export interface RecoveryRecord {
  id: string;
  caseId: string;
  clientTxId: string;
  date: string;
  month: string; // YYYY-MM
  amountPaise: number;
  source: RecoverySource;
  payerDetails?: string;
  referenceNumber?: string;
  depositedInCourt: boolean;
  courtDepositId?: string;
  paymentNoticeServiceDate?: string; // CPC O21 R1(4) interest stop anchor
  supportingDocId?: string;
  allocatedCostsPaise: number;
  allocatedInterestPaise: number;
  allocatedPrincipalPaise: number;
  notes?: string;
  isReversal: boolean;
  reversesId?: string;
  createdAt: number;
}

export interface CourtDepositRecord {
  id: string;
  caseId: string;
  clientTxId: string;
  recoveryId?: string;
  depositDate: string;
  noticeServiceDate?: string;
  depositedPaise: number;
  referenceNumber?: string;
  supportingDocId?: string;
  createdAt: number;
}

export interface WithdrawalRecord {
  id: string;
  caseId: string;
  depositId: string;
  clientTxId: string;
  withdrawalDate: string;
  amountPaise: number;
  referenceNumber?: string;
  supportingDocId?: string;
  isReversal: boolean;
  reversesId?: string;
  createdAt: number;
}

export interface ExpenseRecord {
  id: string;
  caseId: string;
  clientTxId: string;
  category: ExpenseCategory;
  sourceModule: string;
  date: string;
  amountPaise: number;
  courtRecoverable: boolean;
  receiptDocId?: string;
  notes?: string;
  isReversal: boolean;
  reversesId?: string;
  createdAt: number;
}

export interface HearingRecord {
  id: string;
  caseId: string;
  hearingDate: string; // YYYY-MM-DD
  purpose?: string;
  status: 'Scheduled' | 'Completed' | 'Adjourned';
  nextHearingDate?: string;
  orderDocId?: string;
  notes?: string;
  requiredDocuments?: string[];
  remindersScheduled: boolean; // 10 AM / 4 PM / 6 PM day before
  updatedAt: number;
}

export interface CaseFinancialSummary {
  originalPrincipalPaise: number;
  claimAmountPaise: number;
  decreePrincipalPaise: number | null;
  originalInterestBps: number;
  courtInterestBps: number | null;
  pendingCourtInterestPaise: number | null; // null => UI renders "Not verified"
  totalRecoverablePaise: number | null;
  totalRecoveryPaise: number | null;
  courtDepositedPaise: number | null;
  withdrawnPaise: number | null;
  pendingInCourtPaise: number | null;
  courtDepositStatus: DepositStatus;
  advocateFeeAgreedPaise: number | null;
  advocateFeePaidPaise: number | null;
  advocateFeePendingPaise: number | null;
  actualExpensesPaise: number;
  courtAwardedCostsPaise: number | null;
  darkhastDaysRemaining: number | null;
  requiresOrder21Rule22ShowCause: boolean;
  hasVerifiedPaymentRecords: boolean;
}

export interface ExtractedField<T = string> {
  value: T;
  confidence: FieldConfidence;
  sourcePage: number;
  snippet: string;
}

export interface PdfImportDraft {
  draftId: string;
  docSha256: string;
  documentType: 'Plaint' | 'Judgment' | 'Decree' | 'Recovery' | 'SalarySlip' | 'Unknown';
  fields: Record<string, ExtractedField<string>>;
  recoveryRows?: Array<{
    date: string;
    month: string;
    amountPaise: number;
    reference: string;
    sourcePage: number;
    selected: boolean;
    warnings: string[];
  }>;
  warnings: string[];
  createdAt: number;
}

export type Order37Stage = 'Plaint Filed' | 'Summons Issued' | 'Appearance Entered (10d)' | 'Summons for Judgment' | 'Leave to Defend / WS' | 'Ex-Parte / Evidence' | 'Decreed' | 'Execution / Darkhast' | 'Settled / Closed';
export type WrittenStatementStatus = 'Not Filed' | 'Appearance Entered' | 'Leave to Defend Applied' | 'Conditional Leave' | 'Unconditional Leave' | 'Written Statement Filed' | 'Ex-Parte';
export type SettlementMode = 'Lok Adalat (Sec 21 LSA)' | 'Mediation (Sec 89 CPC)' | 'Court Consent Terms (O23 R3)' | 'Out-of-Court Compromise / OTS';
export type CourtFeeRefundStatus = 'Not Applicable' | 'Eligible - Not Applied' | 'Applied' | 'Certificate Issued' | 'Refund Credited';

export interface SettlementRecord {
  settlementDate: string;
  mode: SettlementMode;
  preEvidenceStage: boolean;
  baselineClaimPaise: number;
  settledAmountPaise: number;
  waiverAmountPaise: number;
  paymentPlan: 'Lump Sum' | 'Installments';
  installmentCount: number;
  installmentDueDates?: string;
  defaultRevivalClause: boolean;
  amountReceivedPaise: number;
  status: 'Active' | 'Completed' | 'Defaulted';
  courtFeeRefundEligiblePaise: number;
  courtFeeRefundStatus: CourtFeeRefundStatus;
  courtFeeRefundReceivedPaise: number;
  consentTermsDocId?: string;
  notes?: string;
  updatedAt: number;
}

export type EcourtsProviderId = 'ecourtsindia' | 'kleopatra' | 'custom';

export interface EcourtsSyncConfig {
  provider: EcourtsProviderId;
  proxyUrl: string;
  proxyAuthToken?: string;
  apiKey?: string;
  autoRefreshLive?: boolean;
}

export interface EcourtsHearingItem {
  hearingDate: string; // YYYY-MM-DD
  nextHearingDate?: string; // YYYY-MM-DD
  purpose?: string;
  judgeName?: string;
  businessSummary?: string;
  status: 'Scheduled' | 'Completed' | 'Adjourned';
}

export interface EcourtsOrderItem {
  orderDate: string; // YYYY-MM-DD
  orderType?: string;
  summary?: string;
  pdfUrl?: string;
}

export interface EcourtsNormalizedCase {
  cnr: string;
  provider: EcourtsProviderId;
  fetchedAt: number;
  caseNumber?: string;
  caseType?: string;
  courtName?: string;
  courtroom?: string;
  judgeName?: string;
  filingDate?: string;
  registrationDate?: string;
  nextHearingDate?: string;
  caseStage?: string;
  caseStatus?: string;
  hearings: EcourtsHearingItem[];
  orders: EcourtsOrderItem[];
  rawWarnings: string[];
}

export interface EcourtsFieldDiff {
  field: 'nextHearingDate' | 'courtName' | 'courtroom' | 'judgeName' | 'filingDate' | 'registrationDate' | 'ecourtsStage' | 'ecourtsStatus';
  label: string;
  currentValue: string;
  incomingValue: string;
  selected: boolean;
}

export interface EcourtsSyncPlan {
  incoming: EcourtsNormalizedCase;
  fieldChanges: EcourtsFieldDiff[];
  newHearings: EcourtsHearingItem[];
  updatedHearings: Array<{ existingId: string; item: EcourtsHearingItem }>;
  orders: EcourtsOrderItem[];
}
