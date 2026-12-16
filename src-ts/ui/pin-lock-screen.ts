import {
  createPinRecord,
  savePinRecord,
  verifyPinAttempt,
  type PinSecurityRecord,
} from '../core/pin-security.js';
import { recoverMasterVaultWithCode, unlockMasterVaultWithPin } from '../data/vault-service.js';
import { clearNode, el } from './dom-utils.js';

export function mountPinLockScreen(params: {
  root: HTMLElement;
  record: PinSecurityRecord;
  onUnlocked: (updatedRecord: PinSecurityRecord, pin: string) => void | Promise<void>;
}): void {
  const { root, onUnlocked } = params;
  let currentRecord = params.record;
  let errorMsg = '';
  let recoveryMode = false;
  let isBusy = false;

  const render = (): void => {
    clearNode(root);
    if (recoveryMode) {
      const recoveryInput = el('input', {
        className: 'input',
        type: 'password',
        autocomplete: 'off',
        placeholder: 'Paste your 43-character recovery key',
      });
      const newPinInput = el('input', {
        className: 'input',
        type: 'password',
        inputmode: 'numeric',
        maxlength: '12',
        autocomplete: 'new-password',
        placeholder: 'New 8–12 digit PIN',
      });
      const confirmPinInput = el('input', {
        className: 'input',
        type: 'password',
        inputmode: 'numeric',
        maxlength: '12',
        autocomplete: 'new-password',
        placeholder: 'Confirm new PIN',
      });

      const recover = async (): Promise<void> => {
        if (isBusy) return;
        isBusy = true;
        try {
          if (newPinInput.value !== confirmPinInput.value) {
            throw new Error('New PIN and confirmation do not match.');
          }
          const nextRecord = await createPinRecord(newPinInput.value, currentRecord.autoLockMinutes);
          await recoverMasterVaultWithCode(recoveryInput.value, newPinInput.value.trim());
          savePinRecord(nextRecord);
          await onUnlocked(nextRecord, newPinInput.value.trim());
        } catch (error) {
          errorMsg = error instanceof Error ? error.message : String(error);
          render();
        } finally {
          isBusy = false;
        }
      };

      const card = el('div', {
        className: 'card',
        style: 'max-width:420px;width:100%;margin:64px auto 0;padding:22px;text-align:center;',
      },
        el('div', { className: 'brand-title', style: 'font-size:18px;' }, 'Recover Vault Access'),
        el('div', { className: 'card-sub', style: 'margin:4px 0 16px;' }, 'Your recovery key is stored only by you. It does not reset or reveal your old PIN.'),
        recoveryInput,
        el('div', { style: 'height:8px;' }),
        newPinInput,
        el('div', { style: 'height:8px;' }),
        confirmPinInput,
        errorMsg ? el('div', { className: 'alert alert-danger', style: 'margin-top:10px;' }, errorMsg) : null,
        el('div', { className: 'row-actions', style: 'justify-content:center;margin-top:14px;' },
          el('button', { className: 'btn btn-primary', style: 'width:100%;', onClick: () => { void recover(); } }, 'Recover & Set New PIN'),
          el('button', { className: 'btn btn-sm', onClick: () => { recoveryMode = false; errorMsg = ''; render(); } }, 'Back to PIN'),
        ),
      );
      root.appendChild(el('div', { className: 'container' }, card));
      return;
    }

    const pinInput = el('input', {
      className: 'input',
      type: 'password',
      inputmode: 'numeric',
      autocomplete: 'off',
      placeholder: 'Enter app PIN',
      style: 'text-align:center;font-size:20px;letter-spacing:8px;padding:12px;',
    });

    const handleUnlock = async (): Promise<void> => {
      if (isBusy) return;
      isBusy = true;
      try {
        const res = await verifyPinAttempt(currentRecord, pinInput.value);
        currentRecord = res.updatedRecord;
        if (!res.ok) {
          savePinRecord(currentRecord);
          errorMsg = res.reason ?? 'Incorrect PIN';
          render();
          return;
        }
        const recoveryCode = await unlockMasterVaultWithPin(pinInput.value.trim());
        savePinRecord(currentRecord);
        if (recoveryCode) {
          clearNode(root);
          root.appendChild(el('div', { className: 'container' },
            el('div', { className: 'card', style: 'max-width:560px;margin:64px auto;padding:22px;' },
              el('div', { className: 'card-title' }, 'Save your vault recovery key'),
              el('div', { className: 'alert alert-warn' }, 'This key is shown once. Save it somewhere secure before continuing. Without it, a forgotten PIN can make encrypted PDFs unrecoverable.'),
              el('pre', { className: 'card', style: 'white-space:pre-wrap;overflow-wrap:anywhere;user-select:all;' }, recoveryCode),
              el('button', {
                className: 'btn btn-primary',
                onClick: async () => {
                  try {
                    await onUnlocked(currentRecord, pinInput.value.trim());
                  } catch (error) {
                    errorMsg = error instanceof Error ? error.message : String(error);
                    render();
                  }
                },
              }, 'I saved the recovery key'),
            ),
          ));
          return;
        }
        await onUnlocked(currentRecord, pinInput.value.trim());
      } catch (error) {
        errorMsg = error instanceof Error ? error.message : String(error);
        render();
      } finally {
        isBusy = false;
      }
    };

    pinInput.addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.key === 'Enter') void handleUnlock();
    });

    const card = el('div', {
      className: 'card',
      style: 'max-width:380px;width:100%;margin:64px auto 0;padding:22px;text-align:center;',
    },
      el('div', { className: 'brand-title', style: 'font-size:18px;' }, 'VYAJ LEGAL PRO X'),
      el('div', { className: 'card-sub', style: 'margin:4px 0 16px;' }, 'App Locked · PBKDF2-SHA256 Protected'),
      pinInput,
      errorMsg ? el('div', { className: 'alert alert-danger', style: 'margin-top:10px;' }, errorMsg) : null,
      el('div', { className: 'row-actions', style: 'justify-content:center;margin-top:14px;' },
        el('button', {
          className: 'btn btn-primary',
          style: 'width:100%;',
          onClick: () => { void handleUnlock(); },
        }, 'Unlock Vault & Cases'),
        el('button', {
          className: 'btn btn-sm',
          onClick: () => { recoveryMode = true; errorMsg = ''; render(); },
        }, 'Forgot PIN? Use recovery key'),
      ),
    );

    root.appendChild(el('div', { className: 'container' }, card));
    setTimeout(() => pinInput.focus(), 30);
  };

  render();
}
