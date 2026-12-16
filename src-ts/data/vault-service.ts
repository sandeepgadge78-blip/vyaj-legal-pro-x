import type { DocumentCategory, VaultDocumentMeta } from '../types/legal.js';
import {
  decryptDocumentEnvelope,
  derivePinKey,
  encryptDocumentEnvelope,
  generateMasterVaultKey,
  loadEncryptedBlob,
  saveEncryptedBlob,
} from './legal-document-vault.js';

const LEGACY_MVK_STORAGE_KEY = 'vyaj_legal_master_vault_key_jwk_v1';
const MVK_ENVELOPE_STORAGE_KEY = 'vyaj_legal_master_vault_key_envelope_v2';
export const ENCRYPTED_WORKSPACE_PREFIX = 'VYAJ-ENCRYPTED-1:';
const PBKDF2_ITERATIONS = 600_000;
let cachedMasterKey: CryptoKey | null = null;
const memoryFallbackBlobs = new Map<string, Uint8Array>();

interface MasterKeyEnvelope {
  version: 2;
  pinSalt: string;
  pinIv: string;
  pinWrappedKey: string;
  recoveryIv: string;
  recoveryWrappedKey: string;
}

interface PortableEncryptedBackup {
  format: 'vyaj-legal-encrypted-backup-v1';
  vaultKeyEnvelope: MasterKeyEnvelope;
  encryptedWorkspace: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function encodeWorkspaceData(plainText: string): Promise<string> {
  if (!cachedMasterKey) return plainText;
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const cipherText = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    cachedMasterKey,
    new TextEncoder().encode(plainText),
  );
  return `${ENCRYPTED_WORKSPACE_PREFIX}${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(cipherText))}`;
}

export async function decodeWorkspaceData(storedValue: string): Promise<string> {
  if (!storedValue.startsWith(ENCRYPTED_WORKSPACE_PREFIX)) return storedValue;
  if (!cachedMasterKey) throw new Error('Workspace is encrypted. Unlock the app before reading local case data.');
  const [iv, cipherText] = storedValue.slice(ENCRYPTED_WORKSPACE_PREFIX.length).split('.');
  if (!iv || !cipherText) throw new Error('Encrypted workspace data is malformed.');
  try {
    const plainText = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(base64ToBytes(iv)) },
      cachedMasterKey,
      toArrayBuffer(base64ToBytes(cipherText)),
    );
    return new TextDecoder().decode(plainText);
  } catch {
    throw new Error('Encrypted workspace could not be opened. Check the PIN or restore a verified backup.');
  }
}

export async function encodePortableBackup(plainWorkspace: string): Promise<string> {
  const envelope = getStoredEnvelope();
  if (!envelope || !cachedMasterKey) {
    throw new Error('Unlock the PIN-protected vault before creating an encrypted backup.');
  }
  const backup: PortableEncryptedBackup = {
    format: 'vyaj-legal-encrypted-backup-v1',
    vaultKeyEnvelope: envelope,
    encryptedWorkspace: await encodeWorkspaceData(plainWorkspace),
  };
  return JSON.stringify(backup);
}

