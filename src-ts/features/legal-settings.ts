import { getFeatureFlags, setFeatureFlag } from '../core/feature-flags.js';
import {
  createPinRecord,
  loadPinRecord,
  savePinRecord,
  validatePinFormat,
  verifyPinAttempt,
} from '../core/pin-security.js';
import {
  getCurrentFirebaseUser,
  loadCloudSyncMeta,
  loadSavedFirebaseConfig,
  parseFirebaseWebConfig,
  runLiveFirestoreSync,
  saveFirebaseConfig,
  signInWithEmailFirebase,
  signInWithGoogleFirebase,
  signOutFirebase,
  type FirebaseAuthUserInfo,
} from '../data/firebase-sync.js';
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
  onPinStateChanged?: () => void;
  onLockNow?: () => void;
}): () => void {
  const { container, repo, onBack, onPinStateChanged, onLockNow } = params;
  let backupState = loadDriveBackupState();
  let currentHash = 'Computing...';
  let accessToken = '';
  let fbConfig = loadSavedFirebaseConfig();
  let fbUser: FirebaseAuthUserInfo | null = null;
  let fbStatusText = fbConfig ? `Connected to project: ${fbConfig.projectId}` : 'Not configured (Local Offline Mode)';
  let syncBusy = false;

  const refreshAsyncState = async (): Promise<void> => {
    const fp = await computeSnapshotFingerprint(repo.exportSnapshot());
    currentHash = fp.sha256;
    if (fbConfig) {
      try {
        fbUser = await getCurrentFirebaseUser(fbConfig);
      } catch {
        fbUser = null;
      }
    }
    render();
  };

  const render = (): void => {
    clearNode(container);
    const flags = getFeatureFlags();
    const due = isBackupDue(backupState);
    const pinRec = loadPinRecord();
    const syncMeta = loadCloudSyncMeta();

    const oldPinIn = el('input', { className: 'input', type: 'password', inputmode: 'numeric', placeholder: 'Current PIN' });
    const newPinIn = el('input', { className: 'input', type: 'password', inputmode: 'numeric', placeholder: 'New 4–8 digit PIN' });
    const confirmPinIn = el('input', { className: 'input', type: 'password', inputmode: 'numeric', placeholder: 'Confirm PIN' });
    const autoLockIn = el('input', { className: 'input', type: 'number', value: String(pinRec?.autoLockMinutes ?? 5) });

    container.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-header' },
          el('div', {},
            el('div', { className: 'card-title' }, 'Phase 6: App PIN Lock Security'),
            el('div', { className: 'card-sub' }, 'PBKDF2-SHA256 (2,10,000 rounds) · 5-Attempt Lockout · Idle Auto-Lock'),
          ),
          el('div', { style: 'display:flex;gap:6px;' },
            el('span', { className: pinRec?.enabled ? 'badge badge-success' : 'badge badge-warn' }, pinRec?.enabled ? 'PIN ACTIVE' : 'PIN OFF'),
            el('button', { className: 'btn btn-sm', onClick: onBack }, 'Back'),
          ),
        ),
        el('div', { className: 'form-grid' },
          pinRec?.enabled ? el('div', { className: 'field' }, el('label', {}, 'Current PIN'), oldPinIn) : null,
          el('div', { className: 'field' }, el('label', {}, pinRec?.enabled ? 'New PIN (4–8 digits)' : 'Set PIN (4–8 digits)'), newPinIn),
          el('div', { className: 'field' }, el('label', {}, 'Confirm PIN'), confirmPinIn),
          el('div', { className: 'field' }, el('label', {}, 'Idle Auto-Lock (Minutes)'), autoLockIn),
        ),
        el('div', { className: 'row-actions' },
          el('button', {
            className: 'btn btn-primary btn-sm',
            onClick: async () => {
              if (pinRec?.enabled) {
                const check = await verifyPinAttempt(pinRec, oldPinIn.value);
                if (!check.ok) { showToast(check.reason ?? 'Current PIN incorrect'); return; }
              }
              const fmtErr = validatePinFormat(newPinIn.value);
              if (fmtErr) { showToast(fmtErr); return; }
              if (newPinIn.value !== confirmPinIn.value) { showToast('PIN and Confirm PIN do not match'); return; }
              const nextRec = await createPinRecord(newPinIn.value, Number(autoLockIn.value || '5'));
              savePinRecord(nextRec);
              onPinStateChanged?.();
              showToast('App PIN saved & activated');
              render();
            },
          }, pinRec?.enabled ? 'Change PIN' : 'Enable App PIN'),
          pinRec?.enabled ? el('button', {
            className: 'btn btn-sm',
            onClick: () => { onLockNow?.(); },
          }, 'Lock App Now') : null,
          pinRec?.enabled ? el('button', {
            className: 'btn btn-danger btn-sm',
            onClick: async () => {
              const check = await verifyPinAttempt(pinRec, oldPinIn.value);
              if (!check.ok) { showToast(check.reason ?? 'Enter Current PIN to disable'); return; }
              savePinRecord(null);
              onPinStateChanged?.();
              showToast('App PIN disabled');
              render();
            },
          }, 'Disable PIN') : null,
        ),
      ),
    );

    const cfgArea = el('textarea', {
      className: 'input',
      rows: '4',
      placeholder: 'Paste Firebase Web Config JSON from your NEW Spark project:\n{"apiKey":"...","authDomain":"...","projectId":"..."}',
    }, fbConfig ? JSON.stringify(fbConfig, null, 2) : '');
    const emailIn = el('input', { className: 'input', type: 'email', placeholder: 'Email (optional if using Google Sign-In)' });
    const passIn = el('input', { className: 'input', type: 'password', placeholder: 'Password (min 6 chars)' });

    container.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-header' },
          el('div', {},
            el('div', { className: 'card-title' }, 'Firebase Auth & Real Firestore Cloud Sync (Spark Free)'),
            el('div', { className: 'card-sub' }, 'Two-way sync across all 17 subcollections · Append-only finance protected'),
          ),
          el('span', { className: fbUser ? 'badge badge-success' : 'badge' }, fbUser ? (fbUser.email ?? 'Signed In') : 'Offline Only'),
        ),
        el('div', { className: 'alert alert-info' },
          `${fbStatusText} | Last Cloud Sync: ${syncMeta.lastSyncedAt ? new Date(syncMeta.lastSyncedAt).toLocaleString('en-IN') : 'Never'} (${syncMeta.lastSummary})`,
        ),
        el('div', { className: 'field' }, el('label', {}, 'Firebase Web App Config (JSON)'), cfgArea),
        el('div', { className: 'row-actions' },
          el('button', {
            className: 'btn btn-sm',
            onClick: () => {
              try {
                const parsed = parseFirebaseWebConfig(cfgArea.value);
                saveFirebaseConfig(parsed);
                fbConfig = parsed;
                fbStatusText = `Connected to project: ${parsed.projectId}`;
                showToast(`Saved Firebase project: ${parsed.projectId}`);
                void refreshAsyncState();
              } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
            },
          }, 'Save Firebase Config'),
          fbConfig ? el('button', {
            className: 'btn btn-danger btn-sm',
            onClick: () => {
              saveFirebaseConfig(null);
              fbConfig = null;
              fbUser = null;
              fbStatusText = 'Not configured (Local Offline Mode)';
              showToast('Firebase config cleared');
              render();
            },
          }, 'Clear Config') : null,
        ),
        fbConfig ? el('div', { className: 'form-grid', style: 'margin-top:10px;' },
          el('div', { className: 'field' }, el('label', {}, 'Email'), emailIn),
          el('div', { className: 'field' }, el('label', {}, 'Password'), passIn),
        ) : null,
        fbConfig ? el('div', { className: 'row-actions' },
          !fbUser ? el('button', {
            className: 'btn btn-primary btn-sm',
            onClick: async () => {
              if (!fbConfig) return;
              try {
                fbUser = await signInWithGoogleFirebase(fbConfig);
                showToast(`Signed in as ${fbUser.email ?? fbUser.uid}`);
                render();
              } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
            },
          }, 'Sign In with Google') : null,
          !fbUser ? el('button', {
            className: 'btn btn-sm',
            onClick: async () => {
              if (!fbConfig || !emailIn.value.trim() || !passIn.value) { showToast('Enter Email & Password'); return; }
              try {
                fbUser = await signInWithEmailFirebase(fbConfig, emailIn.value, passIn.value, false);
                showToast(`Signed in as ${fbUser.email}`);
                render();
              } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
            },
          }, 'Email Sign In') : null,
          !fbUser ? el('button', {
            className: 'btn btn-sm',
            onClick: async () => {
              if (!fbConfig || !emailIn.value.trim() || passIn.value.length < 6) { showToast('Enter Email & 6+ char password'); return; }
              try {
                fbUser = await signInWithEmailFirebase(fbConfig, emailIn.value, passIn.value, true);
                showToast(`Account created & signed in: ${fbUser.email}`);
                render();
              } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
            },
          }, 'Create Account') : null,
          fbUser ? el('button', {
            className: 'btn btn-success btn-sm',
            disabled: syncBusy,
            onClick: async () => {
              if (!fbConfig || syncBusy) return;
              syncBusy = true;
              render();
              try {
                const rep = await runLiveFirestoreSync(fbConfig, repo);
                showToast(`Cloud Sync OK: ${rep.pushedCases} case(s), ${rep.pushedSubDocs} doc(s), pulled ${rep.pulledCases}`);
              } catch (e) {
                showToast(e instanceof Error ? e.message : String(e));
              } finally {
                syncBusy = false;
                render();
              }
            },
          }, syncBusy ? 'Syncing Cloud...' : 'Sync Now (Pull + Push Firestore)') : null,
          fbUser ? el('button', {
            className: 'btn btn-danger btn-sm',
            onClick: async () => {
              if (!fbConfig) return;
              await signOutFirebase(fbConfig);
              fbUser = null;
              showToast('Signed out from Firebase');
              render();
            },
          }, 'Sign Out') : null,
        ) : null,
      ),
    );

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
          void refreshAsyncState();
        } catch (e) {
          showToast(e instanceof Error ? e.message : 'Restore failed');
        }
      },
    });

    container.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-title' }, '26. 7-Day Smart Auto Google Drive Backup & Local Restore'),
        el('div', { className: 'card-sub' }, 'Rust SHA-256 Change Detection: Same data = Skip | Changed = Upload -> Verify -> Delete Old'),
        el('div', { className: due ? 'alert alert-warn' : 'alert alert-info', style: 'margin-top:8px;' },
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

  void refreshAsyncState();
  return () => {};
}
