import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initLegalWasm } from '../.build-test/core/wasm-bridge.js';
import {
  lockMasterVault,
  decodeWorkspaceData,
  decodePortableBackup,
  encodePortableBackup,
  encodeWorkspaceData,
  recoverMasterVaultWithCode,
  setMasterVaultPin,
  storeEncryptedVaultFile,
  readDecryptedVaultFile,
  unlockMasterVaultWithPin,
} from '../.build-test/data/vault-service.js';
import { generateMasterVaultKey } from '../.build-test/data/legal-document-vault.js';
import { LegalCaseRepository } from '../.build-test/data/legal-case-repo.js';

const wasmBytes = fs.readFileSync('public/wasm/legal_engine.wasm');
const storage = new Map();
globalThis.localStorage = {
  getItem(key) { return storage.get(key) ?? null; },
  setItem(key, value) { storage.set(key, String(value)); },
  removeItem(key) { storage.delete(key); },
};

test('VaultService encrypts, stores, increments versions, blocks duplicates, and decrypts exact bytes', async () => {
  await initLegalWasm(wasmBytes);
  const recoveryCode = await setMasterVaultPin('25801234');
  assert.equal(recoveryCode.length, 43);
  const encryptedWorkspace = await encodeWorkspaceData('confidential case snapshot');
  assert.match(encryptedWorkspace, /^VYAJ-ENCRYPTED-1:/);
  assert.equal(await decodeWorkspaceData(encryptedWorkspace), 'confidential case snapshot');
  const b1 = new TextEncoder().encode('%PDF-1.4\nSummons Copy 1\n%%EOF');
  const b2 = new TextEncoder().encode('%PDF-1.4\nSummons Copy 2 (Amended)\n%%EOF');

  const meta1 = await storeEncryptedVaultFile({
    caseId: 'c1', docId: 'd1', category: 'Summons', fileName: 'summons1.pdf',
    mimeType: 'application/pdf', plainBytes: b1, existingDocs: [],
  });
  assert.equal(meta1.version, 1);

  // Duplicate file blocked by SHA-256
  await assert.rejects(
    storeEncryptedVaultFile({
      caseId: 'c1', docId: 'd-dup', category: 'Summons', fileName: 'dup.pdf',
      mimeType: 'application/pdf', plainBytes: b1, existingDocs: [meta1],
    }),
    /Duplicate document blocked/,
  );

  // New version increments cleanly
  const meta2 = await storeEncryptedVaultFile({
    caseId: 'c1', docId: 'd2', category: 'Summons', fileName: 'summons2.pdf',
    mimeType: 'application/pdf', plainBytes: b2, existingDocs: [meta1],
  });
  assert.equal(meta2.version, 2);

  // Round-trip decrypt matches exact original bytes
  const restored = await readDecryptedVaultFile(meta2);
  assert.deepEqual(restored, b2);

  lockMasterVault();
  await assert.rejects(readDecryptedVaultFile(meta2), /Vault is locked/);
  await assert.rejects(decodeWorkspaceData(encryptedWorkspace), /Unlock the app/);
  await assert.rejects(unlockMasterVaultWithPin('0000'));
  await unlockMasterVaultWithPin('25801234');
  assert.deepEqual(await readDecryptedVaultFile(meta2), b2);
  assert.equal(await decodeWorkspaceData(encryptedWorkspace), 'confidential case snapshot');

  await recoverMasterVaultWithCode(recoveryCode, '36913691');
  lockMasterVault();
  await unlockMasterVaultWithPin('36913691');
  assert.deepEqual(await readDecryptedVaultFile(meta2), b2);

  const portable = await encodePortableBackup(JSON.stringify({
    schemaVersion: 1,
    sensitive: 'confidential case data',
  }));
  assert.equal(portable.includes('confidential case data'), false);
  storage.delete('vyaj_legal_master_vault_key_envelope_v2');
  lockMasterVault();
  const restoredBackup = await decodePortableBackup(portable, recoveryCode, '48264826');
  assert.equal(restoredBackup.recoveredVault, true);
  assert.equal(restoredBackup.encrypted, true);
  assert.equal(JSON.parse(restoredBackup.plainWorkspace).sensitive, 'confidential case data');
});

test('Legacy plaintext vault keys migrate to PIN and recovery-key wrappers', async () => {
  const legacyKey = await generateMasterVaultKey();
  storage.delete('vyaj_legal_master_vault_key_envelope_v2');
  storage.set('vyaj_legal_master_vault_key_jwk_v1', JSON.stringify(await globalThis.crypto.subtle.exportKey('jwk', legacyKey)));
  lockMasterVault();
  const recoveryCode = await unlockMasterVaultWithPin('25801234');
  assert.equal(recoveryCode.length, 43);
  assert.equal(storage.has('vyaj_legal_master_vault_key_jwk_v1'), false);
  assert.ok(storage.has('vyaj_legal_master_vault_key_envelope_v2'));
});

