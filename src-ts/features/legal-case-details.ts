import {
  buildCaseFinancialSummary,
  calculateMaharashtraCourtFeeRefund,
  calculateSettlementMetrics,
  calculateCourtInterestSchedule,
  computeAdvisoryAttachableSalaryPaise,
  computeRecoveryAllocation,
  formatRupeesFromPaise,
  parseIsoDate,
} from '../core/legal-case-engine.js';
import type { LegalCaseBundle, LegalCaseRepository } from '../data/legal-case-repo.js';
import { openVaultDocumentAction, storeEncryptedVaultFile } from '../data/vault-service.js';
import type { CaseCategory, CourtFeeRefundStatus, DocumentCategory, ExpenseCategory, Order37Stage, RateSegment, RecoverySource, SettlementMode, WrittenStatementStatus } from '../types/legal.js';
import { clearNode, el, makeId, rupeesInputToPaise, showToast, todayIso } from '../ui/dom-utils.js';
import { openEcourtsCaseSyncModal } from './legal-ecourts-sync.js';
import { openSmartPdfImportModal } from './legal-pdf-import.js';

export type CaseTabKey =
  | 'details' | 'vachan' | 'form10' | 'plaint' | 'id_job' | 'salary'
  | 'advocate' | 'summons' | 'judgment' | 'decree' | 'darkhast' | 'show_cause'
  | 'garnishee' | 'interest' | 'recovery' | 'court_balance' | 'expenses'
  | 'hearings' | 'settlement' | 'print_pdf' | 'link_borrower' | 'settings';

const CASE_BUTTONS_21: Array<[CaseTabKey, string]> = [
  ['details', 'Case Details'],
  ['vachan', 'Vachan Chitthi'],
  ['form10', 'Form No. 10'],
  ['plaint', 'Plaint'],
  ['id_job', 'ID & Job Proof'],
  ['salary', 'Salary Slips'],
  ['advocate', 'Advocate Fee'],
  ['summons', 'Summons'],
  ['judgment', 'Judgment'],
  ['decree', 'Decree'],
  ['darkhast', 'Darkhast'],
  ['show_cause', 'Show Cause'],
  ['garnishee', 'Garnishee'],
  ['interest', 'Court Interest'],
  ['recovery', 'Recovery'],
  ['court_balance', 'Court Balance'],
  ['expenses', 'Expenses'],
  ['hearings', 'Hearings'],
  ['settlement', 'Settlement / OTS'],
  ['print_pdf', 'Print & PDF'],
  ['link_borrower', 'Link Borrower'],
  ['settings', 'Case Settings'],
];

