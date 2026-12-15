import type { DocumentCategory, VaultDocumentMeta } from '../types/legal.js';
import { sha256Hex } from '../core/wasm-bridge.js';

const IDB_NAME = 'vyaj_legal_pro_x_vault';
const IDB_STORE = 'encrypted_blobs';
const PBKDF2_ITERATIONS = 210_000;

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] ?? 0);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
    return navigator.storage.persist();
  }
  return false;
}

/**
 * Generates a 256-bit Master Vault Key (MVK) for envelope encryption.
 * Changing user PIN only re-wraps MVK, never requiring re-encryption of stored PDFs.
 */
export async function generateMasterVaultKey(): Promise<CryptoKey> {
  return globalThis.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt', 'wrapKey', 'unwrapKey'],
  );
}

export async function derivePinKey(
  pinOrPassphrase: string,
  salt: Uint8Array,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<CryptoKey> {
  const enc = new TextEncoder().encode(pinOrPassphrase);
  const baseKey = await globalThis.crypto.subtle.importKey('raw', enc, 'PBKDF2', false, ['deriveKey']);
  return globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey'],
  );
}

export async function encryptDocumentEnvelope(params: {
  caseId: string;
  docId: string;
  category: DocumentCategory;
  fileName: string;
  mimeType: string;
  plainBytes: Uint8Array;
  masterKey: CryptoKey;
  existingSha256Set?: Set<string>;
  version?: number;
  supersedesDocId?: string;
}): Promise<{ meta: VaultDocumentMeta; cipherBytes: Uint8Array }> {
  const hash = await sha256Hex(params.plainBytes);
  if (params.existingSha256Set && params.existingSha256Set.has(hash)) {
    throw new Error(`Duplicate document blocked (SHA-256: ${hash.slice(0, 12)}...).`);
  }

  const dek = await globalThis.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  const fileIv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(fileIv) },
    dek,
    toArrayBuffer(params.plainBytes),
  );

  const wrapIv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const wrappedDekBuf = await globalThis.crypto.subtle.wrapKey(
    'raw',
    dek,
    params.masterKey,
    { name: 'AES-GCM', iv: toArrayBuffer(wrapIv) },
  );

  const meta: VaultDocumentMeta = {
    id: params.docId,
    caseId: params.caseId,
    category: params.category,
    fileName: params.fileName,
    mimeType: params.mimeType,
    byteSize: params.plainBytes.byteLength,
    sha256: hash,
    version: params.version ?? 1,
    supersedesDocId: params.supersedesDocId,
    storageBackend: 'indexeddb',
    ivBase64: toBase64(fileIv),
    wrappedDekBase64: toBase64(new Uint8Array(wrappedDekBuf)),
    wrappedDekIvBase64: toBase64(wrapIv),
    uploadedAt: Date.now(),
  };

  return { meta, cipherBytes: new Uint8Array(cipherBuf) };
}

export async function decryptDocumentEnvelope(
  meta: VaultDocumentMeta,
  cipherBytes: Uint8Array,
  masterKey: CryptoKey,
): Promise<Uint8Array> {
  const dek = await globalThis.crypto.subtle.unwrapKey(
    'raw',
    toArrayBuffer(fromBase64(meta.wrappedDekBase64)),
    masterKey,
    { name: 'AES-GCM', iv: toArrayBuffer(fromBase64(meta.wrappedDekIvBase64)) },
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );

  const plainBuf = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(fromBase64(meta.ivBase64)) },
    dek,
    toArrayBuffer(cipherBytes),
  );
  const plainBytes = new Uint8Array(plainBuf);
  const actualHash = await sha256Hex(plainBytes);
  if (actualHash !== meta.sha256) {
    throw new Error('Document integrity check failed: SHA-256 hash mismatch.');
  }
  return plainBytes;
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveEncryptedBlob(sha256Key: string, cipherBytes: Uint8Array): Promise<'opfs' | 'indexeddb'> {
  // Prefer OPFS for large scanned Court PDFs when supported
  if (typeof navigator !== 'undefined' && navigator.storage && 'getDirectory' in navigator.storage) {
    try {
      const root = await (navigator.storage as unknown as {
        getDirectory(): Promise<{
          getFileHandle(name: string, opts?: { create?: boolean }): Promise<{
            createWritable(): Promise<{ write(data: ArrayBuffer): Promise<void>; close(): Promise<void> }>;
          }>;
        }>;
      }).getDirectory();
      const handle = await root.getFileHandle(`${sha256Key}.enc`, { create: true });
      const writable = await handle.createWritable();
      await writable.write(toArrayBuffer(cipherBytes));
      await writable.close();
      return 'opfs';
    } catch {
      // Fallback to IndexedDB below
    }
  }
  const db = await openVaultDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(cipherBytes, sha256Key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return 'indexeddb';
}

export async function loadEncryptedBlob(sha256Key: string, backend: 'opfs' | 'indexeddb'): Promise<Uint8Array | null> {
  if (backend === 'opfs' && typeof navigator !== 'undefined' && navigator.storage && 'getDirectory' in navigator.storage) {
    try {
      const root = await (navigator.storage as unknown as {
        getDirectory(): Promise<{
          getFileHandle(name: string): Promise<{ getFile(): Promise<File> }>;
        }>;
      }).getDirectory();
      const handle = await root.getFileHandle(`${sha256Key}.enc`);
      const file = await handle.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      return null;
    }
  }
  const db = await openVaultDb();
  const data = await new Promise<Uint8Array | null>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(sha256Key);
    req.onsuccess = () => resolve((req.result as Uint8Array | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return data;
}
