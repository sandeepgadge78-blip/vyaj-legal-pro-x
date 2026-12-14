import { getFeatureFlags, setFeatureFlag } from '../core/feature-flags.js';
import {
  computeSnapshotFingerprint,
  createInitialBackupState,
  executeSmartDriveBackup,
  GoogleDriveRestTransport,
  isBackupDue,
  type DriveBackupState,
} from '../data/gdrive-smart-backup.js';
import type { LegalCaseRepository, LegalWorkspaceSnapshot } from '../data/legal-case-repo.js';
import { clearNode, el, showToast } from '../ui/dom-utils.js';

const BACKUP_STATE_KEY = 'vyaj_legal_gdrive_backup_state_v1';

export function loadDriveBackupState(): DriveBackupState {
  try {
    const raw = localStorage.getItem(BACKUP_STATE_KEY);
    if (raw) return { ...createInitialBackupState(), ...(JSON.parse(raw) as Partial<DriveBackupState>) };
  } catch {
    // ignore corrupted state
  }
  return createInitialBackupState();
}

export function saveDriveBackupState(state: DriveBackupState): void {
  localStorage.setItem(BACKUP_STATE_KEY, JSON.stringify(state));
}

export function renderLegalSettings(params: {
  container: HTMLElement;
  repo: LegalCaseRepository;
  onBack: () => void;
}): () => void {
  const { container, repo, onBack } = params;
  let backupState = loadDriveBackupState();
  let currentHash = 'Computing...';
  let accessToken = '';

  const refreshHash = async (): Promise<void> => {
    const fp = await computeSnapshotFingerprint(repo.exportSnapshot());
    currentHash = fp.sha256;
    render();
  };

  const render = (): void => {
    clearNode(container);
    const flags = getFeatureFlags();
    const due = isBackupDue(backupState);

    const tokenIn = el('input', {
      className: 'input', type: 'password', value: accessToken,
      placeholder: 'Paste Google Drive OAuth Access Token (drive.file scope)',
      onInput: (ev: Event) => { accessToken = (ev.target as HTMLInputElement).value; },
    });

    const intervalIn = el('input', {
      className: 'input', type: 'number', value: String(backupState.intervalDays),
      onChange: (ev: Event) => {
        backupState = { ...backupState, intervalDays: Math.max(1, Number((ev.target as HTMLInputElement).value || '7')) };
        saveDriveBackupState(backupState);
        render();
      },
    });

    const importFile = el('input', {
      type: 'file', accept: 'application/json,.json', style: 'display:none',
      onChange: async (ev: Event) => {
        const file = (ev.target as HTMLInputElement).files?.[0];
        if (!file) return;
        try {
          const snap = JSON.parse(await file.text()) as LegalWorkspaceSnapshot;
          if (snap.schemaVersion !== 1 || !snap.cases) throw new Error('Invalid backup file schema');
          repo.importSnapshot(snap);
          showToast('Workspace restored from verified backup JSON');
          void refreshHash();
        } catch (e) {
          showToast(e instanceof Error ? e.message : 'Restore failed');
        }
      },
    });

    container.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-header' },
          el('div', {},
            el('div', { className: 'card-title' }, '26. 7-Day Smart Auto Google Drive Backup & Settings'),
            el('div', { className: 'card-sub' }, 'Rust SHA-256 Change Detection: Same data = Skip | Changed = Upload -> Verify -> Delete Old'),
          ),
          el('button', { className: 'btn btn-sm', onClick: onBack }, 'Back'),
        ),
        el('div', { className: due ? 'alert alert-warn' : 'alert alert-info' },
          `Schedule Status: ${due ? 'Backup Due (7-day interval reached)' : 'Up to date'} | Last Status: ${backupState.lastStatus} | Last Sync: ${backupState.lastBackupAt ? new Date(backupState.lastBackupAt).toLocaleString('en-IN') : 'Never'}`,
        ),
        el('div', { className: 'kv-grid' },
          el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, 'Current Workspace SHA-256'), el('div', { className: 'kv-v' }, `${currentHash.slice(0, 16)}...`)),
          el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, 'Last Uploaded SHA-256'), el('div', { className: 'kv-v' }, backupState.lastBackupHash ? `${backupState.lastBackupHash.slice(0, 16)}...` : 'None')),
          el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, 'Data Changed?'), el('div', { className: 'kv-v' }, backupState.lastBackupHash === currentHash ? 'NO (Upload Will Skip)' : 'YES (Will Upload & Replace Old)')),
          el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, 'Drive File ID'), el('div', { className: 'kv-v' }, backupState.lastDriveFileId ?? 'None')),
        ),
        el('div', { className: 'form-grid' },
          el('div', { className: 'field' }, el('label', {}, 'Auto-Backup Interval (Days)'), intervalIn),
          el('div', { className: 'field' }, el('label', {}, 'Google Drive OAuth Token'), tokenIn),
        ),
        importFile,
        el('div', { className: 'row-actions' },
          el('button', {
            className: 'btn btn-primary btn-sm',
            onClick: async () => {
              if (!accessToken.trim()) { showToast('Enter Google Drive OAuth token first'); return; }
              try {
                const res = await executeSmartDriveBackup({
                  snapshot: repo.exportSnapshot(),
                  state: backupState,
                  transport: new GoogleDriveRestTransport(accessToken.trim()),
                  force: true,
                });
                backupState = res.state;
                saveDriveBackupState(backupState);
                if (res.status === 'skipped_unchanged') showToast('Data unchanged — Drive upload skipped (zero duplicate!)');
                else if (res.status === 'synced') showToast(`Uploaded & verified new backup${res.deletedOldFileId ? ' (old backup deleted)' : ''}`);
                else showToast(`Backup status: ${res.status}`);
                render();
              } catch (e) {
                showToast(e instanceof Error ? e.message : String(e));
              }
            },
          }, 'Run Smart Drive Backup Now'),
          el('button', {
            className: 'btn btn-success btn-sm',
            onClick: () => {
              const json = JSON.stringify(repo.exportSnapshot(), null, 2);
              const blob = new Blob([json], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const a = el('a', { href: url, download: `vyaj-legal-backup-${new Date().toISOString().slice(0, 10)}.json` });
              a.click();
              URL.revokeObjectURL(url);
              showToast('Local verified backup JSON downloaded');
            },
          }, 'Download Local Backup JSON'),
          el('button', { className: 'btn btn-sm', onClick: () => importFile.click() }, 'Restore Backup JSON'),
        ),
      ),
    );

    // Feature Flags & Kill Switches (Section 24)
    container.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-title' }, 'Feature Flags & Performance Isolation'),
        el('div', { className: 'row-actions' },
          ...(['ENABLE_PDF_OCR_WORKER', 'ENABLE_GDRIVE_7DAY_AUTO_BACKUP', 'ENABLE_HEARING_REMINDERS'] as const).map((flagKey) =>
            el('button', {
              className: flags[flagKey] ? 'btn btn-success btn-sm' : 'btn btn-sm',
              onClick: () => {
                setFeatureFlag(flagKey, !flags[flagKey]);
                showToast(`${flagKey} = ${!flags[flagKey]}`);
                render();
              },
            }, `${flagKey}: ${flags[flagKey] ? 'ON' : 'OFF'}`),
          ),
        ),
      ),
    );
  };

  void refreshHash();
  return () => {};
}
