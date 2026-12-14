import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initLegalWasm } from '../.build-test/core/wasm-bridge.js';
import { storeEncryptedVaultFile, readDecryptedVaultFile } from '../.build-test/data/vault-service.js';
import { LegalCaseRepository } from '../.build-test/data/legal-case-repo.js';

const wasmBytes = fs.readFileSync('public/wasm/legal_engine.wasm');

test('VaultService encrypts, stores, increments versions, blocks duplicates, and decrypts exact bytes', async () => {
  await initLegalWasm(wasmBytes);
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