test('All document-capable modules wire encrypted upload + scrollIntoView active panel anchor', () => {
  const uiSrc = fs.readFileSync('src-ts/features/legal-case-details.ts', 'utf8');
  const requiredDocModules = [
    "'Vachan Chitthi'", "'Form No. 10'", "'Plaint'", "'Identity Proof'", "'Salary Slip'",
    "'Advocate Receipt'", "'Summons'", "'Bailiff Report'", "'Judgment'", "'Decree'",
    "'Decree Service'", "'Darkhast'", "'Attachment Order'", "'Show Cause Notice'",
    "'Garnishee Notice'", "'Recovery Proof'", "'Court Deposit Challan'",
    "'Withdrawal Voucher'", "'Expense Receipt'", "'Court Order'", "'Stay Order'",
  ];
  for (const cat of requiredDocModules) {
    assert.ok(uiSrc.includes(cat), `Missing document upload category in UI: ${cat}`);
  }
  assert.ok(uiSrc.includes("panelSlot.scrollIntoView({ behavior: 'smooth', block: 'start' })"), 'Missing auto-scroll to active panel');
  assert.ok(uiSrc.includes("openVaultDocumentAction(d, 'view')"), 'Missing View action');
  assert.ok(uiSrc.includes("openVaultDocumentAction(d, 'download')"), 'Missing Download action');
  assert.ok(uiSrc.includes("openVaultDocumentAction(d, 'print')"), 'Missing Print action');
});

test('Uploading Stay Order PDF activates Stay while Appeal without Stay Order keeps Stay inactive', () => {
  const repo = new LegalCaseRepository();
  repo.createCase({
    id: 'c-stay', uid: 'u1', caseNumber: 'SCS/847/2024', cnr: 'MHCC010145222024',
    caseType: 'Summary Suit', category: 'Decreed', courtName: 'Bombay City Civil Court',
    filingDate: '2024-03-15', plaintiffs: [], defendants: [],
    primaryDefendantName: 'Shashikant D. Ghadigaonkar',
    originalPrincipalPaise: 28_000_000, originalInterestBps: 1800, claimAmountPaise: 29_409_000,
    hasAppeal: false, stayActive: false, createdAt: 1, updatedAt: 1,
  });

  repo.addAppeal('c-stay', {
    id: 'ap-1', caseId: 'c-stay', appealNumber: 'FA/1/2027', filingDate: '2027-01-10',
    appealCourt: 'Bombay High Court', hearingDates: [], stayOrderUploaded: false, createdAt: 1,
  });
  assert.equal(repo.getCaseBundle('c-stay').legalCase.stayActive, false);

  repo.addAppeal('c-stay', {
    id: 'ap-2', caseId: 'c-stay', appealNumber: 'FA/1/2027', filingDate: '2027-01-15',
    appealCourt: 'Bombay High Court', hearingDates: [], stayOrderUploaded: true,
    stayOrderDocId: 'doc-stay-1', stayScope: 'Execution stayed', createdAt: 2,
  });
  assert.equal(repo.getCaseBundle('c-stay').legalCase.stayActive, true);
});

test('Task deadlines are audited, complete/reopen, and survive workspace restore', () => {
  const repo = new LegalCaseRepository();
  repo.createCase({
    id: 'c-task', uid: 'u1', caseNumber: 'SCS/1/2026', cnr: 'MHCC010145222024',
    caseType: 'Summary Suit', category: 'Pending', courtName: 'City Civil Court',
    filingDate: '2026-01-01', plaintiffs: [], defendants: [],
    primaryDefendantName: 'Defendant', originalPrincipalPaise: 100_000, originalInterestBps: 1800,
    claimAmountPaise: 100_000, hasAppeal: false, stayActive: false, createdAt: 1, updatedAt: 1,
  });
  repo.addTask('c-task', {
    id: 't1', caseId: 'c-task', title: 'File reply', dueDate: '2026-12-20',
    status: 'Open', priority: 'Urgent', createdAt: 1, updatedAt: 1,
  });
  repo.updateTask('c-task', 't1', { status: 'Completed' });
  assert.equal(repo.getCaseBundle('c-task').tasks[0].status, 'Completed');
  assert.ok(repo.getCaseBundle('c-task').auditLogs.some((log) => log.action === 'UPDATE_TASK'));

  const restored = new LegalCaseRepository();
  restored.importSnapshot(repo.exportSnapshot());
  assert.equal(restored.getCaseBundle('c-task').tasks[0].title, 'File reply');
  assert.throws(() => repo.addTask('c-task', {
    id: 't2', caseId: 'c-task', title: 'Invalid date', dueDate: '2026-02-31',
    status: 'Open', priority: 'Normal', createdAt: 1, updatedAt: 1,
  }), /valid YYYY-MM-DD date/);
});
