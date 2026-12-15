import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initLegalWasm } from '../.build-test/core/wasm-bridge.js';
import { LegalCaseRepository } from '../.build-test/data/legal-case-repo.js';
import {
  ALL_12_REPORTS,
  buildHearingReminderSlots,
  buildHearingsIcs,
  buildLegalReport,
  reportToSafeExcelCsv,
  sanitizeExcelCell,
} from '../.build-test/data/report-builder.js';
import {
  createInitialBackupState,
  executeSmartDriveBackup,
  isBackupDue,
  SEVEN_DAYS_MS,
} from '../.build-test/data/gdrive-smart-backup.js';

const wasmBytes = fs.readFileSync('public/wasm/legal_engine.wasm');

test('All 12 Professional Legal Reports build accurately and sanitize Excel formula injection', async () => {
  await initLegalWasm(wasmBytes);
  const repo = new LegalCaseRepository();
  repo.createCase({
    id: 'c1', uid: 'u1', caseNumber: 'SCS/247/2024', cnr: 'MHCC010145222024',
    caseType: 'Summary Civil Suit', category: 'Decreed', courtName: 'City Civil Court, Mumbai',
    filingDate: '2024-03-15', plaintiffs: [], defendants: [],
    primaryDefendantName: 'Shashikant D. Ghadigaonkar',
    originalPrincipalPaise: 28_000_000, originalInterestBps: 1800, claimAmountPaise: 29_409_000,
    judgmentDate: '2026-11-23', decreeDate: '2026-11-23', decreePrincipalPaise: 28_000_000,
    courtInterestBps: 900, courtInterestStartDate: '2026-11-23', interestBasis: 'principal_adjudged',
    courtAwardedCostsPaise: 1_500_000, hasAppeal: false, stayActive: false, createdAt: 1, updatedAt: 1,
  });

  assert.equal(ALL_12_REPORTS.length, 12);
  for (const def of ALL_12_REPORTS) {
    const rep = buildLegalReport({
      type: def.type,
      bundles: repo.listCases(),
      caseId: 'c1',
      asOfDate: '2027-11-23',
    });
    assert.ok(rep.title.length > 0);
    assert.ok(rep.headers.length >= 2);
    const csv = reportToSafeExcelCsv(rep);
    assert.ok(csv.startsWith('\uFEFF'));
  }

  // Excel CSV formula injection defense
  assert.equal(sanitizeExcelCell('=CMD|"/C calc"!A0'), `"'=CMD|""/C calc""!A0"`);
  assert.equal(sanitizeExcelCell('+1234'), `"'+"`.slice(0, 3) + '1234"');
});

test('10/4/6 Hearing Reminders schedule day before, cancel on adjourn, and export valid .ics', () => {
  const repo = new LegalCaseRepository();
  repo.createCase({
    id: 'c1', uid: 'u1', caseNumber: 'SCS/247/2024', cnr: 'MHCC010145222024',
    caseType: 'Summary Civil Suit', category: 'Decreed', courtName: 'City Civil Court, Mumbai',
    filingDate: '2024-03-15', plaintiffs: [], defendants: [],
    primaryDefendantName: 'Shashikant D. Ghadigaonkar',
    originalPrincipalPaise: 28_000_000, originalInterestBps: 1800, claimAmountPaise: 29_409_000,
    hasAppeal: false, stayActive: false, createdAt: 1, updatedAt: 1,
  });

  repo.upsertHearing('c1', {
    id: 'h1', caseId: 'c1', hearingDate: '2026-12-20', purpose: 'Darkhast Hearing',
    status: 'Scheduled', remindersScheduled: true, updatedAt: 1,
  });

  const slots = buildHearingReminderSlots(repo.listCases());
  assert.equal(slots.length, 3);
  assert.deepEqual(slots.map((s) => `${s.reminderDate} ${s.timeIst}`), [
    '2026-12-19 10:00',
    '2026-12-19 16:00',
    '2026-12-19 18:00',
  ]);

  const ics = buildHearingsIcs(repo.listCases());
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20261220'));
  assert.ok(ics.includes('TRIGGER:-PT14H'));

  // Reschedule / Adjourned must cancel old reminders
  repo.upsertHearing('c1', {
    id: 'h1', caseId: 'c1', hearingDate: '2026-12-20', purpose: 'Darkhast Hearing',
    status: 'Adjourned', remindersScheduled: false, updatedAt: 2,
  });
  assert.equal(buildHearingReminderSlots(repo.listCases()).length, 0);
});

