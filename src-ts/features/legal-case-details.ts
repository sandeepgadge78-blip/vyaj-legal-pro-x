import {
  buildCaseFinancialSummary,
  calculateCourtInterestSchedule,
  computeAdvisoryAttachableSalaryPaise,
  computeRecoveryAllocation,
  formatRupeesFromPaise,
} from '../core/legal-case-engine.js';
import type { LegalCaseRepository } from '../data/legal-case-repo.js';
import type { CaseCategory, DocumentCategory, ExpenseCategory, RecoverySource } from '../types/legal.js';
import { clearNode, el, makeId, rupeesInputToPaise, showToast, todayIso } from '../ui/dom-utils.js';
import { openSmartPdfImportModal } from './legal-pdf-import.js';

export type CaseTabKey =
  | 'details' | 'vachan' | 'form10' | 'plaint' | 'id_job' | 'salary'
  | 'advocate' | 'summons' | 'judgment' | 'decree' | 'darkhast' | 'show_cause'
  | 'garnishee' | 'interest' | 'recovery' | 'court_balance' | 'expenses'
  | 'hearings' | 'print_pdf' | 'link_borrower' | 'settings';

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

  const render = (): void => {
    clearNode(container);
    const bundle = repo.getCaseBundle(caseId);
    if (!bundle) {
      container.appendChild(el('div', { className: 'alert alert-danger' }, 'Case not found.'));
      container.appendChild(el('button', { className: 'btn', onClick: onBack }, 'Back to Cases'));
      return;
    }

    const c = bundle.legalCase;
    const agreedFee = bundle.advocates.length > 0
      ? bundle.advocates.reduce((s, a) => s + a.agreedTotalFeePaise, 0)
      : null;

    const summary = buildCaseFinancialSummary({
      legalCase: c,
      asOfDate,
      recoveries: bundle.recoveries,
      deposits: bundle.courtDeposits,
      withdrawals: bundle.withdrawals,
      expenses: bundle.expenses,
      advocateAgreedFeePaise: agreedFee,
      feePayments: bundle.feePayments,
    });

    // Top Header + Live Summary Card
    container.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-header' },
          el('div', {},
            el('div', { className: 'card-title' }, `${c.primaryDefendantName} — ${c.caseNumber}`),
            el('div', { className: 'card-sub' }, `CNR: ${c.cnr} | ${c.courtName}`),
          ),
          el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' },
            el('span', { className: 'badge badge-primary' }, c.category),
            c.stayActive ? el('span', { className: 'badge badge-danger' }, 'STAY ACTIVE') : null,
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
          kv('Pending in Court', `${formatRupeesFromPaise(summary.pendingInCourtPaise)} (${summary.courtDepositStatus})`),
          kv('Advocate Fee Baki / Expenses', `${formatRupeesFromPaise(summary.advocateFeePendingPaise)} / ${formatRupeesFromPaise(summary.actualExpensesPaise)}`),
        ),
        summary.requiresOrder21Rule22ShowCause
          ? el('div', { className: 'alert alert-warn' }, `CPC Order 21 Rule 22 Notice Alert (> 2 years since decree). Darkhast days left: ${summary.darkhastDaysRemaining ?? 'N/A'}`)
          : null,
      ),
    );

    // Exact 21 Case Buttons Grid (Section 6)
    const menuGrid = el('div', { className: 'menu-21-grid' });
    for (const [key, label] of CASE_BUTTONS_21) {
      menuGrid.appendChild(
        el('button', {
          className: `tile-btn${activeTab === key ? ' active' : ''}`,
          onClick: () => {
            if (key === 'print_pdf') {
              onOpenReports(caseId);
              return;
            }
            activeTab = key;
            render();
          },
        }, label),
      );
    }
    container.appendChild(menuGrid);

    // Active Module Panel
    const panel = el('div', { className: 'card' });
    container.appendChild(panel);
    renderModulePanel(panel, activeTab, bundle, summary);
  };

  function kv(label: string, value: string): HTMLElement {
    return el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, label), el('div', { className: 'kv-v' }, value));
  }

  function renderDocSection(
    panel: HTMLElement,
    title: string,
    categories: DocumentCategory[],
    bundle: NonNullable<ReturnType<LegalCaseRepository['getCaseBundle']>>,
  ): void {
    panel.appendChild(el('div', { className: 'card-title' }, title));
    const catSelect = el('select', {}, ...categories.map((cat) => el('option', { value: cat }, cat)));
    const docNum = el('input', { className: 'input', placeholder: 'Document Number' });
    const docDate = el('input', { className: 'input', type: 'date', value: todayIso() });
    const exhibitNo = el('input', { className: 'input', placeholder: 'Exhibit No (e.g. Exh. 14)' });
    const fileInput = el('input', { type: 'file', accept: '.pdf,image/*', className: 'input' });

    panel.appendChild(
      el('div', { className: 'form-grid' },
        field('Document Type', catSelect),
        field('Document Number', docNum),
        field('Document Date', docDate),
        field('Exhibit Number', exhibitNo),
        field('Upload PDF / Photo', fileInput),
      ),
    );

    panel.appendChild(
      el('div', { className: 'row-actions' },
        el('button', {
          className: 'btn btn-primary btn-sm',
          onClick: async () => {
            const file = fileInput.files?.[0];
            if (!file) { showToast('Select a PDF or image file first'); return; }
            const bytes = new Uint8Array(await file.arrayBuffer());
            const hashBuf = await crypto.subtle.digest('SHA-256', bytes);
            const sha = Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
            const cat = catSelect.value as DocumentCategory;
            const prevCount = bundle.documents.filter((d) => d.category === cat).length;
            try {
              repo.addDocument(caseId, {
                id: makeId('doc'),
                caseId,
                category: cat,
                fileName: file.name,
                mimeType: file.type || 'application/pdf',
                byteSize: bytes.byteLength,
                sha256: sha,
                version: prevCount + 1,
                documentDate: docDate.value,
                documentNumber: docNum.value.trim() || undefined,
                exhibitNumber: exhibitNo.value.trim() || undefined,
                storageBackend: 'indexeddb',
                ivBase64: '',
                wrappedDekBase64: '',
                wrappedDekIvBase64: '',
                uploadedAt: Date.now(),
              });
              showToast(`${cat} v${prevCount + 1} added (Original versions preserved)`);
            } catch (e) {
              showToast(e instanceof Error ? e.message : String(e));
            }
          },
        }, 'Save Versioned Document'),
        el('button', {
          className: 'btn btn-sm',
          onClick: () => openSmartPdfImportModal({
            repo,
            targetCase: bundle.legalCase,
            onClose: () => {},
            onCaseCreated: () => render(),
          }),
        }, 'Smart PDF Re-Import'),
      ),
    );

    const docs = bundle.documents.filter((d) => categories.includes(d.category));
    if (docs.length === 0) {
      panel.appendChild(el('div', { className: 'alert alert-info' }, 'No documents uploaded in this section yet.'));
    } else {
      panel.appendChild(
        el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, 'Type'), el('th', {}, 'Ver'), el('th', {}, 'File'), el('th', {}, 'Date'), el('th', {}, 'Exhibit'), el('th', {}, 'SHA-256'))),
            el('tbody', {}, ...docs.map((d) =>
              el('tr', {},
                el('td', {}, d.category),
                el('td', {}, `v${d.version}`),
                el('td', {}, d.fileName),
                el('td', {}, d.documentDate ?? '-'),
                el('td', {}, d.exhibitNumber ?? '-'),
                el('td', {}, `${d.sha256.slice(0, 12)}...`),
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
    bundle: NonNullable<ReturnType<LegalCaseRepository['getCaseBundle']>>,
    summary: ReturnType<typeof buildCaseFinancialSummary>,
  ): void {
    const c = bundle.legalCase;

    if (tab === 'details') {
      panel.appendChild(el('div', { className: 'card-title' }, '7. Case Details & Multi-Party Records'));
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

      // Multi-party Plaintiff/Defendant adder
      const roleSel = el('select', {}, el('option', { value: 'defendant' }, 'Defendant'), el('option', { value: 'plaintiff' }, 'Plaintiff'));
      const pName = el('input', { className: 'input', placeholder: 'Full Name' });
      const pHome = el('input', { className: 'input', placeholder: 'Home Address' });
      const pOffice = el('input', { className: 'input', placeholder: 'Office Address' });
      panel.appendChild(el('div', { className: 'card-title', style: 'margin-top:14px;' }, 'Add Plaintiff / Defendant'));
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
      panel.appendChild(el('div', { className: 'card-title' }, '11. Advocate Fee Management (Audited Reversals Only)'));
      const advName = el('input', { className: 'input', placeholder: 'Advocate Name' });
      const agreed = el('input', { className: 'input', type: 'number', placeholder: 'Agreed Total Fee (Rs)' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Advocate Name', advName), field('Agreed Total Fee (Rs)', agreed)));
      panel.appendChild(el('button', {
        className: 'btn btn-sm',
        onClick: () => {
          if (!advName.value.trim()) return;
          repo.addAdvocate(caseId, { id: makeId('adv'), caseId, name: advName.value.trim(), agreedTotalFeePaise: rupeesInputToPaise(agreed.value), createdAt: Date.now() });
          showToast('Advocate added');
        },
      }, 'Add Advocate'));

      const feeType = el('select', {}, ...(['Advance', 'Hearing', 'Drafting', 'Darkhast', 'Other'] as const).map((t) => el('option', { value: t }, t)));
      const feeAmt = el('input', { className: 'input', type: 'number', placeholder: 'Payment Amount (Rs)' });
      const feeDate = el('input', { className: 'input', type: 'date', value: todayIso() });
      panel.appendChild(el('div', { className: 'form-grid', style: 'margin-top:10px;' }, field('Fee Type', feeType), field('Amount (Rs)', feeAmt), field('Date', feeDate)));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: () => {
          const p = rupeesInputToPaise(feeAmt.value);
          if (p <= 0) { showToast('Enter valid fee amount'); return; }
          repo.addFeePayment(caseId, {
            id: makeId('fee'), caseId, advocateId: bundle.advocates[0]?.id ?? 'default',
            clientTxId: makeId('tx-fee'), feeType: feeType.value as 'Advance',
            amountPaise: p, date: feeDate.value, isReversal: false, createdAt: Date.now(),
          });
          showToast('Fee payment recorded & tracked in Expenses');
        },
      }, 'Add Fee Payment'));

      panel.appendChild(el('div', { className: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Type'), el('th', {}, 'Amount'), el('th', {}, 'Status / Audit'))),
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
      return;
    }

    if (tab === 'summons') {
      panel.appendChild(el('div', { className: 'card-title' }, '12. Court Summons & Bailiff Visits'));
      const sumNo = el('input', { className: 'input', placeholder: 'Summons Number' });
      const sumDate = el('input', { className: 'input', type: 'date', value: todayIso() });
      const bName = el('input', { className: 'input', placeholder: 'Bailiff Name' });
      const bPlace = el('input', { className: 'input', placeholder: 'Home or Office Address' });
      const bResult = el('select', {}, ...(['Served', 'Pending', 'Refused', 'Not Found'] as const).map((r) => el('option', { value: r }, r)));
      const bFee = el('input', { className: 'input', type: 'number', placeholder: 'Process Fee (Rs)', value: '0' });
      const bTravel = el('input', { className: 'input', type: 'number', placeholder: 'Travel Expense (Rs)', value: '0' });
      panel.appendChild(el('div', { className: 'form-grid' },
        field('Summons No', sumNo), field('Issue Date', sumDate), field('Bailiff Name', bName),
        field('Visit Place', bPlace), field('Service Result', bResult), field('Process Fee (Rs)', bFee), field('Travel (Rs)', bTravel),
      ));
      panel.appendChild(el('div', { className: 'row-actions' },
        el('button', {
          className: 'btn btn-sm',
          onClick: () => {
            if (!sumNo.value.trim()) return;
            repo.addSummons(caseId, { id: makeId('sum'), caseId, summonsNumber: sumNo.value.trim(), issueDate: sumDate.value, defendantName: c.primaryDefendantName, createdAt: Date.now() });
            showToast('Summons added');
          },
        }, 'Add Summons'),
        el('button', {
          className: 'btn btn-primary btn-sm',
          onClick: () => {
            if (!bName.value.trim()) { showToast('Enter Bailiff Name'); return; }
            repo.addBailiffVisit(caseId, {
              id: makeId('bv'), caseId, summonsId: bundle.summons[0]?.id ?? 'general',
              bailiffName: bName.value.trim(), visitDateTime: `${todayIso()} 11:00`,
              visitPlace: bPlace.value.trim() || 'Address on record', addressType: 'Home',
              serviceResult: bResult.value as 'Served',
              processFeePaise: rupeesInputToPaise(bFee.value),
              travelExpensePaise: rupeesInputToPaise(bTravel.value),
              additionalLawfulExpensePaise: 0, createdAt: Date.now(),
            });
            showToast('Bailiff visit saved & auto-added to Court Expenses');
          },
        }, 'Add Bailiff Visit'),
      ));
      const totalSummonsCost = bundle.bailiffVisits.reduce((s, v) => s + v.processFeePaise + v.travelExpensePaise + v.additionalLawfulExpensePaise, 0);
      panel.appendChild(el('div', { className: 'alert alert-info' }, `Total Bailiff Visits: ${bundle.bailiffVisits.length} | Total Summons Cost: ${formatRupeesFromPaise(totalSummonsCost)}`));
      return;
    }

    if (tab === 'judgment') {
      panel.appendChild(el('div', { className: 'card-title' }, '13. Judgment Record'));
      const jDate = el('input', { className: 'input', type: 'date', value: c.judgmentDate ?? '' });
      const jPrin = el('input', { className: 'input', type: 'number', value: String((c.decreePrincipalPaise ?? c.originalPrincipalPaise) / 100) });
      const jRate = el('input', { className: 'input', type: 'number', step: '0.25', value: String((c.courtInterestBps ?? 900) / 100) });
      const jCosts = el('input', { className: 'input', type: 'number', value: String((c.courtAwardedCostsPaise ?? 0) / 100) });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Judgment Date', jDate), field('Court-Awarded Principal (Rs)', jPrin), field('Court-Approved Rate (%)', jRate), field('Awarded Costs (Rs)', jCosts)));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: () => {
          repo.updateCase(caseId, {
            judgmentDate: jDate.value || undefined,
            decreePrincipalPaise: rupeesInputToPaise(jPrin.value),
            courtInterestBps: Math.round(Number(jRate.value || '0') * 100),
            courtInterestStartDate: c.courtInterestStartDate ?? (jDate.value || undefined),
            courtAwardedCostsPaise: rupeesInputToPaise(jCosts.value),
            category: 'Decreed',
          });
          showToast('Judgment terms saved');
        },
      }, 'Save Judgment Terms'));
      renderDocSection(panel, 'Judgment Order PDF', ['Judgment'], bundle);
      return;
    }

    if (tab === 'decree') {
      panel.appendChild(el('div', { className: 'card-title' }, '13. Decree & Independent Decree Service'));
      const dDate = el('input', { className: 'input', type: 'date', value: c.decreeDate ?? '' });
      const office = el('input', { className: 'input', placeholder: 'Department / Office Name' });
      const officer = el('input', { className: 'input', placeholder: 'Receiving Officer & Designation' });
      const inward = el('input', { className: 'input', placeholder: 'Inward Number' });
      const dsExp = el('input', { className: 'input', type: 'number', placeholder: 'Service Expenses (Rs)', value: '0' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Decree Date', dDate), field('Office Name', office), field('Receiving Officer', officer), field('Inward Number', inward), field('Expenses (Rs)', dsExp)));
      panel.appendChild(el('div', { className: 'row-actions' },
        el('button', { className: 'btn btn-sm', onClick: () => { repo.updateCase(caseId, { decreeDate: dDate.value || undefined }); showToast('Decree date saved'); } }, 'Save Decree Date'),
        el('button', {
          className: 'btn btn-primary btn-sm',
          onClick: () => {
            if (!office.value.trim()) { showToast('Enter Office Name'); return; }
            repo.addDecreeService(caseId, {
              id: makeId('ds'), caseId, serviceDate: todayIso(), officeName: office.value.trim(),
              receivingOfficer: officer.value.trim(), inwardNumber: inward.value.trim(),
              expensePaise: rupeesInputToPaise(dsExp.value), createdAt: Date.now(),
            });
            showToast('Decree Service recorded');
          },
        }, 'Add Decree Service'),
      ));
      renderDocSection(panel, 'Decree & Decree Service Proof PDFs', ['Decree', 'Decree Service'], bundle);
      return;
    }

    if (tab === 'darkhast') {
      panel.appendChild(el('div', { className: 'card-title' }, '14. Darkhast / Execution Management'));
      panel.appendChild(el('div', { className: 'alert alert-warn' }, 'Safety Rule: App never initiates attachment without an uploaded & verified Court Order.'));
      const dkNo = el('input', { className: 'input', placeholder: 'Darkhast Number' });
      const dkCourt = el('input', { className: 'input', value: c.courtName });
      const dkStatus = el('input', { className: 'input', placeholder: 'Recovery / Bailiff Status', value: 'Pending Execution' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Darkhast Number', dkNo), field('Execution Court', dkCourt), field('Status', dkStatus)));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: () => {
          if (!dkNo.value.trim()) { showToast('Enter Darkhast number'); return; }
          repo.addExecutionCase(caseId, {
            id: makeId('dk'), caseId, darkhastNumber: dkNo.value.trim(), filingDate: todayIso(),
            executionCourt: dkCourt.value.trim(), orderHistory: 'Filed',
            attachmentOrderVerified: false, recoveryStatus: dkStatus.value.trim(), createdAt: Date.now(),
          });
          showToast('Darkhast execution case added');
        },
      }, 'Add Darkhast'));
      renderDocSection(panel, 'Darkhast & Court Attachment Orders', ['Darkhast'], bundle);
      return;
    }

    if (tab === 'show_cause') {
      panel.appendChild(el('div', { className: 'card-title' }, '15. Show Cause Notice'));
      const nNo = el('input', { className: 'input', placeholder: 'Notice Number' });
      const nPurp = el('input', { className: 'input', placeholder: 'Purpose (e.g. O21 R22 Show Cause)' });
      const nPer = el('input', { className: 'input', value: c.primaryDefendantName });
      const nDead = el('input', { className: 'input', type: 'date' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Notice No', nNo), field('Purpose', nPurp), field('Served To', nPer), field('Reply Deadline', nDead)));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: () => {
          if (!nNo.value.trim()) return;
          repo.addShowCauseNotice(caseId, {
            id: makeId('sc'), caseId, noticeNumber: nNo.value.trim(), noticeDate: todayIso(),
            purpose: nPurp.value.trim() || 'Show Cause', servedPersonName: nPer.value.trim(),
            address: '', replyDeadline: nDead.value || undefined, serviceStatus: 'Issued', expensePaise: 0, createdAt: Date.now(),
          });
          showToast('Show Cause Notice added');
        },
      }, 'Add Notice'));
      return;
    }

    if (tab === 'garnishee') {
      panel.appendChild(el('div', { className: 'card-title' }, '16. Garnishee Notice'));
      const gName = el('input', { className: 'input', placeholder: 'Garnishee / Employer Name' });
      const gOrd = el('input', { className: 'input', placeholder: 'Court Order Number' });
      const gAmt = el('input', { className: 'input', type: 'number', placeholder: 'Authorized Recovery (Rs)' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Garnishee / Employer', gName), field('Court Order No', gOrd), field('Court-Authorized Amount (Rs)', gAmt)));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: () => {
          if (!gName.value.trim()) return;
          repo.addGarnisheeNotice(caseId, {
            id: makeId('gn'), caseId, garnisheeName: gName.value.trim(), organization: gName.value.trim(),
            officeAddress: '', courtOrderNumber: gOrd.value.trim(), authorizedRecoveryPaise: rupeesInputToPaise(gAmt.value),
            courtStatus: 'Served', createdAt: Date.now(),
          });
          showToast('Garnishee Notice saved');
        },
      }, 'Add Garnishee Notice'));
      return;
    }

    if (tab === 'interest') {
      panel.appendChild(el('div', { className: 'card-title' }, '17. Advanced Court Interest Engine (Rust i128 / Exact BigInt)'));
      panel.appendChild(el('div', { className: 'alert alert-info' }, 'Original agreement rate (e.g. 18%) and Court-approved rate (e.g. 9%) are strictly separated. O21 R1(4) deposit notice stops interest on satisfied principal.'));
      const asOfIn = el('input', { className: 'input', type: 'date', value: asOfDate, onChange: (ev: Event) => { asOfDate = (ev.target as HTMLInputElement).value || todayIso(); render(); } });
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
      panel.appendChild(el('div', { className: 'card-title' }, '18. Super Advanced Recovery Engine'));
      const rDate = el('input', { className: 'input', type: 'date', value: todayIso() });
      const rAmt = el('input', { className: 'input', type: 'number', placeholder: 'Amount (Rs)' });
      const rSrc = el('select', {}, ...(['Salary', 'Property Sale', 'Garnishee', 'Direct Payment', 'Installment', 'Other'] as RecoverySource[]).map((s) => el('option', { value: s }, s)));
      const rRef = el('input', { className: 'input', placeholder: 'Challan / Receipt / UTR Ref' });
      const rNotice = el('input', { className: 'input', type: 'date' });
      const rInCourt = el('select', {}, el('option', { value: 'yes' }, 'Deposited in Court'), el('option', { value: 'no' }, 'Direct to Decree Holder'));
      panel.appendChild(el('div', { className: 'form-grid' },
        field('Recovery Date', rDate), field('Amount (Rs)', rAmt), field('Source', rSrc),
        field('Reference No', rRef), field('Payment Notice Date (O21 R1(4))', rNotice), field('Deposit Mode', rInCourt),
      ));
      panel.appendChild(el('div', { className: 'row-actions' },
        el('button', {
          className: 'btn btn-primary btn-sm',
          onClick: () => {
            const paise = rupeesInputToPaise(rAmt.value);
            if (paise <= 0) { showToast('Enter valid recovery amount'); return; }
            const alloc = computeRecoveryAllocation(paise, c.courtAwardedCostsPaise ?? 0, summary.pendingCourtInterestPaise ?? 0, c.decreePrincipalPaise ?? c.originalPrincipalPaise);
            const inCourt = rInCourt.value === 'yes';
            repo.addRecovery(caseId, {
              id: makeId('rec'), caseId, clientTxId: makeId('tx-rec'),
              date: rDate.value, month: rDate.value.slice(0, 7), amountPaise: paise,
              source: rSrc.value as RecoverySource, referenceNumber: rRef.value.trim() || undefined,
              depositedInCourt: inCourt, paymentNoticeServiceDate: rNotice.value || undefined,
              allocatedCostsPaise: alloc.allocatedCostsPaise,
              allocatedInterestPaise: alloc.allocatedInterestPaise,
              allocatedPrincipalPaise: alloc.allocatedPrincipalPaise,
              isReversal: false, createdAt: Date.now(),
            }, inCourt);
            showToast('Recovery saved (Auto-allocated Costs -> Interest -> Principal)');
          },
        }, 'Add Recovery'),
        el('button', {
          className: 'btn btn-sm',
          onClick: () => openSmartPdfImportModal({ repo, targetCase: c, onClose: () => {}, onCaseCreated: () => render() }),
        }, 'Smart PDF Import'),
      ));
      panel.appendChild(el('div', { className: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Source'), el('th', {}, 'Amount'), el('th', {}, 'Ref'), el('th', {}, 'Mode'))),
          el('tbody', {}, ...bundle.recoveries.map((r) => el('tr', {}, el('td', {}, r.date), el('td', {}, r.source), el('td', {}, formatRupeesFromPaise(r.amountPaise)), el('td', {}, r.referenceNumber ?? '-'), el('td', {}, r.depositedInCourt ? 'Court Deposit' : 'Direct')))),
        ),
      ));
      return;
    }

    if (tab === 'court_balance') {
      panel.appendChild(el('div', { className: 'card-title' }, '18. Court Deposit & Withdrawal Balance (Anti-Double-Count)'));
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
        panel.appendChild(el('div', { className: 'form-grid' }, field('Target Court Deposit', depSel), field('Withdraw Amount (Rs)', wdAmt), field('Voucher Ref', wdRef)));
        panel.appendChild(el('button', {
          className: 'btn btn-success btn-sm',
          onClick: () => {
            try {
              repo.addWithdrawal(caseId, {
                id: makeId('wd'), caseId, depositId: depSel.value, clientTxId: makeId('tx-wd'),
                withdrawalDate: todayIso(), amountPaise: rupeesInputToPaise(wdAmt.value),
                referenceNumber: wdRef.value.trim() || undefined, isReversal: false, createdAt: Date.now(),
              });
              showToast('Withdrawal recorded (Total Recovery not double-counted)');
            } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
          },
        }, 'Record Partial / Full Withdrawal'));
      } else {
        panel.appendChild(el('div', { className: 'alert alert-info' }, 'No Court Deposits yet. Add a Recovery with "Deposited in Court" first.'));
      }
      return;
    }

    if (tab === 'expenses') {
      panel.appendChild(el('div', { className: 'card-title' }, '19. Court Expenses (Actual vs Court-Awarded Costs Separate)'));
      const expCat = el('select', {}, ...([
        'Advocate fee', 'Summons fee', 'Bailiff visit expenditure', 'Decree charges',
        'Certified copy fee', 'Darkhast expenses', 'Court fees', 'Notice/postage',
        'Printing', 'Travel', 'Other lawful expenses',
      ] as ExpenseCategory[]).map((k) => el('option', { value: k }, k)));
      const expAmt = el('input', { className: 'input', type: 'number', placeholder: 'Expense Amount (Rs)' });
      const expNotes = el('input', { className: 'input', placeholder: 'Notes' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Category', expCat), field('Amount (Rs)', expAmt), field('Notes', expNotes)));
      panel.appendChild(el('button', {
        className: 'btn btn-primary btn-sm',
        onClick: () => {
          const p = rupeesInputToPaise(expAmt.value);
          if (p <= 0) return;
          repo.addExpense(caseId, {
            id: makeId('exp'), caseId, clientTxId: makeId('tx-exp'),
            category: expCat.value as ExpenseCategory, sourceModule: 'manual_expense',
            date: todayIso(), amountPaise: p, courtRecoverable: false, notes: expNotes.value.trim(),
            isReversal: false, createdAt: Date.now(),
          });
          showToast('Expense added');
        },
      }, 'Add Expense'));
      panel.appendChild(el('div', { className: 'kv-grid' }, kv('Total Actual Expenses', formatRupeesFromPaise(summary.actualExpensesPaise)), kv('Court-Awarded Recoverable Costs', formatRupeesFromPaise(summary.courtAwardedCostsPaise))));
      panel.appendChild(el('div', { className: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Category'), el('th', {}, 'Source'), el('th', {}, 'Amount'))),
          el('tbody', {}, ...bundle.expenses.map((e) => el('tr', {}, el('td', {}, e.date), el('td', {}, e.category), el('td', {}, e.sourceModule), el('td', {}, formatRupeesFromPaise(e.amountPaise))))),
        ),
      ));
      return;
    }

    if (tab === 'hearings') {
      panel.appendChild(el('div', { className: 'card-title' }, '20. Hearing Notification System (10:00 AM / 4:00 PM / 6:00 PM Day Before)'));
      const hDate = el('input', { className: 'input', type: 'date', value: c.nextHearingDate ?? todayIso() });
      const hPurp = el('input', { className: 'input', placeholder: 'Purpose / Required Documents' });
      const hNotes = el('input', { className: 'input', placeholder: 'Hearing Notes' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Hearing Date', hDate), field('Purpose / Required Docs', hPurp), field('Notes', hNotes)));
      panel.appendChild(el('div', { className: 'row-actions' },
        el('button', {
          className: 'btn btn-primary btn-sm',
          onClick: () => {
            repo.upsertHearing(caseId, {
              id: makeId('hr'), caseId, hearingDate: hDate.value, purpose: hPurp.value.trim(),
              status: 'Scheduled', notes: hNotes.value.trim(), remindersScheduled: true, updatedAt: Date.now(),
            });
            showToast('Hearing scheduled with 10 AM / 4 PM / 6 PM day-before reminders');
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
              el('div', { style: 'display:flex;gap:4px;flex-wrap:wrap;' },
                el('button', { className: 'btn btn-sm', onClick: () => { repo.upsertHearing(caseId, { ...h, status: 'Completed', remindersScheduled: false, updatedAt: Date.now() }); showToast('Marked Completed'); } }, 'Completed'),
                el('button', { className: 'btn btn-sm', onClick: () => { repo.upsertHearing(caseId, { ...h, status: 'Adjourned', remindersScheduled: false, updatedAt: Date.now() }); showToast('Marked Adjourned & old reminder cancelled'); } }, 'Adjourned'),
              ),
            ),
          ))),
        ),
      ));
      return;
    }

    if (tab === 'link_borrower') {
      panel.appendChild(el('div', { className: 'card-title' }, 'Link Borrower Reference (Optional — Standalone Safe)'));
      const bRef = el('input', { className: 'input', value: c.linkedBorrowerId ?? '', placeholder: 'External Borrower ID / Reference' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Borrower Reference ID', bRef)));
      panel.appendChild(el('button', { className: 'btn btn-primary btn-sm', onClick: () => { repo.updateCase(caseId, { linkedBorrowerId: bRef.value.trim() || undefined }); showToast('Borrower reference saved'); } }, 'Save Link'));
      return;
    }

    if (tab === 'settings') {
      panel.appendChild(el('div', { className: 'card-title' }, '21. Appeal & Stay + Case Settings + Immutable Audit Log'));
      const apNo = el('input', { className: 'input', placeholder: 'Appeal Number' });
      const apCourt = el('input', { className: 'input', placeholder: 'Appeal Court (e.g. Bombay High Court)' });
      panel.appendChild(el('div', { className: 'form-grid' }, field('Appeal Number', apNo), field('Appeal Court', apCourt)));
      panel.appendChild(el('button', {
        className: 'btn btn-sm',
        onClick: () => {
          if (!apNo.value.trim()) return;
          repo.addAppeal(caseId, { id: makeId('ap'), caseId, appealNumber: apNo.value.trim(), filingDate: todayIso(), appealCourt: apCourt.value.trim() || 'Appellate Court', hearingDates: [], stayOrderUploaded: false, createdAt: Date.now() });
          showToast('Appeal recorded (Stay remains INACTIVE until Stay Order PDF is verified)');
        },
      }, 'Record Appeal (No Auto-Stay)'));

      panel.appendChild(el('div', { className: 'card-title', style: 'margin-top:14px;' }, `Immutable Audit Trail (${bundle.auditLogs.length})`));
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

  function field(label: string, control: HTMLElement): HTMLElement {
    return el('div', { className: 'field' }, el('label', {}, label), control);
  }

  const unsub = repo.subscribe(caseId, render);
  render();
  return () => {
    unsub();
    repo.cleanupScopeListeners(caseId);
  };
}