export function renderCaseWorkspace(params: {
  container: HTMLElement;
  repo: LegalCaseRepository;
  caseId: string;
  onBack: () => void;
  onOpenReports: (caseId: string) => void;
}): () => void {
  const { container, repo, caseId, onBack, onOpenReports } = params;
  let activeTab: CaseTabKey = 'details';
  let asOfDate = todayIso();

  // Stable DOM slots: switching tabs or saving records NEVER clears the whole page or jumps to top
  clearNode(container);
  const summarySlot = el('div');
  const gridSlot = el('div', { id: 'case-21-grid', className: 'menu-21-grid', style: 'scroll-margin-top:72px;' });
  const panelSlot = el('div', { id: 'active-module-panel', className: 'card module-panel-anchor' });
  container.appendChild(summarySlot);
  container.appendChild(gridSlot);
  container.appendChild(panelSlot);

  const tileButtons = new Map<CaseTabKey, HTMLButtonElement>();
  for (const [key, label] of CASE_BUTTONS_21) {
    const btn = el('button', {
      className: `tile-btn${activeTab === key ? ' active' : ''}`,
      onClick: () => {
        if (key === 'print_pdf') {
          onOpenReports(caseId);
          return;
        }
        activeTab = key;
        syncActiveTile();
        renderActivePanelOnly();
        requestAnimationFrame(() => {
          panelSlot.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      },
    }, label);
    tileButtons.set(key, btn);
    gridSlot.appendChild(btn);
  }

  function syncActiveTile(): void {
    for (const [k, btn] of tileButtons.entries()) {
      btn.className = `tile-btn${activeTab === k ? ' active' : ''}`;
    }
  }

  function computeBundleSummary(bundle: LegalCaseBundle) {
    const agreedFee = bundle.advocates.length > 0
      ? bundle.advocates.reduce((s, a) => s + a.agreedTotalFeePaise, 0)
      : null;
    return buildCaseFinancialSummary({
      legalCase: bundle.legalCase,
      asOfDate,
      recoveries: bundle.recoveries,
      deposits: bundle.courtDeposits,
      withdrawals: bundle.withdrawals,
      expenses: bundle.expenses,
      advocateAgreedFeePaise: agreedFee,
      feePayments: bundle.feePayments,
    });
  }

  function renderSummaryOnly(): void {
    clearNode(summarySlot);
    const bundle = repo.getCaseBundle(caseId);
    if (!bundle) {
      summarySlot.appendChild(el('div', { className: 'alert alert-danger' }, 'Case not found.'));
      summarySlot.appendChild(el('button', { className: 'btn', onClick: onBack }, 'Back to Cases'));
      gridSlot.style.display = 'none';
      panelSlot.style.display = 'none';
      return;
    }
    gridSlot.style.display = '';
    panelSlot.style.display = '';

    const c = bundle.legalCase;
    const summary = computeBundleSummary(bundle);
    const courtBalanceLabel =
      summary.pendingInCourtPaise === null
        ? 'Not verified'
        : `${formatRupeesFromPaise(summary.pendingInCourtPaise)} (${summary.courtDepositStatus})`;

    summarySlot.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-header' },
          el('div', {},
            el('div', { className: 'card-title' }, `${c.primaryDefendantName} — ${c.caseNumber}`),
            el('div', { className: 'card-sub' }, `CNR: ${c.cnr} | ${c.courtName}`),
          ),
          el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' },
            el('span', { className: 'badge badge-primary' }, c.category),
            c.stayActive ? el('span', { className: 'badge badge-danger' }, 'STAY ACTIVE') : null,
            c.settlement ? el('span', { className: 'badge badge-success' }, `SETTLED ${formatRupeesFromPaise(c.settlement.settledAmountPaise)}`) : null,
            c.cnr && c.cnr !== 'Not verified' ? el('button', {
              className: 'btn btn-sm',
              onClick: () => {
                void navigator.clipboard?.writeText(c.cnr).catch(() => {});
                showToast(`CNR ${c.cnr} copied — opening eCourts`);
                window.open('https://services.ecourts.gov.in/ecourtindia_v6/', '_blank', 'noopener,noreferrer');
              },
            }, 'eCourts CNR') : null,
            c.cnr && c.cnr !== 'Not verified' ? el('button', {
              className: 'btn btn-primary btn-sm',
              onClick: () => openEcourtsCaseSyncModal({
                repo,
                caseId: c.id,
                onSynced: () => renderAll(),
              }),
            }, 'Sync eCourts') : null,
            el('button', {
              className: 'btn btn-sm',
              onClick: () => {
                const msg = [
                  '*VYAJ LEGAL PRO X — Case Brief*',
                  `Case: ${c.caseNumber} (${c.category}) | CNR: ${c.cnr}`,
                  `Court: ${c.courtName}${c.courtroom ? ` (CR ${c.courtroom})` : ''}`,
                  `Defendant: ${c.primaryDefendantName}`,
                  `Principal: ${formatRupeesFromPaise(summary.originalPrincipalPaise)} | Recoverable: ${formatRupeesFromPaise(summary.totalRecoverablePaise)} | Recovered: ${formatRupeesFromPaise(summary.totalRecoveryPaise)}`,
                  c.settlement ? `Settlement: ${formatRupeesFromPaise(c.settlement.settledAmountPaise)} (${c.settlement.mode} · ${c.settlement.status})` : '',
                  c.nextHearingDate ? `Next Hearing: ${c.nextHearingDate}` : '',
                ].filter(Boolean).join('\n');
                window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
              },
            }, 'WhatsApp Brief'),
            el('button', { className: 'btn btn-sm', onClick: onBack }, 'All Cases'),
          ),
        ),
        el('div', { className: 'kv-grid' },
          kv('Mool Muddal', formatRupeesFromPaise(summary.originalPrincipalPaise)),
          kv('Claim Amount', formatRupeesFromPaise(summary.claimAmountPaise)),
          kv('Original / Court Rate', `${c.originalInterestBps / 100}% / ${c.courtInterestBps !== undefined ? `${c.courtInterestBps / 100}%` : 'Not verified'}`),
          kv('Baki Court Interest', formatRupeesFromPaise(summary.pendingCourtInterestPaise)),
          kv('Total Recoverable', formatRupeesFromPaise(summary.totalRecoverablePaise)),
          kv('Total Recovery', formatRupeesFromPaise(summary.totalRecoveryPaise)),
          kv('Pending in Court', courtBalanceLabel),
          kv('Advocate Fee Baki / Expenses', `${formatRupeesFromPaise(summary.advocateFeePendingPaise)} / ${formatRupeesFromPaise(summary.actualExpensesPaise)}`),
        ),
        c.ecourtsLastSyncedAt || c.ecourtsStage
          ? el('div', { className: 'alert alert-info', style: 'margin-top:8px;' },
              [
                `eCourts Verified Sync: ${c.ecourtsLastSyncedAt ? new Date(c.ecourtsLastSyncedAt).toLocaleString('en-IN') : 'Synced'}`,
                c.nextHearingDate ? `Next Date: ${c.nextHearingDate}` : '',
                c.ecourtsStage ? `Stage: ${c.ecourtsStage}` : '',
                c.ecourtsLastOrderDate ? `Latest Order: ${c.ecourtsLastOrderDate}${c.ecourtsLastOrderSummary ? ` (${c.ecourtsLastOrderSummary.slice(0, 60)})` : ''}` : '',
              ].filter(Boolean).join(' · '),
            )
          : null,
        summary.requiresOrder21Rule22ShowCause
          ? el('div', { className: 'alert alert-warn' }, `CPC Order 21 Rule 22 Notice Alert (> 2 years since decree). Darkhast days left: ${summary.darkhastDaysRemaining ?? 'N/A'}`)
          : null,
      ),
    );
  }

  function renderActivePanelOnly(): void {
    clearNode(panelSlot);
    const bundle = repo.getCaseBundle(caseId);
    if (!bundle) return;
    const summary = computeBundleSummary(bundle);
    renderModulePanel(panelSlot, activeTab, bundle, summary);
  }

  function renderAll(): void {
    renderSummaryOnly();
    renderActivePanelOnly();
  }

  function kv(label: string, value: string): HTMLElement {
    return el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, label), el('div', { className: 'kv-v' }, value));
  }

  function field(label: string, control: HTMLElement): HTMLElement {
    return el('div', { className: 'field' }, el('label', {}, label), control);
  }

  function panelHeader(title: string, subtitle?: string): HTMLElement {
    return el('div', { className: 'panel-bar' },
      el('div', {},
        el('div', { className: 'card-title' }, title),
        subtitle ? el('div', { className: 'card-sub' }, subtitle) : null,
      ),
      el('button', {
        className: 'btn btn-sm',
        style: 'white-space:nowrap;',
        onClick: () => gridSlot.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      }, '↑ All 21 Options'),
    );
  }

  /**
   * Helper to upload an optional inline PDF/Photo directly from a module form into Encrypted Vault.
   */
  async function uploadInlineFileToVault(
    file: File | undefined,
    category: DocumentCategory,
    bundle: LegalCaseBundle,
    docDate?: string,
    docNumber?: string,
  ): Promise<string | undefined> {
    if (!file) return undefined;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const docId = makeId('doc');
    const meta = await storeEncryptedVaultFile({
      caseId,
      docId,
      category,
      fileName: file.name,
      mimeType: file.type || 'application/pdf',
      plainBytes: bytes,
      existingDocs: bundle.documents,
      documentDate: docDate || todayIso(),
      documentNumber: docNumber,
    });
    repo.addDocument(caseId, meta);
    return docId;
  }

  /**
   * Reusable Encrypted Document Vault Panel (Upload + View + Download + Print + Replace Version).
   * Embedded across EVERY document-capable module in the app.
   */
  function renderDocSection(
    parent: HTMLElement,
    title: string,
    categories: DocumentCategory[],
    bundle: LegalCaseBundle,
    options: { showSmartReimport?: boolean; isSubSection?: boolean } = {},
  ): void {
    const wrap = options.isSubSection ? el('div', { className: 'doc-box' }) : el('div');
    parent.appendChild(wrap);

    if (options.isSubSection) {
      wrap.appendChild(el('div', { className: 'card-title', style: 'font-size:14px;' }, title));
    } else {
      wrap.appendChild(panelHeader(title, 'Encrypted AES-256-GCM Vault · Versioned (Original never deleted)'));
    }

    const catSelect = el('select', {}, ...categories.map((cat) => el('option', { value: cat }, cat)));
    const docNum = el('input', { className: 'input', placeholder: 'Doc / Ref / Order No' });
    const docDate = el('input', { className: 'input', type: 'date', value: todayIso() });
    const exhibitNo = el('input', { className: 'input', placeholder: 'Exhibit No (optional)' });
    const fileInput = el('input', { type: 'file', accept: '.pdf,image/*', className: 'input' });

    wrap.appendChild(
      el('div', { className: 'form-grid' },
        categories.length > 1 ? field('Document Type', catSelect) : null,
        field('Document / Ref No', docNum),
        field('Document Date', docDate),
        field('Exhibit Number', exhibitNo),
        field('Upload PDF / Photo', fileInput),
      ),
    );

    const doUpload = async (supersedesDocId?: string): Promise<void> => {
      const file = fileInput.files?.[0];
      if (!file) { showToast('Select a PDF or image file first'); return; }
      const cat = (categories.length > 1 ? catSelect.value : categories[0]!) as DocumentCategory;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const meta = await storeEncryptedVaultFile({
          caseId,
          docId: makeId('doc'),
          category: cat,
          fileName: file.name,
          mimeType: file.type || 'application/pdf',
          plainBytes: bytes,
          existingDocs: bundle.documents,
          documentDate: docDate.value,
          documentNumber: docNum.value.trim() || undefined,
          exhibitNumber: exhibitNo.value.trim() || undefined,
          supersedesDocId,
        });
        repo.addDocument(caseId, meta);
        showToast(`${cat} v${meta.version} encrypted & saved in Vault`);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      }
    };

    wrap.appendChild(
      el('div', { className: 'row-actions' },
        el('button', { className: 'btn btn-primary btn-sm', onClick: () => { void doUpload(); } }, 'Upload & Encrypt PDF / Photo'),
        options.showSmartReimport !== false
          ? el('button', {
              className: 'btn btn-sm',
              onClick: () => openSmartPdfImportModal({
                repo,
                targetCase: bundle.legalCase,
                onClose: () => {},
                onCaseCreated: () => renderAll(),
              }),
            }, 'Smart PDF Re-Import')
          : null,
      ),
    );

    const docs = bundle.documents.filter((d) => categories.includes(d.category));
    if (docs.length === 0) {
      wrap.appendChild(el('div', { className: 'alert alert-info' }, 'No documents uploaded in this section yet.'));
    } else {
      wrap.appendChild(
        el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Type'), el('th', {}, 'Ver'), el('th', {}, 'File'), el('th', {}, 'Date'), el('th', {}, 'Exhibit'), el('th', {}, 'Actions'))),
            el('tbody', {}, ...docs.map((d) =>
              el('tr', {},
                el('td', {}, d.category),
                el('td', {}, `v${d.version}`),
                el('td', {}, d.fileName),
                el('td', {}, d.documentDate ?? '-'),
                el('td', {}, d.exhibitNumber ?? '-'),
                el('td', {},
                  el('div', { className: 'doc-actions' },
                    el('button', {
                      className: 'btn btn-sm',
                      onClick: async () => {
                        try { await openVaultDocumentAction(d, 'view'); } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
                      },
                    }, 'View'),
                    el('button', {
                      className: 'btn btn-sm',
                      onClick: async () => {
                        try { await openVaultDocumentAction(d, 'download'); } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
                      },
                    }, 'Download'),
                    el('button', {
                      className: 'btn btn-sm',
                      onClick: async () => {
                        try { await openVaultDocumentAction(d, 'print'); } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
                      },
                    }, 'Print'),
                  ),
                ),
              ),
            )),
          ),
        ),
      );
    }
  }

  function renderModulePanel(
    panel: HTMLElement,
    tab: CaseTabKey,
    bundle: LegalCaseBundle,
    summary: ReturnType<typeof buildCaseFinancialSummary>,
  ): void {
    const c = bundle.legalCase;

    if (tab === 'details') {
      panel.appendChild(panelHeader('7. Case Details & Multi-Party Records', 'Edit core case identity, status, plaintiffs, defendants & addresses'));
      const caseNumIn = el('input', { className: 'input', value: c.caseNumber });
      const cnrIn = el('input', { className: 'input', value: c.cnr });
      const courtIn = el('input', { className: 'input', value: c.courtName });
      const statusSel = el('select', {}, ...(['Pending', 'Decreed', 'Execution', 'Closed'] as CaseCategory[]).map((s) =>
        el('option', { value: s, selected: c.category === s }, s),
      ));
      panel.appendChild(
        el('div', { className: 'form-grid' },
          field('Case Number', caseNumIn),
          field('CNR', cnrIn),
          field('Court Name', courtIn),
          field('Case Status', statusSel),
        ),
      );
      panel.appendChild(
        el('div', { className: 'row-actions' },
          el('button', {
            className: 'btn btn-primary btn-sm',
            onClick: () => {
              if (!caseNumIn.value.trim()) { showToast('Case Number cannot be empty'); return; }
              repo.updateCase(caseId, {
                caseNumber: caseNumIn.value.trim(),
                cnr: cnrIn.value.trim(),
                courtName: courtIn.value.trim(),
                category: statusSel.value as CaseCategory,
              });
              showToast('Case details updated');
            },
          }, 'Save Changes'),
        ),
      );

      const roleSel = el('select', {}, el('option', { value: 'defendant' }, 'Defendant'), el('option', { value: 'plaintiff' }, 'Plaintiff'));
      const pName = el('input', { className: 'input', placeholder: 'Full Name' });
      const pHome = el('input', { className: 'input', placeholder: 'Home Address' });
      const pOffice = el('input', { className: 'input', placeholder: 'Office Address' });
      panel.appendChild(el('div', { className: 'card-title', style: 'margin-top:14px;font-size:14px;' }, 'Add Plaintiff / Defendant'));
      panel.appendChild(el('div', { className: 'form-grid' }, field('Role', roleSel), field('Name', pName), field('Home Address', pHome), field('Office Address', pOffice)));
      panel.appendChild(el('button', {
        className: 'btn btn-sm',
        onClick: () => {
          if (!pName.value.trim()) { showToast('Enter party name'); return; }
          const rec = { id: makeId('pty'), role: roleSel.value as 'plaintiff' | 'defendant', name: pName.value.trim(), homeAddress: pHome.value.trim(), officeAddress: pOffice.value.trim() };
          if (rec.role === 'plaintiff') repo.updateCase(caseId, { plaintiffs: [...c.plaintiffs, rec] });
          else repo.updateCase(caseId, { defendants: [...c.defendants, rec] });
          showToast(`Added ${rec.role}: ${rec.name}`);
        },
      }, 'Add Party'));

      const stageSel = el('select', {}, ...(['Plaint Filed','Summons Issued','Appearance Entered (10d)','Summons for Judgment','Leave to Defend / WS','Ex-Parte / Evidence','Decreed','Execution / Darkhast','Settled / Closed'] as Order37Stage[]).map((st) => el('option', { value: st, selected: (c.order37Stage ?? 'Plaint Filed') === st }, st)));
      const wsSel = el('select', {}, ...(['Not Filed','Appearance Entered','Leave to Defend Applied','Conditional Leave','Unconditional Leave','Written Statement Filed','Ex-Parte'] as WrittenStatementStatus[]).map((ws) => el('option', { value: ws, selected: (c.writtenStatementStatus ?? 'Not Filed') === ws }, ws)));
      const poaIn = el('input', { className: 'input', value: c.constitutedAttorneyName ?? '', placeholder: 'Constituted Attorney (POA)' });
      const licIn = el('input', { className: 'input', value: c.moneyLendingLicenseNo ?? '', placeholder: 'License No (e.g. RBI-1897)' });
      const empIdIn = el('input', { className: 'input', value: c.defendantEmployeeId ?? '', placeholder: 'Defendant Employee ID' });
      const cfPaidIn = el('input', { className: 'input', type: 'number', value: c.courtFeePaidPaise ? String(c.courtFeePaidPaise / 100) : '', placeholder: 'Court Fee Paid (Rs)' });
      const cfGrnIn = el('input', { className: 'input', value: c.courtFeeGrn ?? '', placeholder: 'MTR-6 GRN No' });
      const wsNotesIn = el('input', { className: 'input', value: c.writtenStatementNotes ?? '', placeholder: 'WS / Leave to Defend Notes' });
      panel.appendChild(el('div', { className: 'card-title', style: 'margin-top:14px;font-size:14px;' }, 'Order 37 CPC Stage, Written Statement / Leave to Defend & Court Fee GRN'));
      panel.appendChild(el('div', { className: 'form-grid' },
        field('Order 37 Stage', stageSel), field('WS / Leave Status', wsSel), field('Constituted Attorney (POA)', poaIn),
        field('Money-Lending License', licIn), field('Defendant Emp ID', empIdIn), field('Court Fee Paid (Rs)', cfPaidIn),
        field('Court Fee GRN', cfGrnIn), field('WS / Leave Notes', wsNotesIn),
      ));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: () => {
          repo.updateCase(caseId, {
            order37Stage: stageSel.value as Order37Stage,
            writtenStatementStatus: wsSel.value as WrittenStatementStatus,
            writtenStatementNotes: wsNotesIn.value.trim() || undefined,
            constitutedAttorneyName: poaIn.value.trim() || undefined,
            moneyLendingLicenseNo: licIn.value.trim() || undefined,
            defendantEmployeeId: empIdIn.value.trim() || undefined,
            courtFeePaidPaise: cfPaidIn.value ? rupeesInputToPaise(cfPaidIn.value) : undefined,
            courtFeeGrn: cfGrnIn.value.trim() || undefined,
          });
          showToast('Order 37 stage, POA, License & Court Fee saved');
        },
      }, 'Save Legal Compliance Details'));
      renderDocSection(panel, 'Court Fee Challan & Written Statement / Leave to Defend PDFs', ['Court Fee Challan', 'Written Statement / Leave to Defend'], bundle, { isSubSection: true, showSmartReimport: false });
      const allParties = [...c.plaintiffs, ...c.defendants];
      panel.appendChild(el('div', { className: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Role'), el('th', {}, 'Name'), el('th', {}, 'Home Address'), el('th', {}, 'Office Address'))),
          el('tbody', {}, ...allParties.map((p) => el('tr', {}, el('td', {}, p.role.toUpperCase()), el('td', {}, p.name), el('td', {}, p.homeAddress ?? '-'), el('td', {}, p.officeAddress ?? '-')))),
        ),
      ));
      return;
    }

    if (tab === 'vachan') { renderDocSection(panel, '8. Vachan Chitthi (Promissory Note)', ['Vachan Chitthi'], bundle); return; }
    if (tab === 'form10') { renderDocSection(panel, '8. Form No. 10 (Independent Document)', ['Form No. 10'], bundle); return; }
    if (tab === 'plaint') { renderDocSection(panel, '9. Plaint & Amended Plaint Management (Versioned)', ['Plaint', 'Amended Plaint'], bundle); return; }
    if (tab === 'id_job') { renderDocSection(panel, '10. ID, Employment, Bank & Affidavit Documents', ['Identity Proof', 'Job ID', 'Employer Profile', 'Bank Documents', 'Affidavit', 'Other Documents'], bundle); return; }

    if (tab === 'salary') {
      renderDocSection(panel, '10. Month-wise Salary Slips & CPC Sec 60(1)(i) Advisory', ['Salary Slip'], bundle);
      const netSalIn = el('input', { className: 'input', type: 'number', placeholder: 'Net Monthly Salary (Rs, e.g. 40000)' });
      const outSpan = el('div', { className: 'alert alert-info' }, 'Enter Net Salary to calculate statutory CPC Sec 60(1)(i) attachable limit.');
      netSalIn.addEventListener('input', () => {
        const p = rupeesInputToPaise(netSalIn.value);
        const cap = computeAdvisoryAttachableSalaryPaise(p);
        outSpan.textContent = `CPC Sec 60(1)(i) Advisory Attachable Salary Cap: ${formatRupeesFromPaise(cap)} / month (First Rs 1,000 + 2/3 remainder exempt)`;
      });
      panel.appendChild(el('div', { className: 'form-grid', style: 'margin-top:12px;' }, field('CPC Sec 60 Salary Estimator (Rs)', netSalIn)));
      panel.appendChild(outSpan);
      return;
    }

    if (tab === 'advocate') {
      panel.appendChild(panelHeader('11. Advocate Fee Management (Audited Reversals Only)', 'Add advocates, record fee payments & upload fee receipts'));
      const advName = el('input', { className: 'input', placeholder: 'Advocate Name' });
      const advPhone = el('input', { className: 'input', placeholder: 'Phone (optional)' });
      const agreed = el('input', { className: 'input', type: 'number', placeholder: 'Agreed Total Fee (Rs)' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Advocate Name', advName), field('Contact', advPhone), field('Agreed Total Fee (Rs)', agreed)));
      panel.appendChild(el('button', {
        className: 'btn btn-sm',
        onClick: () => {
          if (!advName.value.trim()) { showToast('Enter Advocate Name'); return; }
          repo.addAdvocate(caseId, { id: makeId('adv'), caseId, name: advName.value.trim(), phone: advPhone.value.trim() || undefined, agreedTotalFeePaise: rupeesInputToPaise(agreed.value), createdAt: Date.now() });
          showToast('Advocate added');
        },
      }, 'Add Advocate'));

      if (bundle.advocates.length > 0) {
        panel.appendChild(el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Advocate'), el('th', {}, 'Phone'), el('th', {}, 'Agreed Fee'))),
            el('tbody', {}, ...bundle.advocates.map((a) => el('tr', {}, el('td', {}, a.name), el('td', {}, a.phone ?? '-'), el('td', {}, formatRupeesFromPaise(a.agreedTotalFeePaise))))),
          ),
        ));
      }

      const feeType = el('select', {}, ...(['Advance', 'Hearing', 'Drafting', 'Darkhast', 'Other'] as const).map((t) => el('option', { value: t }, t)));
      const feeAmt = el('input', { className: 'input', type: 'number', placeholder: 'Payment Amount (Rs)' });
      const feeDate = el('input', { className: 'input', type: 'date', value: todayIso() });
      const feeReceipt = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'form-grid', style: 'margin-top:10px;' }, field('Fee Type', feeType), field('Amount (Rs)', feeAmt), field('Date', feeDate), field('Receipt PDF / Photo (optional)', feeReceipt)));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: async () => {
          const p = rupeesInputToPaise(feeAmt.value);
          if (p <= 0) { showToast('Enter valid fee amount'); return; }
          try {
            const receiptDocId = await uploadInlineFileToVault(feeReceipt.files?.[0], 'Advocate Receipt', bundle, feeDate.value);
            repo.addFeePayment(caseId, {
              id: makeId('fee'), caseId, advocateId: bundle.advocates[0]?.id ?? 'default',
              clientTxId: makeId('tx-fee'), feeType: feeType.value as 'Advance',
              amountPaise: p, date: feeDate.value, receiptDocId, isReversal: false, createdAt: Date.now(),
            });
            showToast('Fee payment recorded & tracked in Expenses');
          } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
        },
      }, 'Add Fee Payment'));

      panel.appendChild(el('div', { className: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Type'), el('th', {}, 'Amount'), el('th', {}, 'Audit Action'))),
          el('tbody', {}, ...bundle.feePayments.map((fp) =>
            el('tr', {},
              el('td', {}, fp.date),
              el('td', {}, fp.feeType),
              el('td', {}, formatRupeesFromPaise(fp.amountPaise)),
              el('td', {}, fp.isReversal
                ? `REVERSAL (${fp.reversalReason ?? ''})`
                : el('button', {
                  className: 'btn btn-danger btn-sm',
                  onClick: () => {
                    try {
                      repo.reverseFeePayment(caseId, fp.id, 'Audited correction', makeId('tx-rev'));
                      showToast('Audited reversal entry posted');
                    } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
                  },
                }, 'Audited Reverse')),
            ),
          )),
        ),
      ));
      renderDocSection(panel, 'Advocate Fee Receipts (PDF / Photo)', ['Advocate Receipt'], bundle, { isSubSection: true, showSmartReimport: false });
      return;
    }

    if (tab === 'summons') {
      panel.appendChild(panelHeader('12. Court Summons & Bailiff Visits', 'Record summons, multiple bailiff visits, and upload Summons/Report/Affidavit/Receipt PDFs'));
      const sumNo = el('input', { className: 'input', placeholder: 'Summons Number' });
      const sumDate = el('input', { className: 'input', type: 'date', value: todayIso() });
      const sumDead = el('input', { className: 'input', type: 'date' });
      const sumFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Summons No', sumNo), field('Issue Date', sumDate), field('Service Deadline', sumDead), field('Summons PDF / Photo', sumFile)));
      panel.appendChild(el('button', {
        className: 'btn btn-sm',
        onClick: async () => {
          if (!sumNo.value.trim()) { showToast('Enter Summons Number'); return; }
          try {
            const summonsDocId = await uploadInlineFileToVault(sumFile.files?.[0], 'Summons', bundle, sumDate.value, sumNo.value.trim());
            repo.addSummons(caseId, {
              id: makeId('sum'), caseId, summonsNumber: sumNo.value.trim(), issueDate: sumDate.value,
              defendantName: c.primaryDefendantName, serviceDeadline: sumDead.value || undefined,
              summonsDocId, createdAt: Date.now(),
            });
            showToast('Summons saved');
          } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
        },
      }, 'Add Summons'));

      const bName = el('input', { className: 'input', placeholder: 'Bailiff Name' });
      const bPlace = el('input', { className: 'input', placeholder: 'Home or Office Address' });
      const bAddrType = el('select', {}, el('option', { value: 'Home' }, 'Home'), el('option', { value: 'Office' }, 'Office'));
      const bResult = el('select', {}, ...(['Served', 'Pending', 'Refused', 'Not Found'] as const).map((r) => el('option', { value: r }, r)));
      const bFee = el('input', { className: 'input', type: 'number', placeholder: 'Process Fee (Rs)', value: '0' });
      const bTravel = el('input', { className: 'input', type: 'number', placeholder: 'Travel Expense (Rs)', value: '0' });
      const bOther = el('input', { className: 'input', type: 'number', placeholder: 'Additional Lawful Exp (Rs)', value: '0' });
      const bFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'card-title', style: 'margin-top:14px;font-size:14px;' }, 'Add Bailiff Visit'));
      panel.appendChild(el('div', { className: 'form-grid' },
        field('Bailiff Name', bName), field('Visit Place', bPlace), field('Address Type', bAddrType),
        field('Service Result', bResult), field('Process Fee (Rs)', bFee), field('Travel (Rs)', bTravel),
        field('Additional Exp (Rs)', bOther), field('Bailiff Report / Receipt PDF', bFile),
      ));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: async () => {
          if (!bName.value.trim()) { showToast('Enter Bailiff Name'); return; }
          try {
            const reportDocId = await uploadInlineFileToVault(bFile.files?.[0], 'Bailiff Report', bundle, todayIso());
            repo.addBailiffVisit(caseId, {
              id: makeId('bv'), caseId, summonsId: bundle.summons[0]?.id ?? 'general',
              bailiffName: bName.value.trim(), visitDateTime: `${todayIso()} 11:00`,
              visitPlace: bPlace.value.trim() || 'Address on record', addressType: bAddrType.value as 'Home' | 'Office',
              serviceResult: bResult.value as 'Served',
              processFeePaise: rupeesInputToPaise(bFee.value),
              travelExpensePaise: rupeesInputToPaise(bTravel.value),
              additionalLawfulExpensePaise: rupeesInputToPaise(bOther.value),
              bailiffReportDocId: reportDocId, createdAt: Date.now(),
            });
            showToast('Bailiff visit saved & auto-added to Court Expenses');
          } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
        },
      }, 'Add Bailiff Visit'));

      const totalSummonsCost = bundle.bailiffVisits.reduce((s, v) => s + v.processFeePaise + v.travelExpensePaise + v.additionalLawfulExpensePaise, 0);
      panel.appendChild(el('div', { className: 'alert alert-info' }, `Summons: ${bundle.summons.length} | Bailiff Visits: ${bundle.bailiffVisits.length} | Total Summons Cost: ${formatRupeesFromPaise(totalSummonsCost)}`));

      if (bundle.summons.length > 0) {
        panel.appendChild(el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Summons No'), el('th', {}, 'Issue Date'), el('th', {}, 'Deadline'), el('th', {}, 'Defendant'))),
            el('tbody', {}, ...bundle.summons.map((s) => el('tr', {}, el('td', {}, s.summonsNumber), el('td', {}, s.issueDate), el('td', {}, s.serviceDeadline ?? '-'), el('td', {}, s.defendantName)))),
          ),
        ));
      }
      if (bundle.bailiffVisits.length > 0) {
        panel.appendChild(el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Bailiff'), el('th', {}, 'Place'), el('th', {}, 'Result'), el('th', {}, 'Total Cost'))),
            el('tbody', {}, ...bundle.bailiffVisits.map((v) => el('tr', {}, el('td', {}, v.visitDateTime), el('td', {}, v.bailiffName), el('td', {}, v.visitPlace), el('td', {}, v.serviceResult), el('td', {}, formatRupeesFromPaise(v.processFeePaise + v.travelExpensePaise + v.additionalLawfulExpensePaise))))),
          ),
        ));
      }
      renderDocSection(panel, 'Summons, Bailiff Reports, Service Affidavits & Receipts', ['Summons', 'Bailiff Report', 'Service Affidavit', 'Bailiff Receipt'], bundle, { isSubSection: true, showSmartReimport: false });
      return;
    }

    if (tab === 'judgment') {
      panel.appendChild(panelHeader('13. Judgment Record', 'Court-awarded principal, court-approved rate (separate from 18%), costs & Judgment PDF'));
      const jDate = el('input', { className: 'input', type: 'date', value: c.judgmentDate ?? '' });
      const jPrin = el('input', { className: 'input', type: 'number', value: String((c.decreePrincipalPaise ?? c.originalPrincipalPaise) / 100) });
      const jRate = el('input', { className: 'input', type: 'number', step: '0.25', value: String((c.courtInterestBps ?? 900) / 100) });
      const jIntStart = el('input', { className: 'input', type: 'date', value: c.courtInterestStartDate ?? c.judgmentDate ?? '' });
      const jCosts = el('input', { className: 'input', type: 'number', value: String((c.courtAwardedCostsPaise ?? 0) / 100) });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Judgment Date', jDate), field('Court-Awarded Principal (Rs)', jPrin), field('Court-Approved Rate (%)', jRate), field('Court Interest Start Date', jIntStart), field('Awarded Costs (Rs)', jCosts)));
      const rateSegmentsInput = el('textarea', {
        className: 'input',
        rows: '5',
        placeholder: 'YYYY-MM-DD | YYYY-MM-DD | rate % | stage | order reference (optional)',
      }, (c.courtRateSegments ?? []).map((segment) => [
        segment.startDate,
        segment.endDate,
        String(segment.rateBps / 100),
        segment.stage,
        segment.orderRef ?? '',
      ].join(' | ')).join('\n'));
      panel.appendChild(el('div', { className: 'field', style: 'margin-top:12px;' },
        el('label', {}, 'Court-ordered rate changes (end date is exclusive; one segment per line)'),
        rateSegmentsInput,
      ));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: () => {
          const parsedRate = Number(jRate.value || '0');
          if (!Number.isFinite(parsedRate) || parsedRate < 0 || parsedRate > 100) {
            showToast('Court-approved interest rate must be between 0% and 100%.');
            return;
          }
          repo.updateCase(caseId, {
            judgmentDate: jDate.value || undefined,
            decreePrincipalPaise: rupeesInputToPaise(jPrin.value),
            courtInterestBps: Math.round(parsedRate * 100),
            courtInterestStartDate: jIntStart.value || c.courtInterestStartDate || (jDate.value || undefined),
            courtAwardedCostsPaise: rupeesInputToPaise(jCosts.value),
            category: 'Decreed',
          });
          showToast('Judgment terms saved');
        },
      }, 'Save Judgment Terms'));
      panel.appendChild(el('button', {
        className: 'btn btn-sm',
        style: 'margin:8px 0;',
        onClick: () => {
          try {
            const segments = parseRateSegmentsInput(rateSegmentsInput.value);
            repo.updateCase(caseId, { courtRateSegments: segments });
            showToast(`${segments.length} court rate segment(s) saved.`);
          } catch (error) {
            showToast(error instanceof Error ? error.message : String(error));
          }
        },
      }, 'Save Rate Segments'));
      renderDocSection(panel, 'Judgment Order PDFs', ['Judgment'], bundle, { isSubSection: true });
      return;
    }

    function parseRateSegmentsInput(raw: string): RateSegment[] {
      const rows = raw.split(/\r?\n/).map((row) => row.trim()).filter(Boolean);
      const segments = rows.map((row, index): RateSegment => {
        const [startDate = '', endDate = '', rateText = '', stageText = '', ...orderRefParts] = row.split('|').map((part) => part.trim());
        const rate = Number(rateText);
        const stages: RateSegment['stage'][] = ['pre_suit', 'pendente_lite', 'post_decree', 'order_modified'];
        if (!parseIsoDate(startDate) || !parseIsoDate(endDate) || startDate >= endDate) {
          throw new Error(`Rate segment line ${index + 1} needs valid dates and an end date after its start date.`);
        }
        if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
          throw new Error(`Rate segment line ${index + 1} must use a rate between 0% and 100%.`);
        }
        if (!stages.includes(stageText as RateSegment['stage'])) {
          throw new Error(`Rate segment line ${index + 1} has an invalid stage.`);
        }
        return {
          startDate,
          endDate,
          rateBps: Math.round(rate * 100),
          stage: stageText as RateSegment['stage'],
          orderRef: orderRefParts.join(' | ') || undefined,
        };
      });
      const ordered = [...segments].sort((a, b) => a.startDate.localeCompare(b.startDate));
      if (ordered.some((segment, index) => index > 0 && segment.startDate < ordered[index - 1]!.endDate)) {
        throw new Error('Court rate segments cannot overlap.');
      }
      return segments;
    }

    if (tab === 'decree') {
      panel.appendChild(panelHeader('13. Decree & Independent Decree Service', 'Decree terms, office inward service proof & encrypted PDFs'));
      const dDate = el('input', { className: 'input', type: 'date', value: c.decreeDate ?? '' });
      const dPdf = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Decree Date', dDate), field('Decree PDF (optional)', dPdf)));
      panel.appendChild(el('button', {
        className: 'btn btn-sm',
        onClick: async () => {
          try {
            await uploadInlineFileToVault(dPdf.files?.[0], 'Decree', bundle, dDate.value || todayIso());
            repo.updateCase(caseId, { decreeDate: dDate.value || undefined });
            showToast('Decree date & PDF saved');
          } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
        },
      }, 'Save Decree'));

      const office = el('input', { className: 'input', placeholder: 'Department / Office Name' });
      const officer = el('input', { className: 'input', placeholder: 'Receiving Officer & Designation' });
      const inward = el('input', { className: 'input', placeholder: 'Inward Number' });
      const dsExp = el('input', { className: 'input', type: 'number', placeholder: 'Service Expenses (Rs)', value: '0' });
      const dsFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'card-title', style: 'margin-top:14px;font-size:14px;' }, 'Add Decree Service (Independent Record)'));
      panel.appendChild(el('div', { className: 'form-grid' }, field('Office Name', office), field('Receiving Officer', officer), field('Inward Number', inward), field('Expenses (Rs)', dsExp), field('Acknowledgement / Service Proof PDF', dsFile)));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: async () => {
          if (!office.value.trim()) { showToast('Enter Office Name'); return; }
          try {
            const proofDocId = await uploadInlineFileToVault(dsFile.files?.[0], 'Decree Service', bundle, todayIso(), inward.value.trim() || undefined);
            repo.addDecreeService(caseId, {
              id: makeId('ds'), caseId, serviceDate: todayIso(), officeName: office.value.trim(),
              receivingOfficer: officer.value.trim(), inwardNumber: inward.value.trim(),
              serviceProofDocId: proofDocId, expensePaise: rupeesInputToPaise(dsExp.value), createdAt: Date.now(),
            });
            showToast('Decree Service recorded');
          } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
        },
      }, 'Add Decree Service'));

      if (bundle.decreeServices.length > 0) {
        panel.appendChild(el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Office'), el('th', {}, 'Officer'), el('th', {}, 'Inward No'), el('th', {}, 'Expense'))),
            el('tbody', {}, ...bundle.decreeServices.map((ds) => el('tr', {}, el('td', {}, ds.serviceDate), el('td', {}, ds.officeName), el('td', {}, ds.receivingOfficer ?? '-'), el('td', {}, ds.inwardNumber ?? '-'), el('td', {}, formatRupeesFromPaise(ds.expensePaise))))),
          ),
        ));
      }
      renderDocSection(panel, 'Decree & Decree Service Proof PDFs', ['Decree', 'Decree Service'], bundle, { isSubSection: true });
      return;
    }

    if (tab === 'darkhast') {
      panel.appendChild(panelHeader('14. Darkhast / Execution Management', 'Execution application & lawfully authorized Court attachment orders'));
      panel.appendChild(el('div', { className: 'alert alert-warn' }, 'Safety Rule: Attachment is marked verified ONLY when an authorized Court Attachment Order PDF is uploaded.'));
      const dkNo = el('input', { className: 'input', placeholder: 'Darkhast Number' });
      const dkCourt = el('input', { className: 'input', value: c.courtName });
      const dkStatus = el('input', { className: 'input', placeholder: 'Recovery / Bailiff Status', value: 'Pending Execution' });
      const dkAppFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      const dkAttachFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'form-grid' },
        field('Darkhast Number', dkNo), field('Execution Court', dkCourt), field('Status', dkStatus),
        field('Execution Application PDF', dkAppFile), field('Court Attachment Order PDF (optional)', dkAttachFile),
      ));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: async () => {
          if (!dkNo.value.trim()) { showToast('Enter Darkhast number'); return; }
          try {
            const appDocId = await uploadInlineFileToVault(dkAppFile.files?.[0], 'Darkhast', bundle, todayIso(), dkNo.value.trim());
            const attachDocId = await uploadInlineFileToVault(dkAttachFile.files?.[0], 'Attachment Order', bundle, todayIso(), dkNo.value.trim());
            repo.addExecutionCase(caseId, {
              id: makeId('dk'), caseId, darkhastNumber: dkNo.value.trim(), filingDate: todayIso(),
              executionCourt: dkCourt.value.trim(), applicationDocId: appDocId, orderHistory: 'Filed',
              attachmentOrderVerified: Boolean(attachDocId), attachmentOrderDocId: attachDocId,
              recoveryStatus: dkStatus.value.trim(), createdAt: Date.now(),
            });
            showToast(attachDocId ? 'Darkhast saved with Verified Court Attachment Order' : 'Darkhast saved');
          } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
        },
      }, 'Add Darkhast'));

      if (bundle.executionCases.length > 0) {
        panel.appendChild(el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Darkhast No'), el('th', {}, 'Filing Date'), el('th', {}, 'Court'), el('th', {}, 'Attachment'), el('th', {}, 'Status'))),
            el('tbody', {}, ...bundle.executionCases.map((ex) => el('tr', {}, el('td', {}, ex.darkhastNumber), el('td', {}, ex.filingDate), el('td', {}, ex.executionCourt), el('td', {}, ex.attachmentOrderVerified ? 'Verified Order' : 'Not verified'), el('td', {}, ex.recoveryStatus)))),
          ),
        ));
      }
      renderDocSection(panel, 'Darkhast & Court Attachment Order PDFs', ['Darkhast', 'Attachment Order'], bundle, { isSubSection: true, showSmartReimport: false });
      return;
    }

    if (tab === 'show_cause') {
      panel.appendChild(panelHeader('15. Show Cause Notice', 'Track Show Cause Notice, Reply deadline, Service status & Notice/Reply PDFs'));
      const nNo = el('input', { className: 'input', placeholder: 'Notice Number' });
      const nPurp = el('input', { className: 'input', placeholder: 'Purpose (e.g. O21 R22 Show Cause)' });
      const nPer = el('input', { className: 'input', value: c.primaryDefendantName });
      const nAddr = el('input', { className: 'input', placeholder: 'Address' });
      const nDead = el('input', { className: 'input', type: 'date' });
      const nFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'form-grid' },
        field('Notice No', nNo), field('Purpose', nPurp), field('Served To', nPer),
        field('Address', nAddr), field('Reply Deadline', nDead), field('Notice / Reply PDF', nFile),
      ));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: async () => {
          if (!nNo.value.trim()) { showToast('Enter Notice Number'); return; }
          try {
            const docId = await uploadInlineFileToVault(nFile.files?.[0], 'Show Cause Notice', bundle, todayIso(), nNo.value.trim());
            repo.addShowCauseNotice(caseId, {
              id: makeId('sc'), caseId, noticeNumber: nNo.value.trim(), noticeDate: todayIso(),
              purpose: nPurp.value.trim() || 'Show Cause', servedPersonName: nPer.value.trim(),
              address: nAddr.value.trim(), replyDeadline: nDead.value || undefined,
              replyDocId: docId, serviceStatus: 'Issued', expensePaise: 0, createdAt: Date.now(),
            });
            showToast('Show Cause Notice saved');
          } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
        },
      }, 'Add Notice'));

      if (bundle.showCauseNotices.length > 0) {
        panel.appendChild(el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Notice No'), el('th', {}, 'Date'), el('th', {}, 'Purpose'), el('th', {}, 'Served To'), el('th', {}, 'Deadline'))),
            el('tbody', {}, ...bundle.showCauseNotices.map((n) => el('tr', {}, el('td', {}, n.noticeNumber), el('td', {}, n.noticeDate), el('td', {}, n.purpose), el('td', {}, n.servedPersonName), el('td', {}, n.replyDeadline ?? '-')))),
          ),
        ));
      }
      renderDocSection(panel, 'Show Cause Notice, Reply & Receipt PDFs', ['Show Cause Notice', 'Show Cause Reply', 'Expense Receipt'], bundle, { isSubSection: true, showSmartReimport: false });
      return;
    }

    if (tab === 'garnishee') {
      panel.appendChild(panelHeader('16. Garnishee Notice', 'Employer/third-party attachment order, recovery authorization & Garnishee PDFs'));
      const gName = el('input', { className: 'input', placeholder: 'Garnishee / Employer Name' });
      const gAddr = el('input', { className: 'input', placeholder: 'Office Address & Department' });
      const gOrd = el('input', { className: 'input', placeholder: 'Court Order Number' });
      const gAmt = el('input', { className: 'input', type: 'number', placeholder: 'Authorized Recovery (Rs)' });
      const gFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'form-grid' },
        field('Garnishee / Employer', gName), field('Office Address', gAddr), field('Court Order No', gOrd),
        field('Court-Authorized Amount (Rs)', gAmt), field('Garnishee Notice PDF', gFile),
      ));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: async () => {
          if (!gName.value.trim()) { showToast('Enter Garnishee / Employer Name'); return; }
          try {
            const noticeDocId = await uploadInlineFileToVault(gFile.files?.[0], 'Garnishee Notice', bundle, todayIso(), gOrd.value.trim() || undefined);
            repo.addGarnisheeNotice(caseId, {
              id: makeId('gn'), caseId, garnisheeName: gName.value.trim(), organization: gName.value.trim(),
              officeAddress: gAddr.value.trim(), noticeDocId, courtOrderNumber: gOrd.value.trim(),
              authorizedRecoveryPaise: rupeesInputToPaise(gAmt.value), courtStatus: 'Served', createdAt: Date.now(),
            });
            showToast('Garnishee Notice saved');
          } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
        },
      }, 'Add Garnishee Notice'));

      if (bundle.garnisheeNotices.length > 0) {
        panel.appendChild(el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Garnishee'), el('th', {}, 'Order No'), el('th', {}, 'Authorized Amt'), el('th', {}, 'Status'))),
            el('tbody', {}, ...bundle.garnisheeNotices.map((g) => el('tr', {}, el('td', {}, g.garnisheeName), el('td', {}, g.courtOrderNumber || '-'), el('td', {}, formatRupeesFromPaise(g.authorizedRecoveryPaise)), el('td', {}, g.courtStatus)))),
          ),
        ));
      }
      renderDocSection(panel, 'Garnishee Notice & Reply PDFs', ['Garnishee Notice', 'Garnishee Reply'], bundle, { isSubSection: true, showSmartReimport: false });
      return;
    }

    if (tab === 'interest') {
      panel.appendChild(panelHeader('17. Advanced Court Interest Engine (Rust i128)', 'Original 18% and Court-approved 9% strictly separated · O21 R1(4) deposit notice stop'));
      const asOfIn = el('input', {
        className: 'input', type: 'date', value: asOfDate,
        onChange: (ev: Event) => { asOfDate = (ev.target as HTMLInputElement).value || todayIso(); renderAll(); },
      });
      panel.appendChild(el('div', { className: 'form-grid' }, field('As-of Calculation Date', asOfIn)));

      const sched = calculateCourtInterestSchedule({ legalCase: c, asOfDate, recoveries: bundle.recoveries });
      if (sched.warnings.length > 0) {
        panel.appendChild(el('div', { className: 'alert alert-warn' }, sched.warnings.join(' | ')));
      }
      panel.appendChild(
        el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Stage'), el('th', {}, 'From'), el('th', {}, 'To'), el('th', {}, 'Days'), el('th', {}, 'Principal'), el('th', {}, 'Rate'), el('th', {}, 'Interest'))),
            el('tbody', {}, ...sched.lines.map((l) =>
              el('tr', {},
                el('td', {}, l.stage), el('td', {}, l.startDate), el('td', {}, l.endDate), el('td', {}, String(l.days)),
                el('td', {}, formatRupeesFromPaise(l.principalPaise)), el('td', {}, `${l.rateBps / 100}%`), el('td', {}, formatRupeesFromPaise(l.interestPaise)),
              ),
            )),
          ),
        ),
      );
      panel.appendChild(el('div', { className: 'row-actions' },
        el('span', { className: 'badge badge-success' }, `Total Court Interest: ${formatRupeesFromPaise(sched.totalCourtInterestPaise)}`),
        el('button', { className: 'btn btn-sm', onClick: () => onOpenReports(caseId) }, 'Interest Report PDF'),
      ));
      return;
    }

    if (tab === 'recovery') {
      panel.appendChild(panelHeader('18. Super Advanced Recovery Engine', 'Manual entry, Smart PDF Import, audited reversals & supporting proof PDFs'));
      const rDate = el('input', { className: 'input', type: 'date', value: todayIso() });
      const rAmt = el('input', { className: 'input', type: 'number', placeholder: 'Amount (Rs)' });
      const rSrc = el('select', {}, ...(['Salary', 'Property Sale', 'Garnishee', 'Direct Payment', 'Installment', 'Other'] as RecoverySource[]).map((s) => el('option', { value: s }, s)));
      const rRef = el('input', { className: 'input', placeholder: 'Challan / Receipt / UTR Ref' });
      const rNotice = el('input', { className: 'input', type: 'date' });
      const rInCourt = el('select', {}, el('option', { value: 'yes' }, 'Deposited in Court'), el('option', { value: 'no' }, 'Direct to Decree Holder'));
      const rFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'form-grid' },
        field('Recovery Date', rDate), field('Amount (Rs)', rAmt), field('Source', rSrc),
        field('Reference No', rRef), field('Payment Notice Date (O21 R1(4))', rNotice),
        field('Deposit Mode', rInCourt), field('Supporting PDF / Challan', rFile),
      ));
      panel.appendChild(el('div', { className: 'row-actions' },
        el('button', {
          className: 'btn btn-primary btn-sm',
          onClick: async () => {
            const paise = rupeesInputToPaise(rAmt.value);
            if (paise <= 0) { showToast('Enter valid recovery amount'); return; }
            try {
              const supportingDocId = await uploadInlineFileToVault(rFile.files?.[0], 'Recovery Proof', bundle, rDate.value, rRef.value.trim() || undefined);
              const costsPaidSoFar = bundle.recoveries.reduce((s, r) => s + r.allocatedCostsPaise, 0);
              const pendingCosts = Math.max(0, (c.courtAwardedCostsPaise ?? 0) - costsPaidSoFar);
              const schedAsOfRec = calculateCourtInterestSchedule({ legalCase: c, asOfDate: rDate.value || todayIso(), recoveries: bundle.recoveries });
              const interestPaidSoFar = bundle.recoveries.reduce((s, r) => s + r.allocatedInterestPaise, 0);
              const pendingInterest = Math.max(0, schedAsOfRec.totalCourtInterestPaise - interestPaidSoFar);
              const alloc = computeRecoveryAllocation(paise, pendingCosts, pendingInterest, schedAsOfRec.remainingPrincipalPaise);
              const inCourt = rInCourt.value === 'yes';
              repo.addRecovery(caseId, {
                id: makeId('rec'), caseId, clientTxId: makeId('tx-rec'),
                date: rDate.value, month: rDate.value.slice(0, 7), amountPaise: paise,
                source: rSrc.value as RecoverySource, referenceNumber: rRef.value.trim() || undefined,
                depositedInCourt: inCourt, paymentNoticeServiceDate: rNotice.value || undefined,
                supportingDocId,
                allocatedCostsPaise: alloc.allocatedCostsPaise,
                allocatedInterestPaise: alloc.allocatedInterestPaise,
                allocatedPrincipalPaise: alloc.allocatedPrincipalPaise,
                isReversal: false, createdAt: Date.now(),
              }, inCourt);
              showToast('Recovery saved (Auto-allocated Costs -> Interest -> Principal)');
            } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
          },
        }, 'Add Recovery'),
        el('button', {
          className: 'btn btn-sm',
          onClick: () => openSmartPdfImportModal({ repo, targetCase: c, onClose: () => {}, onCaseCreated: () => renderAll() }),
        }, 'Smart PDF Import'),
      ));
      panel.appendChild(el('div', { className: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Source'), el('th', {}, 'Amount'), el('th', {}, 'Ref'), el('th', {}, 'Audit'))),
          el('tbody', {}, ...bundle.recoveries.map((r) => el('tr', {},
            el('td', {}, r.date), el('td', {}, r.source), el('td', {}, formatRupeesFromPaise(r.amountPaise)),
            el('td', {}, r.referenceNumber ?? '-'),
            el('td', {}, r.isReversal
              ? 'REVERSAL'
              : el('button', {
                className: 'btn btn-danger btn-sm',
                onClick: () => {
                  try {
                    repo.reverseRecovery(caseId, r.id, 'Audited recovery correction', makeId('tx-rev-rec'));
                    showToast('Audited recovery reversal posted');
                  } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
                },
              }, 'Reverse')),
          ))),
        ),
      ));
      renderDocSection(panel, 'Recovery Proof & Challan PDFs', ['Recovery Proof', 'Court Deposit Challan'], bundle, { isSubSection: true, showSmartReimport: false });
      return;
    }

    if (tab === 'court_balance') {
      panel.appendChild(panelHeader('18. Court Deposit & Withdrawal Balance', 'Anti-double-count guard · Partial/Full withdrawal tracking & voucher PDFs'));
      const dep = summary.courtDepositedPaise ?? 0;
      const wd = summary.withdrawnPaise ?? 0;
      const pct = dep > 0 ? Math.min(100, Math.round((wd / dep) * 100)) : 0;
      panel.appendChild(
        el('div', { className: 'kv-grid' },
          kv('Deposited in Court', formatRupeesFromPaise(summary.courtDepositedPaise)),
          kv('Withdrawn', formatRupeesFromPaise(summary.withdrawnPaise)),
          kv('Pending in Court', formatRupeesFromPaise(summary.pendingInCourtPaise)),
          kv('Status', summary.courtDepositStatus),
        ),
      );
      panel.appendChild(el('div', { className: 'progress-bar' }, el('div', { className: 'progress-fill', style: `width:${pct}%` })));

      if (bundle.courtDeposits.length > 0) {
        const depSel = el('select', {}, ...bundle.courtDeposits.map((d) =>
          el('option', { value: d.id }, `${d.depositDate} — ${formatRupeesFromPaise(d.depositedPaise)} (${d.referenceNumber ?? d.id})`),
        ));
        const wdAmt = el('input', { className: 'input', type: 'number', placeholder: 'Withdrawal Amount (Rs)' });
        const wdRef = el('input', { className: 'input', placeholder: 'Court Voucher / Cheque Ref' });
        const wdFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
        panel.appendChild(el('div', { className: 'form-grid' }, field('Target Court Deposit', depSel), field('Withdraw Amount (Rs)', wdAmt), field('Voucher Ref', wdRef), field('Withdrawal Voucher PDF', wdFile)));
        panel.appendChild(el('button', {
          className: 'btn btn-success btn-sm',
          onClick: async () => {
            try {
              const supportingDocId = await uploadInlineFileToVault(wdFile.files?.[0], 'Withdrawal Voucher', bundle, todayIso(), wdRef.value.trim() || undefined);
              repo.addWithdrawal(caseId, {
                id: makeId('wd'), caseId, depositId: depSel.value, clientTxId: makeId('tx-wd'),
                withdrawalDate: todayIso(), amountPaise: rupeesInputToPaise(wdAmt.value),
                referenceNumber: wdRef.value.trim() || undefined, supportingDocId, isReversal: false, createdAt: Date.now(),
              });
              showToast('Withdrawal recorded (Total Recovery not double-counted)');
            } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
          },
        }, 'Record Partial / Full Withdrawal'));

        panel.appendChild(el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Deposit Date'), el('th', {}, 'Ref'), el('th', {}, 'Deposited'), el('th', {}, 'Withdrawn'), el('th', {}, 'Pending'))),
            el('tbody', {}, ...bundle.courtDeposits.map((d) => {
              const wSum = bundle.withdrawals.filter((w) => w.depositId === d.id).reduce((s, w) => s + w.amountPaise, 0);
              return el('tr', {}, el('td', {}, d.depositDate), el('td', {}, d.referenceNumber ?? d.id), el('td', {}, formatRupeesFromPaise(d.depositedPaise)), el('td', {}, formatRupeesFromPaise(wSum)), el('td', {}, formatRupeesFromPaise(Math.max(0, d.depositedPaise - wSum))));
            })),
          ),
        ));
      } else {
        panel.appendChild(el('div', { className: 'alert alert-info' }, 'No Court Deposits yet. Add a Recovery with "Deposited in Court" first.'));
      }
      renderDocSection(panel, 'Court Deposit Challans & Withdrawal Vouchers', ['Court Deposit Challan', 'Withdrawal Voucher'], bundle, { isSubSection: true, showSmartReimport: false });
      return;
    }

    if (tab === 'expenses') {
      panel.appendChild(panelHeader('19. Court Expenses', 'Actual expenses vs Court-awarded recoverable costs + Receipt PDF/Photo uploads'));
      const expCat = el('select', {}, ...([
        'Advocate fee', 'Summons fee', 'Bailiff visit expenditure', 'Decree charges',
        'Certified copy fee', 'Darkhast expenses', 'Court fees', 'Notice/postage',
        'Printing', 'Travel', 'Other lawful expenses',
      ] as ExpenseCategory[]).map((k) => el('option', { value: k }, k)));
      const expAmt = el('input', { className: 'input', type: 'number', placeholder: 'Expense Amount (Rs)' });
      const expNotes = el('input', { className: 'input', placeholder: 'Notes' });
      const expFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Category', expCat), field('Amount (Rs)', expAmt), field('Notes', expNotes), field('Receipt PDF / Photo', expFile)));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: async () => {
          const p = rupeesInputToPaise(expAmt.value);
          if (p <= 0) { showToast('Enter valid expense amount'); return; }
          try {
            const receiptDocId = await uploadInlineFileToVault(expFile.files?.[0], 'Expense Receipt', bundle, todayIso());
            repo.addExpense(caseId, {
              id: makeId('exp'), caseId, clientTxId: makeId('tx-exp'),
              category: expCat.value as ExpenseCategory, sourceModule: 'manual_expense',
              date: todayIso(), amountPaise: p, courtRecoverable: false, receiptDocId, notes: expNotes.value.trim(),
              isReversal: false, createdAt: Date.now(),
            });
            showToast('Expense added');
          } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
        },
      }, 'Add Expense'));
      panel.appendChild(el('div', { className: 'kv-grid' }, kv('Total Actual Expenses', formatRupeesFromPaise(summary.actualExpensesPaise)), kv('Court-Awarded Recoverable Costs', formatRupeesFromPaise(summary.courtAwardedCostsPaise))));
      panel.appendChild(el('div', { className: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Category'), el('th', {}, 'Source'), el('th', {}, 'Amount'))),
          el('tbody', {}, ...bundle.expenses.map((e) => el('tr', {}, el('td', {}, e.date), el('td', {}, e.category), el('td', {}, e.sourceModule), el('td', {}, formatRupeesFromPaise(e.amountPaise))))),
        ),
      ));
      renderDocSection(panel, 'Expense Receipts (PDF / Photo)', ['Expense Receipt'], bundle, { isSubSection: true, showSmartReimport: false });
      return;
    }

    if (tab === 'hearings') {
      panel.appendChild(panelHeader('20. Hearing Notification System', '10:00 AM / 4:00 PM / 6:00 PM day-before alerts · Court Order PDF uploads'));
      const hDate = el('input', { className: 'input', type: 'date', value: c.nextHearingDate ?? todayIso() });
      const hPurp = el('input', { className: 'input', placeholder: 'Purpose / Required Documents' });
      const hNotes = el('input', { className: 'input', placeholder: 'Hearing Notes' });
      const hFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Hearing Date', hDate), field('Purpose / Required Docs', hPurp), field('Notes', hNotes), field('Court Order PDF (optional)', hFile)));
      panel.appendChild(el('div', { className: 'row-actions' },
        el('button', {
          className: 'btn btn-primary btn-sm',
          onClick: async () => {
            try {
              const orderDocId = await uploadInlineFileToVault(hFile.files?.[0], 'Court Order', bundle, hDate.value);
              repo.upsertHearing(caseId, {
                id: makeId('hr'), caseId, hearingDate: hDate.value, purpose: hPurp.value.trim(),
                status: 'Scheduled', orderDocId, notes: hNotes.value.trim(), remindersScheduled: true, updatedAt: Date.now(),
              });
              showToast('Hearing scheduled with 10 AM / 4 PM / 6 PM day-before reminders');
            } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
          },
        }, 'Add Hearing'),
      ));
      panel.appendChild(el('div', { className: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Status'), el('th', {}, 'Purpose'), el('th', {}, 'Actions'))),
          el('tbody', {}, ...bundle.hearings.map((h) => el('tr', {},
            el('td', {}, h.hearingDate),
            el('td', {}, h.status),
            el('td', {}, h.purpose ?? '-'),
            el('td', {},
              el('div', { className: 'doc-actions' },
                el('button', { className: 'btn btn-sm', onClick: () => { repo.upsertHearing(caseId, { ...h, status: 'Completed', remindersScheduled: false, updatedAt: Date.now() }); showToast('Marked Completed'); } }, 'Completed'),
                el('button', { className: 'btn btn-sm', onClick: () => { repo.upsertHearing(caseId, { ...h, status: 'Adjourned', remindersScheduled: false, updatedAt: Date.now() }); showToast('Marked Adjourned & old reminder cancelled'); } }, 'Adjourned'),
                el('button', { className: 'btn btn-sm', onClick: () => { repo.upsertHearing(caseId, { ...h, status: 'Scheduled', remindersScheduled: true, updatedAt: Date.now() }); showToast('Reminder rescheduled (10/4/6)'); } }, 'Reschedule'),
              ),
            ),
          ))),
        ),
      ));
      renderDocSection(panel, 'Hearing Court Order PDFs', ['Court Order'], bundle, { isSubSection: true, showSmartReimport: false });
      return;
    }

    if (tab === 'settlement') {
      panel.appendChild(panelHeader('22. Settlement / Compromise (Order 23 Rule 3 & Lok Adalat)', 'Settled amount, waiver, installments, default-revival & Maharashtra Court Fee Refund (Sec 43 MCFA)'));
      const ex = c.settlement;
      const baseDef = ex?.baselineClaimPaise ?? (summary.totalRecoverablePaise ?? c.claimAmountPaise ?? c.originalPrincipalPaise);
      const sDate = el('input', { className: 'input', type: 'date', value: ex?.settlementDate ?? todayIso() });
      const sMode = el('select', {}, ...(['Lok Adalat (Sec 21 LSA)','Mediation (Sec 89 CPC)','Court Consent Terms (O23 R3)','Out-of-Court Compromise / OTS'] as SettlementMode[]).map((m) => el('option', { value: m, selected: (ex?.mode ?? 'Lok Adalat (Sec 21 LSA)') === m }, m)));
      const sPreEv = el('select', {}, el('option', { value: 'yes', selected: ex?.preEvidenceStage ?? true }, 'Yes — Before Evidence'), el('option', { value: 'no', selected: ex ? !ex.preEvidenceStage : false }, 'No — After Evidence / Post-Decree'));
      const sBase = el('input', { className: 'input', type: 'number', value: String(Math.round(baseDef / 100)) });
      const sAmt = el('input', { className: 'input', type: 'number', value: ex ? String(Math.round(ex.settledAmountPaise / 100)) : '', placeholder: 'Final Settled Amount (Rs)' });
      const sRec = el('input', { className: 'input', type: 'number', value: String(Math.round((ex?.amountReceivedPaise ?? 0) / 100)) });
      const sPlan = el('select', {}, el('option', { value: 'Lump Sum', selected: (ex?.paymentPlan ?? 'Lump Sum') === 'Lump Sum' }, 'Lump Sum'), el('option', { value: 'Installments', selected: ex?.paymentPlan === 'Installments' }, 'Installments'));
      const sInstCnt = el('input', { className: 'input', type: 'number', value: String(ex?.installmentCount ?? 1) });
      const sDueDates = el('input', { className: 'input', value: ex?.installmentDueDates ?? '', placeholder: 'e.g. 15 Jan, 15 Feb' });
      const sRevive = el('select', {}, el('option', { value: 'yes', selected: ex?.defaultRevivalClause ?? true }, 'Yes — Full Decree Revives on Default'), el('option', { value: 'no', selected: ex ? !ex.defaultRevivalClause : false }, 'No Revival Clause'));
      const sStatus = el('select', {}, ...(['Active','Completed','Defaulted'] as const).map((st) => el('option', { value: st, selected: (ex?.status ?? 'Active') === st }, st)));
      const cfPaid = el('input', { className: 'input', type: 'number', value: c.courtFeePaidPaise ? String(Math.round(c.courtFeePaidPaise / 100)) : '0' });
      const cfRefundSt = el('select', {}, ...(['Not Applicable','Eligible - Not Applied','Applied','Certificate Issued','Refund Credited'] as CourtFeeRefundStatus[]).map((st) => el('option', { value: st, selected: (ex?.courtFeeRefundStatus ?? 'Eligible - Not Applied') === st }, st)));
      const cfRefundRec = el('input', { className: 'input', type: 'number', value: String(Math.round((ex?.courtFeeRefundReceivedPaise ?? 0) / 100)) });
      const sNotes = el('input', { className: 'input', value: ex?.notes ?? '', placeholder: 'Consent Terms / Award / Cheque notes' });
      const sFile = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      const livePrev = el('div', { className: 'alert alert-info' });
      const refreshPrev = (): void => {
        const m = calculateSettlementMetrics({ baselineClaimPaise: rupeesInputToPaise(sBase.value), settledAmountPaise: rupeesInputToPaise(sAmt.value), amountReceivedPaise: rupeesInputToPaise(sRec.value) });
        const rf = calculateMaharashtraCourtFeeRefund({ courtFeePaidPaise: rupeesInputToPaise(cfPaid.value), mode: sMode.value as SettlementMode, preEvidenceStage: sPreEv.value === 'yes' });
        livePrev.textContent = `Waiver: ${formatRupeesFromPaise(m.waiverPaise)} (${m.waiverPct}%) | Balance: ${formatRupeesFromPaise(m.balancePaise)} | Court Fee Refund: ${formatRupeesFromPaise(rf.refundPaise)} (${rf.refundPct}% — ${rf.legalBasis})`;
      };
      [sBase, sAmt, sRec, cfPaid, sMode, sPreEv].forEach((x) => { x.addEventListener('input', refreshPrev); x.addEventListener('change', refreshPrev); });
      refreshPrev();
      panel.appendChild(livePrev);
      panel.appendChild(el('div', { className: 'form-grid' },
        field('Settlement Date', sDate), field('Settlement Mode', sMode), field('Stage (Sec 43 MCFA)', sPreEv),
        field('Baseline Claim (Rs)', sBase), field('Agreed Settled Amt (Rs)', sAmt), field('Received Amt (Rs)', sRec),
        field('Payment Plan', sPlan), field('Installments', sInstCnt), field('Installment Due Dates', sDueDates),
        field('Default Revival Clause', sRevive), field('Status', sStatus), field('Court Fee Paid (Rs)', cfPaid),
        field('Refund Status', cfRefundSt), field('Refund Received (Rs)', cfRefundRec), field('Notes', sNotes),
        field('Consent Terms / Award PDF', sFile),
      ));
      panel.appendChild(el('div', { className: 'row-actions' },
        el('button', {
          className: 'btn btn-primary btn-sm',
          onClick: async () => {
            const settledPaise = rupeesInputToPaise(sAmt.value);
            if (settledPaise <= 0) { showToast('Enter final Settled Amount (Rs)'); return; }
            try {
              const docId = await uploadInlineFileToVault(sFile.files?.[0], 'Settlement / Consent Terms', bundle, sDate.value);
              const basePaise = rupeesInputToPaise(sBase.value);
              const recPaise = rupeesInputToPaise(sRec.value);
              const cfPaise = rupeesInputToPaise(cfPaid.value);
              const m = calculateSettlementMetrics({ baselineClaimPaise: basePaise, settledAmountPaise: settledPaise, amountReceivedPaise: recPaise });
              const rf = calculateMaharashtraCourtFeeRefund({ courtFeePaidPaise: cfPaise, mode: sMode.value as SettlementMode, preEvidenceStage: sPreEv.value === 'yes' });
              const st = sStatus.value as 'Active' | 'Completed' | 'Defaulted';
              repo.updateCase(caseId, {
                courtFeePaidPaise: cfPaise || c.courtFeePaidPaise,
                category: st === 'Completed' ? 'Closed' : c.category,
                order37Stage: st === 'Completed' ? 'Settled / Closed' : c.order37Stage,
                settlement: {
                  settlementDate: sDate.value, mode: sMode.value as SettlementMode, preEvidenceStage: sPreEv.value === 'yes',
                  baselineClaimPaise: basePaise, settledAmountPaise: settledPaise, waiverAmountPaise: m.waiverPaise,
                  paymentPlan: sPlan.value as 'Lump Sum' | 'Installments', installmentCount: Math.max(1, Number(sInstCnt.value || '1')),
                  installmentDueDates: sDueDates.value.trim() || undefined, defaultRevivalClause: sRevive.value === 'yes',
                  amountReceivedPaise: recPaise, status: st, courtFeeRefundEligiblePaise: rf.refundPaise,
                  courtFeeRefundStatus: cfRefundSt.value as CourtFeeRefundStatus, courtFeeRefundReceivedPaise: rupeesInputToPaise(cfRefundRec.value),
                  consentTermsDocId: docId ?? ex?.consentTermsDocId, notes: sNotes.value.trim() || undefined, updatedAt: Date.now(),
                },
              });
              showToast(`Settlement saved (${formatRupeesFromPaise(settledPaise)} · Waiver ${m.waiverPct}%)`);
            } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
          },
        }, 'Save Settlement & Fee Refund'),
        el('button', {
          className: 'btn btn-success btn-sm',
          onClick: () => {
            const payPaise = rupeesInputToPaise(sRec.value);
            if (payPaise <= 0) { showToast('Enter Received Amt > 0 first'); return; }
            const costsPaidSoFar = bundle.recoveries.reduce((s, r) => s + r.allocatedCostsPaise, 0);
            const pendingCosts = Math.max(0, (c.courtAwardedCostsPaise ?? 0) - costsPaidSoFar);
            const schedAsOfSettle = calculateCourtInterestSchedule({ legalCase: c, asOfDate: sDate.value || todayIso(), recoveries: bundle.recoveries });
            const interestPaidSoFar = bundle.recoveries.reduce((s, r) => s + r.allocatedInterestPaise, 0);
            const pendingInterest = Math.max(0, schedAsOfSettle.totalCourtInterestPaise - interestPaidSoFar);
            const alloc = computeRecoveryAllocation(payPaise, pendingCosts, pendingInterest, schedAsOfSettle.remainingPrincipalPaise);
            const settleTxId = `tx-settle-${caseId}-${sDate.value}-${payPaise}`;
            try {
              repo.addRecovery(caseId, {
                id: makeId('rec'), caseId, clientTxId: settleTxId, date: sDate.value, month: sDate.value.slice(0, 7),
              amountPaise: payPaise, source: 'Direct Payment', referenceNumber: `Settlement (${sMode.value})`, depositedInCourt: false,
              allocatedCostsPaise: alloc.allocatedCostsPaise, allocatedInterestPaise: alloc.allocatedInterestPaise,
              allocatedPrincipalPaise: alloc.allocatedPrincipalPaise, notes: sNotes.value.trim() || 'Settlement receipt',
                isReversal: false, createdAt: Date.now(),
              }, false);
              showToast(`Posted ${formatRupeesFromPaise(payPaise)} to Recovery Ledger`);
            } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
          },
        }, 'Post Payment to Recovery'),
      ));
      renderDocSection(panel, 'Consent Terms, Purshis & Lok Adalat Award PDFs', ['Settlement / Consent Terms', 'Court Fee Challan'], bundle, { isSubSection: true, showSmartReimport: false });
      return;
    }

    if (tab === 'link_borrower') {
      panel.appendChild(panelHeader('Link Borrower Reference', 'Optional standalone reference to borrower ledger'));
      const bRef = el('input', { className: 'input', value: c.linkedBorrowerId ?? '', placeholder: 'External Borrower ID / Reference' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Borrower Reference ID', bRef)));
      panel.appendChild(el('button', { className: 'btn btn-primary btn-sm', onClick: () => { repo.updateCase(caseId, { linkedBorrowerId: bRef.value.trim() || undefined }); showToast('Borrower reference saved'); } }, 'Save Link'));
      return;
    }

    if (tab === 'settings') {
      panel.appendChild(panelHeader('21. Appeal & Stay + Immutable Audit Log', 'Stay activates ONLY when a verified Stay Order PDF is uploaded'));
      const apNo = el('input', { className: 'input', placeholder: 'Appeal Number' });
      const apCourt = el('input', { className: 'input', placeholder: 'Appeal Court (e.g. Bombay High Court)' });
      const apScope = el('input', { className: 'input', placeholder: 'Stay Scope (if stay granted)' });
      const apExp = el('input', { className: 'input', type: 'date' });
      const apStayPdf = el('input', { className: 'input', type: 'file', accept: '.pdf,image/*' });
      panel.appendChild(el('div', { className: 'form-grid' },
        field('Appeal Number', apNo), field('Appeal Court', apCourt),
        field('Stay Scope', apScope), field('Stay Expiry Date', apExp),
        field('Stay Order PDF (required to activate Stay)', apStayPdf),
      ));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: async () => {
          if (!apNo.value.trim()) { showToast('Enter Appeal Number'); return; }
          try {
            const stayDocId = await uploadInlineFileToVault(apStayPdf.files?.[0], 'Stay Order', bundle, todayIso(), apNo.value.trim());
            repo.addAppeal(caseId, {
              id: makeId('ap'), caseId, appealNumber: apNo.value.trim(), filingDate: todayIso(),
              appealCourt: apCourt.value.trim() || 'Appellate Court', hearingDates: [],
              stayOrderUploaded: Boolean(stayDocId), stayOrderDocId: stayDocId,
              stayScope: apScope.value.trim() || undefined, stayExpiryDate: apExp.value || undefined,
              createdAt: Date.now(),
            });
            showToast(stayDocId ? 'Appeal saved & STAY ACTIVATED via verified Stay Order PDF' : 'Appeal recorded (Stay INACTIVE until Stay Order PDF uploaded)');
          } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
        },
      }, 'Save Appeal / Stay Order'));

      if (bundle.appeals.length > 0) {
        panel.appendChild(el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Appeal No'), el('th', {}, 'Court'), el('th', {}, 'Stay Status'), el('th', {}, 'Expiry'))),
            el('tbody', {}, ...bundle.appeals.map((a) => el('tr', {}, el('td', {}, a.appealNumber), el('td', {}, a.appealCourt), el('td', {}, a.stayOrderUploaded ? 'STAY ACTIVE' : 'No Stay'), el('td', {}, a.stayExpiryDate ?? '-')))),
          ),
        ));
      }
      renderDocSection(panel, 'Appeal & Stay Order PDFs', ['Stay Order'], bundle, { isSubSection: true, showSmartReimport: false });

      panel.appendChild(el('div', { className: 'card-title', style: 'margin-top:14px;font-size:14px;' }, `Immutable Audit Trail (${bundle.auditLogs.length})`));
      panel.appendChild(el('div', { className: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Time'), el('th', {}, 'Action'), el('th', {}, 'Details'))),
          el('tbody', {}, ...bundle.auditLogs.slice(-15).reverse().map((a) =>
            el('tr', {}, el('td', {}, new Date(a.timestamp).toLocaleString('en-IN')), el('td', {}, a.action), el('td', {}, a.details)),
          )),
        ),
      ));
    }
  }

  const unsub = repo.subscribe(caseId, renderAll);
  renderAll();
  return () => {
    unsub();
    repo.cleanupScopeListeners(caseId);
  };
}