export async function decodePortableBackup(
  raw: string,
  recoveryCode?: string,
  newPin?: string,
): Promise<{ plainWorkspace: string; recoveredVault: boolean; encrypted: boolean }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Backup file is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || !('format' in parsed) || parsed.format !== 'vyaj-legal-encrypted-backup-v1') {
    return { plainWorkspace: raw, recoveredVault: false, encrypted: false };
  }

  const backup = parsed as Partial<PortableEncryptedBackup>;
  const envelope = backup.vaultKeyEnvelope;
  if (
    !envelope ||
    envelope.version !== 2 ||
    !envelope.pinSalt ||
    !envelope.pinIv ||
    !envelope.pinWrappedKey ||
    !envelope.recoveryIv ||
    !envelope.recoveryWrappedKey ||
    typeof backup.encryptedWorkspace !== 'string'
  ) {
    throw new Error('Encrypted backup is incomplete or unsupported.');
  }

  let recoveredVault = false;
  if (!cachedMasterKey) {
    if (getStoredEnvelope()) {
      throw new Error('Unlock this device with its current PIN before restoring another backup.');
    }
    if (!recoveryCode || !newPin) {
      throw new Error('Enter the backup recovery key and choose a new 8–12 digit PIN.');
    }
    if (typeof localStorage === 'undefined') {
      throw new Error('Secure browser storage is unavailable; encrypted backup restore cannot continue.');
    }
    localStorage.setItem(MVK_ENVELOPE_STORAGE_KEY, JSON.stringify(envelope));
    try {
      await recoverMasterVaultWithCode(recoveryCode, newPin);
    } catch (error) {
      localStorage.removeItem(MVK_ENVELOPE_STORAGE_KEY);
      throw error;
    }
    recoveredVault = true;
  }

  try {
    return {
      plainWorkspace: await decodeWorkspaceData(backup.encryptedWorkspace),
      recoveredVault,
      encrypted: true,
    };
  } catch (err) {
    if (recoveryCode && newPin && typeof localStorage !== 'undefined') {
      const prevEnv = localStorage.getItem(MVK_ENVELOPE_STORAGE_KEY);
      localStorage.setItem(MVK_ENVELOPE_STORAGE_KEY, JSON.stringify(envelope));
      try {
        await recoverMasterVaultWithCode(recoveryCode, newPin);
        return {
          plainWorkspace: await decodeWorkspaceData(backup.encryptedWorkspace),
          recoveredVault: true,
          encrypted: true,
        };
      } catch (recErr) {
        if (prevEnv === null) localStorage.removeItem(MVK_ENVELOPE_STORAGE_KEY);
        else localStorage.setItem(MVK_ENVELOPE_STORAGE_KEY, prevEnv);
        throw recErr;
      }
    }
    throw err;
  }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function getStoredEnvelope(): MasterKeyEnvelope | null {
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem(MVK_ENVELOPE_STORAGE_KEY);
  if (!raw) return null;
  let value: Partial<MasterKeyEnvelope>;
  try {
    value = JSON.parse(raw) as Partial<MasterKeyEnvelope>;
  } catch {
    throw new Error('Vault key envelope is corrupted. Restore from the saved recovery key or backup.');
  }
  if (
    value.version !== 2 ||
    !value.pinSalt ||
    !value.pinIv ||
    !value.pinWrappedKey ||
    !value.recoveryIv ||
    !value.recoveryWrappedKey
  ) {
    throw new Error('Vault key envelope is invalid. Restore from the saved recovery key or backup.');
  }
  return value as MasterKeyEnvelope;
}

function getLegacyMasterKey(): Promise<CryptoKey | null> {
  if (typeof localStorage === 'undefined') return Promise.resolve(null);
  const raw = localStorage.getItem(LEGACY_MVK_STORAGE_KEY);
  if (!raw) return Promise.resolve(null);
  return globalThis.crypto.subtle.importKey(
    'jwk',
    JSON.parse(raw) as JsonWebKey,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt', 'wrapKey', 'unwrapKey'],
  );
}

function makeRecoveryCode(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function recoveryKeyFromCode(code: string): Promise<CryptoKey> {
  const normalized = code.trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]{43}$/.test(normalized)) {
    throw new Error('Recovery key format is invalid.');
  }
  return globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(base64ToBytes(`${normalized}=`)),
    { name: 'AES-GCM' },
    false,
    ['wrapKey', 'unwrapKey'],
  );
}

async function wrapMasterKey(masterKey: CryptoKey, wrappingKey: CryptoKey): Promise<{ iv: string; wrapped: string }> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await globalThis.crypto.subtle.wrapKey(
    'raw',
    masterKey,
    wrappingKey,
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
  );
  return { iv: bytesToBase64(iv), wrapped: bytesToBase64(new Uint8Array(wrapped)) };
}

async function unwrapMasterKey(wrapped: string, iv: string, wrappingKey: CryptoKey): Promise<CryptoKey> {
  return globalThis.crypto.subtle.unwrapKey(
    'raw',
    toArrayBuffer(base64ToBytes(wrapped)),
    wrappingKey,
    { name: 'AES-GCM', iv: toArrayBuffer(base64ToBytes(iv)) },
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt', 'wrapKey', 'unwrapKey'],
  );
}