test('7-Day Smart Google Drive Backup: skips unchanged, uploads & deletes old only after verify', async () => {
  await initLegalWasm(wasmBytes);
  const repo = new LegalCaseRepository();
  repo.createCase({
    id: 'c1', uid: 'u1', caseNumber: 'SCS/247/2024', cnr: 'MHCC010145222024',
    caseType: 'Summary Civil Suit', category: 'Decreed', courtName: 'City Civil Court, Mumbai',
    filingDate: '2024-03-15', plaintiffs: [], defendants: [],
    primaryDefendantName: 'Shashikant D. Ghadigaonkar',
    originalPrincipalPaise: 28_000_000, originalInterestBps: 1800, claimAmountPaise: 29_409_000,
    hasAppeal: false, stayActive: false, createdAt: 1, updatedAt: 1,
  });

  const uploaded = [];
  const deleted = [];
  let shouldVerifyPass = true;

  const mockTransport = {
    async uploadBackup(fileName, bytes, sha256) {
      const id = `drive-file-${uploaded.length + 1}`;
      uploaded.push({ id, fileName, size: bytes.byteLength, sha256 });
      return { fileId: id };
    },
    async verifyBackup() {
      return shouldVerifyPass;
    },
    async deleteBackup(fileId) {
      deleted.push(fileId);
    },
  };

  const day0 = 1_700_000_000_000;
  let state = createInitialBackupState();
  const encodePayload = async (snapshot) => new TextEncoder().encode(JSON.stringify(snapshot));

  // 1. Initial backup -> uploads file-1
  const r1 = await executeSmartDriveBackup({ snapshot: repo.exportSnapshot(), state, transport: mockTransport, encodePayload, nowMs: day0 });
  assert.equal(r1.status, 'synced');
  assert.equal(r1.newFileId, 'drive-file-1');
  assert.equal(uploaded.length, 1);
  assert.equal(deleted.length, 0);
  state = r1.state;

  // 2. Day 3 -> not due yet
  const r2 = await executeSmartDriveBackup({ snapshot: repo.exportSnapshot(), state, transport: mockTransport, encodePayload, nowMs: day0 + 3 * 86400_000 });
  assert.equal(r2.status, 'not_due');
  assert.equal(uploaded.length, 1);

  // 3. Day 7, NO data change -> MUST SKIP UPLOAD (zero duplicate!)
  const r3 = await executeSmartDriveBackup({ snapshot: repo.exportSnapshot(), state, transport: mockTransport, encodePayload, nowMs: day0 + SEVEN_DAYS_MS });
  assert.equal(r3.status, 'skipped_unchanged');
  assert.equal(uploaded.length, 1);
  assert.equal(deleted.length, 0);
  state = r3.state;

  // 4. Data changed, but Drive verification FAILS -> MUST NOT delete old backup!
  repo.updateCase('c1', { category: 'Execution' });
  shouldVerifyPass = false;
  const r4 = await executeSmartDriveBackup({ snapshot: repo.exportSnapshot(), state, transport: mockTransport, encodePayload, nowMs: day0 + 2 * SEVEN_DAYS_MS });
  assert.equal(r4.status, 'verify_failed');
  assert.equal(deleted.length, 0); // Old drive-file-1 stays 100% safe!

  // 5. Verification PASSES -> uploads new file-3, verifies, and deletes old drive-file-1
  shouldVerifyPass = true;
  const r5 = await executeSmartDriveBackup({ snapshot: repo.exportSnapshot(), state, transport: mockTransport, encodePayload, nowMs: day0 + 2 * SEVEN_DAYS_MS });
  assert.equal(r5.status, 'synced');
  assert.equal(r5.deletedOldFileId, 'drive-file-1');
  assert.deepEqual(deleted, ['drive-file-1']);

  // An older plaintext backup must be replaced even when its workspace hash is unchanged.
  const legacyState = { ...r5.state, backupFormatVersion: 1 };
  assert.equal(isBackupDue(legacyState, day0 + 2 * SEVEN_DAYS_MS), true);
  const migration = await executeSmartDriveBackup({
    snapshot: repo.exportSnapshot(),
    state: legacyState,
    transport: mockTransport,
    encodePayload,
    nowMs: day0 + 2 * SEVEN_DAYS_MS,
  });
  assert.equal(migration.status, 'synced');
  assert.match(uploaded.at(-1).fileName, /\.json\.enc$/);
  assert.equal(migration.deletedOldFileId, r5.state.lastDriveFileId);
  assert.equal(migration.state.backupFormatVersion, 2);
});
