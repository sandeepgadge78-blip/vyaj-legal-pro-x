import type { DocumentCategory, VaultDocumentMeta } from '../types/legal.js';
import {
  decryptDocumentEnvelope,
  encryptDocumentEnvelope,
  generateMasterVaultKey,
  loadEncryptedBlob,
  saveEncryptedBlob,
} from './legal-document-vault.js';

const MVK_STORAGE_KEY = 'vyaj_legal_master_vault_key_jwk_v1';
let cachedMasterKey: CryptoKey | null = null;
const memoryFallbackBlobs = new Map<string, Uint8Array>();

async function getOrCreateMasterKey(): Promise<CryptoKey> {
  if (cachedMasterKey) return cachedMasterKey;

  if (typeof localStorage !== 'undefined') {
    try {
      const saved = localStorage.getItem(MVK_STORAGE_KEY);
      if (saved) {
        const jwk = JSON.parse(saved) as JsonWebKey;
        cachedMasterKey = await globalThis.crypto.subtle.importKey(
          'jwk',
          jwk,
          { name: 'AES-GCM', length: 256 },
          true,
          ['encrypt', 'decrypt', 'wrapKey', 'unwrapKey'],
        );
        return cachedMasterKey;
      }
    } catch {
      // Fall through to generate a fresh key
    }
  }

  const fresh = await generateMasterVaultKey();
  cachedMasterKey = fresh;
  if (typeof localStorage !== 'undefined') {
    try {
      const jwk = await globalThis.crypto.subtle.exportKey('jwk', fresh);
      localStorage.setItem(MVK_STORAGE_KEY, JSON.stringify(jwk));
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }
  return fresh;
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
  const masterKey = await getOrCreateMasterKey();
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

  if (typeof indexedDB !== 'undefined' || (typeof navigator !== 'undefined' && navigator.storage && 'getDirectory' in navigator.storage)) {
    meta.storageBackend = await saveEncryptedBlob(meta.sha256, cipherBytes);
  } else {
    memoryFallbackBlobs.set(meta.sha256, cipherBytes);
    meta.storageBackend = 'indexeddb';
  }

  meta.documentDate = params.documentDate;
  meta.documentNumber = params.documentNumber;
  meta.exhibitNumber = params.exhibitNumber;
  return meta;
}

export async function readDecryptedVaultFile(meta: VaultDocumentMeta): Promise<Uint8Array> {
  const masterKey = await getOrCreateMasterKey();
  let cipherBytes: Uint8Array | null = null;

  if (typeof indexedDB !== 'undefined' || (typeof navigator !== 'undefined' && navigator.storage && 'getDirectory' in navigator.storage)) {
    cipherBytes = await loadEncryptedBlob(meta.sha256, meta.storageBackend);
    if (!cipherBytes) {
      const alt = meta.storageBackend === 'opfs' ? 'indexeddb' : 'opfs';
      cipherBytes = await loadEncryptedBlob(meta.sha256, alt);
    }
  } else {
    cipherBytes = memoryFallbackBlobs.get(meta.sha256) ?? null;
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

  const win = window.open(url, '_blank', 'noopener,noreferrer');
  if (mode === 'print' && win) {
    win.addEventListener('load', () => {
      try { win.print(); } catch { /* ignore */ }
    });
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