async function persistEnvelope(envelope: MasterKeyEnvelope): Promise<void> {
  if (typeof localStorage === 'undefined') {
    throw new Error('Secure vault storage is unavailable in this browser. No document was saved.');
  }
  const previous = localStorage.getItem(MVK_ENVELOPE_STORAGE_KEY);
  try {
    localStorage.setItem(MVK_ENVELOPE_STORAGE_KEY, JSON.stringify(envelope));
    const stored = getStoredEnvelope();
    if (!stored || stored.pinWrappedKey !== envelope.pinWrappedKey) {
      throw new Error('Vault key could not be verified after saving.');
    }
  } catch (error) {
    if (previous === null) localStorage.removeItem(MVK_ENVELOPE_STORAGE_KEY);
    else localStorage.setItem(MVK_ENVELOPE_STORAGE_KEY, previous);
    throw new Error(`Could not securely save the vault key: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function lockMasterVault(): void {
  cachedMasterKey = null;
}

export function clearVaultProtectionForEmptyVault(): void {
  if (typeof localStorage === 'undefined') throw new Error('Vault storage is unavailable.');
  if (localStorage.getItem(LEGACY_MVK_STORAGE_KEY)) {
    throw new Error('Legacy vault key is still present; migrate and verify documents first.');
  }
  localStorage.removeItem(MVK_ENVELOPE_STORAGE_KEY);
  cachedMasterKey = null;
}

export function isVaultProtectionConfigured(): boolean {
  return getStoredEnvelope() !== null;
}

export function isVaultUnlocked(): boolean {
  return cachedMasterKey !== null;
}

export async function setMasterVaultPin(pin: string, previousPin?: string): Promise<string | null> {
  if (typeof localStorage === 'undefined') {
    throw new Error('Secure vault storage is unavailable in this browser.');
  }

  const existing = getStoredEnvelope();
  let masterKey: CryptoKey;
  let recoveryCode: string | null = null;
  let recoveryWrap: { iv: string; wrapped: string };

  if (existing) {
    if (!previousPin) throw new Error('Enter the current PIN before changing vault protection.');
    const previousPinKey = await derivePinKey(previousPin, base64ToBytes(existing.pinSalt), PBKDF2_ITERATIONS);
    masterKey = await unwrapMasterKey(existing.pinWrappedKey, existing.pinIv, previousPinKey);
    recoveryWrap = { iv: existing.recoveryIv, wrapped: existing.recoveryWrappedKey };
  } else {
    masterKey = (await getLegacyMasterKey()) ?? await generateMasterVaultKey();
    recoveryCode = makeRecoveryCode();
    recoveryWrap = await wrapMasterKey(masterKey, await recoveryKeyFromCode(recoveryCode));
  }

  const pinSalt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const pinWrap = await wrapMasterKey(masterKey, await derivePinKey(pin, pinSalt, PBKDF2_ITERATIONS));
  const envelope: MasterKeyEnvelope = {
    version: 2,
    pinSalt: bytesToBase64(pinSalt),
    pinIv: pinWrap.iv,
    pinWrappedKey: pinWrap.wrapped,
    recoveryIv: recoveryWrap.iv,
    recoveryWrappedKey: recoveryWrap.wrapped,
  };
  await persistEnvelope(envelope);
  localStorage.removeItem(LEGACY_MVK_STORAGE_KEY);
  cachedMasterKey = masterKey;
  return recoveryCode;
}

export async function unlockMasterVaultWithPin(pin: string): Promise<string | null> {
  const envelope = getStoredEnvelope();
  if (envelope) {
    const pinKey = await derivePinKey(pin, base64ToBytes(envelope.pinSalt), PBKDF2_ITERATIONS);
    cachedMasterKey = await unwrapMasterKey(envelope.pinWrappedKey, envelope.pinIv, pinKey);
    return null;
  }

  const legacyKey = await getLegacyMasterKey();
  if (!legacyKey) {
    return await setMasterVaultPin(pin);
  }

  const recoveryCode = await setMasterVaultPin(pin);
  return recoveryCode;
}

export async function recoverMasterVaultWithCode(recoveryCode: string, newPin: string): Promise<void> {
  const envelope = getStoredEnvelope();
  if (!envelope) throw new Error('No protected vault key is available to recover.');
  const recoveryKey = await recoveryKeyFromCode(recoveryCode);
  const masterKey = await unwrapMasterKey(envelope.recoveryWrappedKey, envelope.recoveryIv, recoveryKey);
  const pinSalt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const pinWrap = await wrapMasterKey(masterKey, await derivePinKey(newPin, pinSalt, PBKDF2_ITERATIONS));
  await persistEnvelope({
    ...envelope,
    pinSalt: bytesToBase64(pinSalt),
    pinIv: pinWrap.iv,
    pinWrappedKey: pinWrap.wrapped,
  });
  cachedMasterKey = masterKey;
}

export async function rotateMasterVaultRecoveryCode(pin: string): Promise<string> {
  const envelope = getStoredEnvelope();
  if (!envelope) throw new Error('Set an app PIN to protect the document vault first.');
  const pinKey = await derivePinKey(pin, base64ToBytes(envelope.pinSalt), PBKDF2_ITERATIONS);
  const masterKey = await unwrapMasterKey(envelope.pinWrappedKey, envelope.pinIv, pinKey);
  const recoveryCode = makeRecoveryCode();
  const recoveryWrap = await wrapMasterKey(masterKey, await recoveryKeyFromCode(recoveryCode));
  await persistEnvelope({
    ...envelope,
    recoveryIv: recoveryWrap.iv,
    recoveryWrappedKey: recoveryWrap.wrapped,
  });
  cachedMasterKey = masterKey;
  return recoveryCode;
}

async function getMasterKeyForDocumentOperation(): Promise<CryptoKey> {
  if (cachedMasterKey) return cachedMasterKey;
  if (getStoredEnvelope()) {
    throw new Error('Vault is locked. Unlock the app with its PIN before opening or adding documents.');
  }
  if (await getLegacyMasterKey()) {
    throw new Error('Existing vault needs protection. Set an app PIN in Settings before opening or adding documents.');
  }
  throw new Error('Set an app PIN in Settings before opening or adding documents to enable protected vault storage.');
}

export async function storeEncryptedVaultFile(params: {
  caseId: string;
  docId: string;
  category: DocumentCategory;
  fileName: string;
  mimeType: string;
  plainBytes: Uint8Array;
  existingDocs: VaultDocumentMeta[];
  documentDate?: string;
  documentNumber?: string;
  exhibitNumber?: string;
  supersedesDocId?: string;
}): Promise<VaultDocumentMeta> {
  const masterKey = await getMasterKeyForDocumentOperation();
  const seenHashes = new Set(params.existingDocs.map((d) => d.sha256));
  const prevVersion = params.existingDocs
    .filter((d) => d.category === params.category)
    .reduce((max, d) => Math.max(max, d.version), 0);

  const { meta, cipherBytes } = await encryptDocumentEnvelope({
    caseId: params.caseId,
    docId: params.docId,
    category: params.category,
    fileName: params.fileName,
    mimeType: params.mimeType || 'application/pdf',
    plainBytes: params.plainBytes,
    masterKey,
    existingSha256Set: seenHashes,
    version: prevVersion + 1,
    supersedesDocId: params.supersedesDocId,
  });

  const blobKey = `${meta.caseId}_${meta.id}`;
  if (typeof indexedDB !== 'undefined' || (typeof navigator !== 'undefined' && navigator.storage && 'getDirectory' in navigator.storage)) {
    meta.storageBackend = await saveEncryptedBlob(blobKey, cipherBytes);
  } else {
    memoryFallbackBlobs.set(blobKey, cipherBytes);
    meta.storageBackend = 'indexeddb';
  }

  meta.documentDate = params.documentDate;
  meta.documentNumber = params.documentNumber;
  meta.exhibitNumber = params.exhibitNumber;
  return meta;
}

export async function readDecryptedVaultFile(meta: VaultDocumentMeta): Promise<Uint8Array> {
  const masterKey = await getMasterKeyForDocumentOperation();
  let cipherBytes: Uint8Array | null = null;

  const blobKey = `${meta.caseId}_${meta.id}`;
  if (typeof indexedDB !== 'undefined' || (typeof navigator !== 'undefined' && navigator.storage && 'getDirectory' in navigator.storage)) {
    const alt = meta.storageBackend === 'opfs' ? 'indexeddb' : 'opfs';
    cipherBytes =
      (await loadEncryptedBlob(blobKey, meta.storageBackend)) ??
      (await loadEncryptedBlob(blobKey, alt)) ??
      (await loadEncryptedBlob(meta.sha256, meta.storageBackend)) ??
      (await loadEncryptedBlob(meta.sha256, alt));
  } else {
    cipherBytes = memoryFallbackBlobs.get(blobKey) ?? memoryFallbackBlobs.get(meta.sha256) ?? null;
  }

  if (!cipherBytes) {
    throw new Error(`Encrypted file not found on this device (${meta.fileName}).`);
  }
  return decryptDocumentEnvelope(meta, cipherBytes, masterKey);
}

export async function openVaultDocumentAction(
  meta: VaultDocumentMeta,
  mode: 'view' | 'download' | 'print',
): Promise<void> {
  const plainBytes = await readDecryptedVaultFile(meta);
  const cleanBuf = plainBytes.buffer.slice(
    plainBytes.byteOffset,
    plainBytes.byteOffset + plainBytes.byteLength,
  ) as ArrayBuffer;
  const blob = new Blob([cleanBuf], { type: meta.mimeType || 'application/pdf' });
  const url = URL.createObjectURL(blob);

  if (mode === 'download') {
    const a = document.createElement('a');
    a.href = url;
    a.download = meta.fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return;
  }

  const win = mode === 'print'
    ? window.open(url, '_blank')
    : window.open(url, '_blank', 'noopener,noreferrer');
  if (mode === 'print' && win) {
    win.addEventListener('load', () => {
      try { win.print(); } catch { /* ignore */ }
    });
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
