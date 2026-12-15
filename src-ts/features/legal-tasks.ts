import { parseIsoDate } from '../core/legal-case-engine.js';
import type { LegalCaseRepository } from '../data/legal-case-repo.js';
import type { CaseTaskPriority, CaseTaskStatus } from '../types/legal.js';
import { clearNode, el, makeId, showToast, todayIso } from '../ui/dom-utils.js';

const PRIORITIES: CaseTaskPriority[] = ['Low', 'Normal', 'High', 'Urgent'];

export function renderTaskCenter(params: {
  container: HTMLElement;
  repo: LegalCaseRepository;
  onOpenCase: (caseId: string) => void;
  onBack: () => void;
}): () => void {
  const { container, repo, onOpenCase, onBack } = params;
  let includeCompleted = false;

  const render = (): void => {
    clearNode(container);
    const bundles = repo.listCases();
    const casesById = new Map(bundles.map((bundle) => [bundle.legalCase.id, bundle]));
    const tasks = bundles.flatMap((bundle) => bundle.tasks.map((task) => ({ task, bundle })))
      .filter(({ task }) => includeCompleted || task.status !== 'Completed')
      .sort((a, b) => a.task.dueDate.localeCompare(b.task.dueDate));
    const today = todayIso();
    const overdueCount = tasks.filter(({ task }) => task.status === 'Open' && task.dueDate < today).length;
    const openCount = tasks.filter(({ task }) => task.status === 'Open').length;

    const caseSelect = el('select', { className: 'input' },
      el('option', { value: '' }, 'Select case'),
      ...bundles.map((bundle) => el(
        'option',
        { value: bundle.legalCase.id },
        `${bundle.legalCase.caseNumber} · ${bundle.legalCase.primaryDefendantName}`,
      )),
    );
    const titleInput = el('input', { className: 'input', maxlength: '240', placeholder: 'Task title / deadline' });
    const dueDateInput = el('input', { className: 'input', type: 'date', value: today });
    const prioritySelect = el('select', { className: 'input' },
      ...PRIORITIES.map((priority) => el('option', { value: priority }, priority)),
    );
    const notesInput = el('textarea', { className: 'input', rows: '2', placeholder: 'Notes or source/order reference (optional)' });

    container.appendChild(el('div', { className: 'card' },
      el('div', { className: 'card-header' },
        el('div', {},
          el('div', { className: 'card-title' }, 'Case Tasks & Deadlines'),
          el('div', { className: 'card-sub' }, 'Track follow-ups and legal deadlines. Verify limitation dates and court directions with counsel.'),
        ),
        el('button', { className: 'btn btn-sm', onClick: onBack }, 'Back'),
      ),
      el('div', { className: overdueCount ? 'alert alert-warn' : 'alert alert-info' },
        `${openCount} open task(s) · ${overdueCount} overdue`,
      ),
      el('div', { className: 'form-grid' },
        field('Case', caseSelect),
        field('Task / Deadline', titleInput),
        field('Due date', dueDateInput),
        field('Priority', prioritySelect),
        field('Notes', notesInput),
      ),
      el('div', { className: 'row-actions' },
        el('button', {
          className: 'btn btn-primary btn-sm',
          onClick: () => {
            const bundle = casesById.get(caseSelect.value);
            if (!bundle) { showToast('Select a case first.'); return; }
            if (!titleInput.value.trim()) { showToast('Enter a task title.'); return; }
            if (!parseIsoDate(dueDateInput.value)) { showToast('Enter a valid due date.'); return; }
            try {
              repo.addTask(bundle.legalCase.id, {
                id: makeId('task'),
                caseId: bundle.legalCase.id,
                title: titleInput.value.trim(),
                dueDate: dueDateInput.value,
                status: 'Open',
                priority: prioritySelect.value as CaseTaskPriority,
                notes: notesInput.value.trim() || undefined,
                createdAt: Date.now(),
                updatedAt: Date.now(),
              });
              showToast('Task saved.');
            } catch (error) {
              showToast(error instanceof Error ? error.message : String(error));
            }
          },
        }, 'Add Task'),
        el('button', {
          className: includeCompleted ? 'btn btn-success btn-sm' : 'btn btn-sm',
          onClick: () => { includeCompleted = !includeCompleted; render(); },
        }, includeCompleted ? 'Hide completed' : 'Show completed'),
      ),
    ));

    if (tasks.length === 0) {
      container.appendChild(el('div', { className: 'card' }, 'No tasks to show.'));
      return;
    }

    container.appendChild(el('div', { className: 'table-wrap card' },
      el('table', {},
        el('thead', {}, el('tr', {},
          el('th', {}, 'Due date'), el('th', {}, 'Priority'), el('th', {}, 'Task'), el('th', {}, 'Case'), el('th', {}, 'Status'), el('th', {}, 'Actions'),
        )),
        el('tbody', {},
          ...tasks.map(({ task, bundle }) => {
            const overdue = task.status === 'Open' && task.dueDate < today;
            const nextStatus: CaseTaskStatus = task.status === 'Completed' ? 'Open' : 'Completed';
            return el('tr', {},
              el('td', { className: overdue ? 'text-danger' : '' }, task.dueDate, overdue ? ' · OVERDUE' : ''),
              el('td', {}, task.priority),
              el('td', {}, el('strong', {}, task.title), task.notes ? el('div', { className: 'card-sub' }, task.notes) : null),
              el('td', {}, `${bundle.legalCase.caseNumber} · ${bundle.legalCase.primaryDefendantName}`),
              el('td', {}, task.status),
              el('td', {},
                el('button', {
                  className: 'btn btn-sm',
                  onClick: () => {
                    try {
                      repo.updateTask(bundle.legalCase.id, task.id, { status: nextStatus });
                    } catch (error) {
                      showToast(error instanceof Error ? error.message : String(error));
                    }
                  },
                }, task.status === 'Completed' ? 'Reopen' : 'Complete'),
                el('button', { className: 'btn btn-sm', onClick: () => onOpenCase(bundle.legalCase.id) }, 'Open case'),
              ),
            );
          }),
        ),
      ),
    ));
  };

  const unsubscribe = repo.subscribe('all', render);
  render();
  return unsubscribe;
}

function field(label: string, input: HTMLElement): HTMLElement {
  return el('div', { className: 'field' }, el('label', {}, label), input);
}
