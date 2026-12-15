import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  createPinRecord,
  isIdleLockDue,
  validatePinFormat,
  verifyPinAttempt,
} from '../.build-test/core/pin-security.js';
import {
  parseFirebaseWebConfig,
  sanitizeForFirestore,
  syncWorkspaceWithAdapter,
} from '../.build-test/data/firebase-sync.js';
import { LegalCaseRepository } from '../.build-test/data/legal-case-repo.js';

test('PIN Security enforces format, PBKDF2 hash, 5-attempt lockout, and idle timeout', async () => {
  assert.ok(validatePinFormat('123'));
  assert.ok(validatePinFormat('12ab'));
  assert.ok(validatePinFormat('2580'));
  assert.equal(validatePinFormat('25801234'), null);

  let rec = await createPinRecord('25801234', 5);
  const okRes = await verifyPinAttempt(rec, '25801234', 1000);
  assert.equal(okRes.ok, true);

  let now = 2000;
  for (let i = 1; i <= 5; i++) {
    const res = await verifyPinAttempt(rec, '9999', now);
    assert.equal(res.ok, false);
    rec = res.updatedRecord;
  }
  assert.ok(rec.lockedUntilMs > now);

  const blocked = await verifyPinAttempt(rec, '25801234', now + 5000);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.reason.includes('Try again'));

  const unlocked = await verifyPinAttempt(rec, '25801234', rec.lockedUntilMs + 1000);
  assert.equal(unlocked.ok, true);
  assert.equal(unlocked.updatedRecord.lockoutCount, 0);

  assert.equal(isIdleLockDue(rec, 1000, 1000 + 4 * 60_000), false);
  assert.equal(isIdleLockDue(rec, 1000, 1000 + 5 * 60_000), true);
});

test('Firebase Cloud Sync obeys append-only finance rules, strips undefined/dataUrl, and merges PC+Phone', async () => {
  const cfg = parseFirebaseWebConfig(`const firebaseConfig = { apiKey: "AIzaTest", authDomain: "legal.firebaseapp.com", projectId: "vyaj-legal-pro-x" };`);
  assert.equal(cfg.projectId, 'vyaj-legal-pro-x');

  const cleaned = sanitizeForFirestore({ a: 1, b: undefined, dataUrl: 'data:application/pdf;base64,AAA', nested: { x: undefined, y: 'ok' } });
  assert.equal('b' in cleaned, false);
  assert.equal('dataUrl' in cleaned, false);
  assert.deepEqual(cleaned.nested, { y: 'ok' });

  const store = new Map();
  const appendOnlySubs = new Set(['feePayments', 'recoveries', 'courtDeposits', 'withdrawals', 'expenses', 'auditLogs']);
  const adapter = {
    async getCollectionDocs(pathSegments) {
      const prefix = pathSegments.join('/') + '/';
      const docs = [];
      for (const [k, v] of store.entries()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
          docs.push(v);
        }
      }
      return docs;
    },
    async getExistingDocIds(pathSegments) {
      const docs = await this.getCollectionDocs(pathSegments);
      return new Set(docs.map((d) => String(d.id)));
    },
    async setDocAt(pathSegments, data) {
      const key = pathSegments.join('/');
      const parentSub = pathSegments[pathSegments.length - 2];
      if (parentSub && appendOnlySubs.has(parentSub) && store.has(key)) {
        throw new Error(`PERMISSION_DENIED: Attempted overwrite on append-only subcollection ${key}`);
      }
      store.set(key, data);
    },
  };

  const phoneRepo = new LegalCaseRepository();
  phoneRepo.createCase({
    id: 'c1', uid: 'uid-1', caseNumber: 'SCS/847/2024', cnr: 'MHCC010145222024',
    caseType: 'Summary Suit', category: 'Decreed', courtName: 'Bombay City Civil Court',
    filingDate: '2024-03-15', plaintiffs: [], defendants: [],
    primaryDefendantName: 'Shashikant D. Ghadigaonkar',
    originalPrincipalPaise: 28_000_000, originalInterestBps: 1800, claimAmountPaise: 29_409_000,
    hasAppeal: false, stayActive: false, createdAt: 1, updatedAt: 10,
  });
  phoneRepo.addRecovery('c1', {
    id: 'rec-1', caseId: 'c1', clientTxId: 'tx-rec-1', date: '2026-12-01', month: '2026-12',
    amountPaise: 5_000_000, source: 'Salary', depositedInCourt: true,
    allocatedCostsPaise: 0, allocatedInterestPaise: 0, allocatedPrincipalPaise: 5_000_000,
    isReversal: false, createdAt: 2,
  }, true);
  phoneRepo.addTask('c1', {
    id: 'task-1', caseId: 'c1', title: 'Review decree copy', dueDate: '2026-12-20',
    status: 'Open', priority: 'High', createdAt: 3, updatedAt: 3,
  });

  const r1 = await syncWorkspaceWithAdapter({ uid: 'uid-1', repo: phoneRepo, adapter });
  assert.equal(r1.pushedCases, 1);
  assert.equal(r1.skippedAppendDocs, 0);

  const r2 = await syncWorkspaceWithAdapter({ uid: 'uid-1', repo: phoneRepo, adapter });
  assert.ok(r2.skippedAppendDocs >= 3);

  const pcRepo = new LegalCaseRepository();
  const r3 = await syncWorkspaceWithAdapter({ uid: 'uid-1', repo: pcRepo, adapter });
  assert.equal(r3.pulledCases, 1);
  const pcBundle = pcRepo.getCaseBundle('c1');
  assert.equal(pcBundle.recoveries.length, 1);
  assert.equal(pcBundle.tasks[0].title, 'Review decree copy');
  assert.equal(pcBundle.courtDeposits.length, 1);
  assert.equal(pcBundle.recoveries[0].amountPaise, 5_000_000);
});

test('firebase.json configures Spark Hosting, firestore.rules, WASM MIME & SW no-cache', () => {
  const fb = JSON.parse(fs.readFileSync('firebase.json', 'utf8'));
  assert.equal(fb.hosting.public, 'dist');
  assert.equal(fb.firestore.rules, 'firestore.rules');
  assert.ok(fb.hosting.headers.some((h) => h.source === '/sw.js'));
  assert.ok(fb.hosting.headers.some((h) => h.source === '/wasm/**'));
});
