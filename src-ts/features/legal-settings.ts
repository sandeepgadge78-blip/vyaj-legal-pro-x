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
import {
  clearVaultProtectionForEmptyVault,
  decodePortableBackup,
  encodePortableBackup,
  isVaultProtectionConfigured,
  rotateMasterVaultRecoveryCode,
  setMasterVaultPin,
} from '../data/vault-service.js';
import type { LegalCaseRepository, LegalWorkspaceSnapshot } from '../data/legal-case-repo.js';
import {
  isEcourtsConfigured,
  loadEcourtsConfig,
  saveEcourtsConfig,
  testEcourtsProxyHealth,
} from '../data/ecourts-sync-service.js';
import type { EcourtsProviderId } from '../types/legal.js';
import { clearNode, el, showToast } from '../ui/dom-utils.js';

const BACKUP_STATE_KEY = 'vyaj_legal_gdrive_backup_state_v1';

export function loadDriveBackupState(): DriveBackupState {
  try {
    const raw = localStorage.getItem(BACKUP_STATE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<DriveBackupState>;
      return {
        ...createInitialBackupState(),
        ...saved,
        backupFormatVersion: saved.backupFormatVersion === 2 ? 2 : 1,
      };
    }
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
  onVaultProtectionChanged?: () => Promise<void>;
}): () => void {
  const { container, repo, onBack, onPinStateChanged, onLockNow, onVaultProtectionChanged } = params;
  let backupState = loadDriveBackupState();
  let currentHash = 'Computing...';
  let accessToken = '';
  let fbConfig = loadSavedFirebaseConfig();
  let fbUser: FirebaseAuthUserInfo | null = null;
  let fbStatusText = fbConfig ? `Connected to project: ${fbConfig.projectId}` : 'Not configured (Local Offline Mode)';
  let syncBusy = false;
  let recoveryCode: string | null = null;
  let ecourtsConfig = loadEcourtsConfig();
  let ecourtsTestStatus = '';
  let disposed = false;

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
    if (!disposed) render();
  };

  const render = (): void => {
    clearNode(container);
    const due = isBackupDue(backupState);
    const pinRec = loadPinRecord();
    const vaultProtected = isVaultProtectionConfigured();
    const snapshot = repo.exportSnapshot();
    const hasWorkspaceData = repo.listCases().length > 0 || Object.keys(snapshot.drafts).length > 0;
    const syncMeta = loadCloudSyncMeta();

    const oldPinIn = el('input', { className: 'input', type: 'password', inputmode: 'numeric', maxlength: '12', placeholder: 'Current PIN' });
    const newPinIn = el('input', { className: 'input', type: 'password', inputmode: 'numeric', maxlength: '12', placeholder: 'New 8–12 digit PIN' });
    const confirmPinIn = el('input', { className: 'input', type: 'password', inputmode: 'numeric', maxlength: '12', placeholder: 'Confirm PIN' });
    const autoLockIn = el('input', { className: 'input', type: 'number', value: String(pinRec?.autoLockMinutes ?? 5) });

    container.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-header' },
          el('div', {},
            el('div', { className: 'card-title' }, 'App PIN & Encrypted Vault'),
            el('div', { className: 'card-sub' }, 'Vault key: PBKDF2-SHA256 (600,000 rounds) + AES-GCM · 5-attempt lockout · idle auto-lock'),
          ),
          el('div', { style: 'display:flex;gap:6px;' },
            el('span', { className: pinRec?.enabled ? 'badge badge-success' : 'badge badge-warn' }, pinRec?.enabled ? 'PIN ACTIVE' : 'PIN OFF'),
            el('button', { className: 'btn btn-sm', onClick: onBack }, 'Back'),
          ),
        ),
        el('div', { className: 'form-grid' },
          pinRec?.enabled ? el('div', { className: 'field' }, el('label', {}, 'Current PIN'), oldPinIn) : null,
          el('div', { className: 'field' }, el('label', {}, pinRec?.enabled ? 'New PIN (8–12 digits)' : 'Set PIN (8–12 digits)'), newPinIn),
          el('div', { className: 'field' }, el('label', {}, 'Confirm PIN'), confirmPinIn),
          el('div', { className: 'field' }, el('label', {}, 'Idle Auto-Lock (Minutes)'), autoLockIn),
        ),
        el('div', { className: 'row-actions' },
          el('button', {
            className: 'btn btn-primary btn-sm',
            onClick: async () => {
              if (pinRec?.enabled) {
                const check = await verifyPinAttempt(pinRec, oldPinIn.value);
                savePinRecord(check.updatedRecord);
                if (!check.ok) { showToast(check.reason ?? 'Current PIN incorrect'); return; }
              }
              const fmtErr = validatePinFormat(newPinIn.value);
              if (fmtErr) { showToast(fmtErr); return; }
              if (newPinIn.value !== confirmPinIn.value) { showToast('PIN and Confirm PIN do not match'); return; }
              try {
                const nextRec = await createPinRecord(newPinIn.value, Number(autoLockIn.value || '5'));
                recoveryCode = await setMasterVaultPin(newPinIn.value.trim(), pinRec?.enabled ? oldPinIn.value.trim() : undefined);
                savePinRecord(nextRec);
                await onVaultProtectionChanged?.();
                onPinStateChanged?.();
                showToast(recoveryCode ? 'PIN saved. Save the one-time vault recovery key below.' : 'PIN and vault protection updated.');
                render();
              } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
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
              savePinRecord(check.updatedRecord);
              if (!check.ok) { showToast(check.reason ?? 'Enter Current PIN to disable'); return; }
              if (vaultProtected && hasWorkspaceData) {
                showToast('PIN cannot be disabled while protected case data exists. Export your data first, or change the PIN instead.');
                return;
              }
              if (vaultProtected) clearVaultProtectionForEmptyVault();
              savePinRecord(null);
              await onVaultProtectionChanged?.();
              onPinStateChanged?.();
              showToast('App PIN disabled');
              render();
            },
          }, 'Disable PIN') : null,
          pinRec?.enabled && vaultProtected ? el('button', {
            className: 'btn btn-sm',
            onClick: async () => {
              try {
                const check = await verifyPinAttempt(pinRec, oldPinIn.value);
                savePinRecord(check.updatedRecord);
                if (!check.ok) throw new Error(check.reason ?? 'Enter the current PIN.');
                recoveryCode = await rotateMasterVaultRecoveryCode(oldPinIn.value.trim());
                render();
                showToast('New recovery key created. The previous recovery key no longer works.');
              } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
            },
          }, 'Create New Recovery Key') : null,
        ),
        !vaultProtected
          ? el('div', { className: 'alert alert-warn' }, 'Document vault is not yet PIN-protected. Enable an app PIN before adding or opening vault documents.')
          : null,
        recoveryCode
          ? el('div', { className: 'alert alert-warn', style: 'margin-top:12px;' },
            el('strong', {}, 'One-time vault recovery key — save it securely now:'),
            el('pre', { style: 'white-space:pre-wrap;overflow-wrap:anywhere;user-select:all;margin:8px 0;' }, recoveryCode),
            el('button', {
              className: 'btn btn-sm',
              onClick: () => { recoveryCode = null; render(); },
            }, 'I saved this recovery key'),
          )
          : null,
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

    const recoveryCodeIn = el('input', {
      className: 'input', type: 'password', autocomplete: 'off',
      placeholder: 'Recovery key (new-device restore only)',
    });
    const restorePinIn = el('input', {
      className: 'input', type: 'password', inputmode: 'numeric', autocomplete: 'new-password',
      placeholder: 'New 8–12 digit PIN (new-device restore only)',
    });
    const importFile = el('input', {
      type: 'file', accept: 'application/json,.json,.enc,.json.enc', style: 'display:none',
      onChange: async (ev: Event) => {
        const file = (ev.target as HTMLInputElement).files?.[0];
        if (!file) return;
        try {
          if (recoveryCodeIn.value.trim()) {
            const pinError = validatePinFormat(restorePinIn.value);
            if (pinError) throw new Error(pinError);
          }
          const decoded = await decodePortableBackup(
            await file.text(),
            recoveryCodeIn.value.trim() || undefined,
            restorePinIn.value.trim() || undefined,
          );
          if (decoded.recoveredVault) {
            const recoveredPin = await createPinRecord(restorePinIn.value.trim());
            savePinRecord(recoveredPin);
            onPinStateChanged?.();
          }
          const snap = JSON.parse(decoded.plainWorkspace) as LegalWorkspaceSnapshot;
          if (snap.schemaVersion !== 1 || !snap.cases) throw new Error('Invalid backup file schema');
          repo.importSnapshot(snap);
          await onVaultProtectionChanged?.();
          showToast(decoded.encrypted
            ? 'Workspace restored from encrypted backup.'
            : 'Legacy plaintext backup restored and encrypted locally.');
          void refreshAsyncState();
        } catch (e) {
          showToast(e instanceof Error ? e.message : 'Restore failed');
        }
      },
    });

    container.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-title' }, '26. 7-Day Smart Google Drive Backup & Local Restore'),
        el('div', { className: 'card-sub' }, 'Manual upload with encrypted payload, SHA-256 change detection, verification, and safe old-backup replacement.'),
        el('div', { className: 'alert alert-info' }, 'New backups are encrypted using the PIN-protected vault key. Keep the recovery key safe; older plain JSON backups remain unencrypted.'),
        el('div', { className: due ? 'alert alert-warn' : 'alert alert-info', style: 'margin-top:8px;' },
          `Schedule Status: ${due ? 'Backup Due (7-day interval reached)' : 'Up to date'} | Last Status: ${backupState.lastStatus} | Last Sync: ${backupState.lastBackupAt ? new Date(backupState.lastBackupAt).toLocaleString('en-IN') : 'Never'}`,
        ),
        el('div', { className: 'kv-grid' },
          el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, 'Current Workspace SHA-256'), el('div', { className: 'kv-v' }, `${currentHash.slice(0, 16)}...`)),
          el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, 'Last Uploaded SHA-256'), el('div', { className: 'kv-v' }, backupState.lastBackupHash ? `${backupState.lastBackupHash.slice(0, 16)}...` : 'None')),
          el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, 'Data Changed?'), el('div', { className: 'kv-v' }, backupState.backupFormatVersion === 2 && backupState.lastBackupHash === currentHash ? 'NO (Upload Will Skip)' : 'YES (Will Upload & Replace Old)')),
          el('div', { className: 'kv-item' }, el('div', { className: 'kv-k' }, 'Drive File ID'), el('div', { className: 'kv-v' }, backupState.lastDriveFileId ?? 'None')),
        ),
        el('div', { className: 'form-grid' },
          el('div', { className: 'field' }, el('label', {}, 'Backup Due Interval (Days)'), intervalIn),
          el('div', { className: 'field' }, el('label', {}, 'Google Drive OAuth Token'), tokenIn),
          el('div', { className: 'field' }, el('label', {}, 'Recovery key (new-device restore)'), recoveryCodeIn),
          el('div', { className: 'field' }, el('label', {}, 'New PIN (new-device restore)'), restorePinIn),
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
                  encodePayload: async (snapshot) => new TextEncoder().encode(
                    await encodePortableBackup(JSON.stringify(snapshot)),
                  ),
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
            onClick: async () => {
              try {
                const json = await encodePortableBackup(JSON.stringify(repo.exportSnapshot()));
                const blob = new Blob([json], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = el('a', { href: url, download: `vyaj-legal-backup-${new Date().toISOString().slice(0, 10)}.json` });
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 5000);
                showToast('Encrypted local backup downloaded.');
              } catch (e) { showToast(e instanceof Error ? e.message : String(e)); }
            },
          }, 'Download Local Backup JSON'),
          el('button', { className: 'btn btn-sm', onClick: () => importFile.click() }, 'Restore Backup JSON'),
        ),
      ),
    );


    // Verified eCourts Live API Sync Card
    const ecProviderSel = el('select', { className: 'select' },
      el('option', { value: 'ecourtsindia', selected: ecourtsConfig.provider === 'ecourtsindia' }, 'eCourtsIndia Partner API (ecourtsindia.com)'),
      el('option', { value: 'kleopatra', selected: ecourtsConfig.provider === 'kleopatra' }, 'Kleopatra E-Courts API (court-api.kleopatra.io)'),
      el('option', { value: 'custom', selected: ecourtsConfig.provider === 'custom' }, 'Custom eCourts Backend Proxy'),
    ) as HTMLSelectElement;
    const ecProxyUrlIn = el('input', {
      className: 'input',
      type: 'url',
      value: ecourtsConfig.proxyUrl,
      placeholder: 'https://vyaj-ecourts-proxy.<you>.workers.dev',
    }) as HTMLInputElement;
    const ecProxyTokenIn = el('input', {
      className: 'input',
      type: 'password',
      value: ecourtsConfig.proxyAuthToken ?? '',
      placeholder: 'Optional X-Proxy-Token secret',
    }) as HTMLInputElement;
    const ecApiKeyIn = el('input', {
      className: 'input',
      type: 'password',
      value: ecourtsConfig.apiKey ?? '',
      placeholder: 'Optional (leave blank if set as Worker secret)',
    }) as HTMLInputElement;
    const ecLiveRefreshCb = el('input', {
      type: 'checkbox',
      checked: Boolean(ecourtsConfig.autoRefreshLive),
    }) as HTMLInputElement;

    const ecConfigured = isEcourtsConfigured(ecourtsConfig);
    container.appendChild(
      el('div', { className: 'card' },
        el('div', { className: 'card-header' },
          el('div', {},
            el('div', { className: 'card-title' }, 'Verified eCourts Live API Sync'),
            el('div', { className: 'card-sub' }, '1-click live Next Hearing Date, Case Stage, Judge & Orders sync via secure Cloudflare Worker proxy'),
          ),
          el('span', { className: ecConfigured ? 'badge badge-success' : 'badge badge-warn' },
            ecConfigured ? `READY (${ecourtsConfig.provider})` : 'NOT CONFIGURED',
          ),
        ),
        ecourtsTestStatus
          ? el('div', { className: ecourtsTestStatus.startsWith('Connected') ? 'alert alert-info' : 'alert alert-warn', style: 'margin-bottom:8px;' }, ecourtsTestStatus)
          : null,
        el('div', { className: 'form-grid' },
          el('div', { className: 'field' }, el('label', {}, 'eCourts API Provider'), ecProviderSel),
          el('div', { className: 'field' }, el('label', {}, 'Backend Proxy URL'), ecProxyUrlIn),
          el('div', { className: 'field' }, el('label', {}, 'Proxy Auth Token (Optional)'), ecProxyTokenIn),
          el('div', { className: 'field' }, el('label', {}, 'API Key (Optional if stored on Worker)'), ecApiKeyIn),
        ),
        el('label', { style: 'display:flex;align-items:center;gap:6px;margin-top:8px;font-size:13px;' },
          ecLiveRefreshCb,
          'Trigger live court refresh before reading (eCourtsIndia)',
        ),
        el('div', { className: 'row-actions', style: 'margin-top:10px;' },
          el('button', {
            className: 'btn btn-primary btn-sm',
            onClick: () => {
              ecourtsConfig = {
                provider: ecProviderSel.value as EcourtsProviderId,
                proxyUrl: ecProxyUrlIn.value.trim(),
                proxyAuthToken: ecProxyTokenIn.value.trim(),
                apiKey: ecApiKeyIn.value.trim(),
                autoRefreshLive: ecLiveRefreshCb.checked,
              };
              saveEcourtsConfig(ecourtsConfig);
              ecourtsTestStatus = '';
              showToast('eCourts Live Sync configuration saved on this device.');
              render();
            },
          }, 'Save eCourts Config'),
          el('button', {
            className: 'btn btn-sm',
            onClick: async () => {
              ecourtsConfig = {
                provider: ecProviderSel.value as EcourtsProviderId,
                proxyUrl: ecProxyUrlIn.value.trim(),
                proxyAuthToken: ecProxyTokenIn.value.trim(),
                apiKey: ecApiKeyIn.value.trim(),
                autoRefreshLive: ecLiveRefreshCb.checked,
              };
              saveEcourtsConfig(ecourtsConfig);
              ecourtsTestStatus = 'Testing proxy connection...';
              render();
              const res = await testEcourtsProxyHealth(ecourtsConfig);
              ecourtsTestStatus = res.message;
              showToast(res.ok ? `Proxy OK: ${res.message}` : res.message);
              if (!disposed) render();
            },
          }, 'Test Proxy Connection'),
        ),
      ),
    );
  };

  void refreshAsyncState();
  return () => { disposed = true; };
}
