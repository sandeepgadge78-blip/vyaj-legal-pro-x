import {
  savePinRecord,
  verifyPinAttempt,
  type PinSecurityRecord,
} from '../core/pin-security.js';
import { clearNode, el } from './dom-utils.js';

export function mountPinLockScreen(params: {
  root: HTMLElement;
  record: PinSecurityRecord;
  onUnlocked: (updatedRecord: PinSecurityRecord) => void;
}): void {
  const { root, onUnlocked } = params;
  let currentRecord = params.record;
  let errorMsg = '';

  const render = (): void => {
    clearNode(root);
    const pinInput = el('input', {
      className: 'input',
      type: 'password',
      inputmode: 'numeric',
      autocomplete: 'off',
      placeholder: 'Enter 4–8 digit PIN',
      style: 'text-align:center;font-size:20px;letter-spacing:8px;padding:12px;',
    });

    const handleUnlock = async (): Promise<void> => {
      const res = await verifyPinAttempt(currentRecord, pinInput.value);
      currentRecord = res.updatedRecord;
      savePinRecord(currentRecord);
      if (res.ok) {
        onUnlocked(currentRecord);
      } else {
        errorMsg = res.reason ?? 'Incorrect PIN';
        render();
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
      ),
    );

    root.appendChild(el('div', { className: 'container' }, card));
    setTimeout(() => pinInput.focus(), 30);
  };

  render();
}
