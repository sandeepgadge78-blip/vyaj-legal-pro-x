import { buildHearingReminderSlots, buildHearingsIcs } from '../data/report-builder.js';
import type { LegalCaseRepository } from '../data/legal-case-repo.js';
import { clearNode, el, showToast } from '../ui/dom-utils.js';

export function renderHearingCalendar(params: {
  container: HTMLElement;
  repo: LegalCaseRepository;
  onOpenCase: (caseId: string) => void;
  onBack: () => void;
}): () => void {
  const { container, repo, onOpenCase, onBack } = params;

  const render = (): void => {
    clearNode(container);
    const bundles = repo.listCases();
    const slots = buildHearingReminderSlots(bundles);

    container.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-header' },
          el('div', {},
            el('div', { className: 'card-title' }, '20. Hearing Calendar & 10/4/6 Reminder System'),
            el('div', { className: 'card-sub' }, 'Day-before alerts at 10:00 AM, 4:00 PM & 6:00 PM IST. Click any row to open Case directly.'),
          ),
          el('div', { className: 'row-actions', style: 'margin-top:0;' },
            el('button', {
              className: 'btn btn-success btn-sm',
              onClick: () => {
                const ics = buildHearingsIcs(bundles);
                const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = el('a', { href: url, download: 'vyaj-legal-hearings.ics' });
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 5000);
                showToast('Exported .ics calendar with 10 AM / 4 PM / 6 PM alerts');
              },
            }, 'Export Phone Calendar (.ics)'),
            el('button', { className: 'btn btn-sm', onClick: onBack }, 'Back'),
          ),
        ),
        slots.length === 0
          ? el('div', { className: 'alert alert-info' }, 'No upcoming scheduled hearings. Open a case -> Hearings to schedule.')
          : el('div', { className: 'table-wrap' },
            el('table', {},
              el('thead', {}, el('tr', {}, el('th', {}, 'Hearing Date'), el('th', {}, 'Reminder Slot'), el('th', {}, 'Case No'), el('th', {}, 'Defendant'), el('th', {}, 'Open'))),
              el('tbody', {}, ...slots.map((s) =>
                el('tr', {},
                  el('td', {}, s.hearingDate),
                  el('td', {}, `${s.reminderDate} ${s.timeIst} (${s.label})`),
                  el('td', {}, s.caseNumber),
                  el('td', {}, s.defendantName),
                  el('td', {}, el('button', { className: 'btn btn-primary btn-sm', onClick: () => onOpenCase(s.caseId) }, 'Open Case')),
                ),
              )),
            ),
          ),
      ),
    );
  };

  const unsub = repo.subscribe('all', render);
  render();
  return unsub;
}
