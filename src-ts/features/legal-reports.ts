import {
  ALL_12_REPORTS,
  buildLegalReport,
  reportToSafeExcelCsv,
  type ReportType,
} from '../data/report-builder.js';
import type { LegalCaseRepository } from '../data/legal-case-repo.js';
import { clearNode, el, showToast, todayIso } from '../ui/dom-utils.js';

export function renderLegalReports(params: {
  container: HTMLElement;
  repo: LegalCaseRepository;
  initialCaseId?: string;
  onBack: () => void;
}): () => void {
  const { container, repo, initialCaseId, onBack } = params;
  let selectedType: ReportType = initialCaseId ? 'complete_case' : 'all_case_summary';
  let selectedCaseId = initialCaseId ?? repo.listCases()[0]?.legalCase.id ?? '';
  let asOfDate = todayIso();

  const render = (): void => {
    clearNode(container);
    const bundles = repo.listCases();
    if (!selectedCaseId && bundles[0]) selectedCaseId = bundles[0].legalCase.id;

    const report = buildLegalReport({
      type: selectedType,
      bundles,
      caseId: selectedCaseId || undefined,
      asOfDate,
    });

    const caseSel = el('select', {
      onChange: (ev: Event) => { selectedCaseId = (ev.target as HTMLSelectElement).value; render(); },
    }, ...bundles.map((b) =>
      el('option', { value: b.legalCase.id, selected: b.legalCase.id === selectedCaseId }, `${b.legalCase.caseNumber} — ${b.legalCase.primaryDefendantName}`),
    ));

    const dateIn = el('input', {
      className: 'input', type: 'date', value: asOfDate,
      onChange: (ev: Event) => { asOfDate = (ev.target as HTMLInputElement).value || todayIso(); render(); },
    });

    container.appendChild(
      el('div', { className: 'card no-print' },
        el('div', { className: 'card-header' },
          el('div', {},
            el('div', { className: 'card-title' }, '22. Professional Legal Reports (12 Independent Reports)'),
            el('div', { className: 'card-sub' }, 'A4 Print Preview, PDF Print, and Safe Excel-Compatible Export'),
          ),
          el('button', { className: 'btn btn-sm', onClick: onBack }, 'Back'),
        ),
        el('div', { className: 'form-grid' },
          el('div', { className: 'field' }, el('label', {}, 'Select Case'), caseSel),
          el('div', { className: 'field' }, el('label', {}, 'As-of Date'), dateIn),
        ),
        el('div', { className: 'menu-21-grid' },
          ...ALL_12_REPORTS.map((r) =>
            el('button', {
              className: `tile-btn${selectedType === r.type ? ' active' : ''}`,
              onClick: () => { selectedType = r.type; render(); },
            }, r.label),
          ),
        ),
        el('div', { className: 'row-actions' },
          el('button', { className: 'btn btn-primary btn-sm', onClick: () => window.print() }, 'Print / Save A4 PDF'),
          el('button', {
            className: 'btn btn-success btn-sm',
            onClick: () => {
              const csv = reportToSafeExcelCsv(report);
              const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const a = el('a', { href: url, download: `${selectedType}-${asOfDate}.csv` });
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 5000);
              showToast('Downloaded safe Excel-compatible CSV');
            },
          }, 'Export Excel (.csv)'),
        ),
      ),
    );

    // Live A4 Report Preview
    container.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-title' }, report.title),
        ...report.metaLines.map((m) => el('div', { className: 'card-sub' }, m)),
        el('div', { className: 'card-sub' }, `Generated: ${report.generatedAt}`),
        el('div', { className: 'table-wrap' },
          el('table', {},
            el('thead', {}, el('tr', {}, ...report.headers.map((h) => el('th', {}, h)))),
            el('tbody', {}, ...report.rows.map((row) => el('tr', {}, ...row.map((cell) => el('td', {}, cell))))),
          ),
        ),
        ...report.footerLines.map((f) => el('div', { className: 'alert alert-info', style: 'margin-top:8px;' }, f)),
      ),
    );
  };

  render();
  return () => {};
}
