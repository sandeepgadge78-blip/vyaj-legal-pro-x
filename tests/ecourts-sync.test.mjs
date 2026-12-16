import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildEcourtsSyncPlan,
  normalizeCnr,
  normalizeEcourtsPayload,
  parseIndianDateToIso,
  parseOfficialEcourtsText,
} from '../.build-test/core/ecourts-sync-core.js';
import {
  applyEcourtsSyncPlanToRepo,
  fetchEcourtsCaseLive,
  planOfficialEcourtsTextSync,
} from '../.build-test/data/ecourts-sync-service.js';
import { LegalCaseRepository } from '../.build-test/data/legal-case-repo.js';

function makeBaseCase() {
  const now = Date.now();
  return {
    id: 'case-ec-1',
    uid: 'user-1',
    caseNumber: 'Summary Suit 42/2024',
    cnr: 'MHCC01-004215-2024',
    caseType: 'Summary Suit',
    category: 'Pending',
    courtName: 'Bombay City Civil Court',
    filingDate: '2024-03-10',
    plaintiffs: [{ id: 'p1', role: 'plaintiff', name: 'Sandeep' }],
    defendants: [{ id: 'd1', role: 'defendant', name: 'Ramesh' }],
    primaryDefendantName: 'Ramesh',
    originalPrincipalPaise: 50000000,
    originalInterestBps: 1800,
    claimAmountPaise: 59000000,
    hasAppeal: false,
    stayActive: false,
    nextHearingDate: '2026-12-10',
    createdAt: now,
    updatedAt: now,
  };
}

test('normalizeCnr validates and cleans 16-char Indian CNR numbers', () => {
  assert.equal(normalizeCnr('mhcc01-004215-2024'), 'MHCC010042152024');
  assert.equal(normalizeCnr('  MHSC01 001234 2025 '), 'MHSC010012342025');
  assert.equal(normalizeCnr('INVALID123'), null);
  assert.equal(normalizeCnr('Not verified'), null);
  assert.equal(normalizeCnr(''), null);
});

test('parseIndianDateToIso handles DD-MM-YYYY, DD/MM/YYYY, ISO, and ordinal month dates', () => {
  assert.equal(parseIndianDateToIso('18-12-2026'), '2026-12-18');
  assert.equal(parseIndianDateToIso('05/01/2027'), '2027-01-05');
  assert.equal(parseIndianDateToIso('2026-12-22T10:30:00Z'), '2026-12-22');
  assert.equal(parseIndianDateToIso('18th December 2026'), '2026-12-18');
  assert.equal(parseIndianDateToIso('31-02-2026'), undefined);
  assert.equal(parseIndianDateToIso('Not Available'), undefined);
});

test('normalizeEcourtsPayload parses real eCourtsIndia data.courtCaseData schema & stale date guard', () => {
  const realEciPayload = {
    data: {
      courtCaseData: {
        cnr: 'MHCC010042152024',
        caseNumber: '42/2024',
        caseType: 'SS',
        caseStatus: 'PENDING',
        stageOfCase: 'NOTICE_ISSUED',
        stageOfCaseRaw: 'For Summons for Judgment',
        filingDate: '2024-03-10',
        registrationDate: '2024-03-15',
        nextHearingDate: '2026-12-01', // past date on a PENDING case -> triggers stale warning
        courtName: 'City Civil Court, Greater Mumbai',
        courtNumberAndJudge: '14 - Hon. Judge A. B. Patil',
        historyOfCaseHearings: [
          {
            date: '2026-11-10',
            nextHearingDate: '2026-12-01',
            purpose: 'Appearance & WS',
            courtOf: 'Hon. Judge A. B. Patil',
          },
        ],
        businessOnDateEntries: [
          {
            date: '2026-11-10',
            business: 'Defendant appeared; time granted for Summons for Judgment',
          },
        ],
        interimOrders: [
          {
            orderDate: '2026-11-10',
            orderType: 'Interim Order',
            description: 'Time granted for filing Summons for Judgment',
            orderUrl: 'order-1.pdf',
          },
        ],
        judgmentOrders: [],
      },
    },
    meta: { request_id: 'req_test_123' },
  };

  const norm = normalizeEcourtsPayload('ecourtsindia', 'MHCC010042152024', realEciPayload, Date.UTC(2026, 11, 16));
  assert.equal(norm.nextHearingDate, '2026-12-01');
  assert.equal(norm.courtroom, '14');
  assert.equal(norm.judgeName, 'Hon. Judge A. B. Patil');
  assert.equal(norm.caseStage, 'For Summons for Judgment');
  assert.equal(norm.hearings.length, 2);
  assert.equal(norm.hearings[0].businessSummary, 'Defendant appeared; time granted for Summons for Judgment');
  assert.equal(norm.orders.length, 1);
  assert.equal(norm.orders[0].pdfUrl, 'order-1.pdf');
  assert.ok(norm.rawWarnings.some((w) => w.includes('Stale eCourts record detected')));
});

test('parseOfficialEcourtsText parses copy-pasted services.ecourts.gov.in Case Status page', () => {
  const sampleOfficialPage = `
Case Details
Case Type\tSummary Suit
Filing Number\t42/2024\tFiling Date\t10-03-2024
Registration Number\t42/2024\tRegistration Date\t15-03-2024
CNR Number\tMHCC01-004215-2024

Case Status
First Hearing Date\t20th April 2024
Next Hearing Date\t25th January 2027
Case Stage\tFor Arguments on Leave to Defend
Court Number and Judge\t14-Addl. Sessions & City Civil Judge

Case History
Judge\tBusiness on Date\tHearing Date\tPurpose of Hearing
Addl. City Civil Judge\t10-12-2026\t25-01-2027\tFor Arguments on Leave to Defend

Interim Orders
1\t10-12-2026\tInterim Order regarding Leave to Defend
`;

  const parsed = parseOfficialEcourtsText('MHCC010042152024', sampleOfficialPage, Date.UTC(2026, 11, 16));
  assert.equal(parsed.nextHearingDate, '2027-01-25');
  assert.equal(parsed.caseStage, 'For Arguments on Leave to Defend');
  assert.equal(parsed.courtroom, '14');
  assert.equal(parsed.judgeName, 'Addl. Sessions & City Civil Judge');
  assert.equal(parsed.filingDate, '2024-03-10');
  assert.equal(parsed.registrationDate, '2024-03-15');
  assert.ok(parsed.hearings.some((h) => h.hearingDate === '2026-12-10' && h.nextHearingDate === '2027-01-25'));
  assert.ok(parsed.orders.some((o) => o.orderDate === '2026-12-10'));

  const repo = new LegalCaseRepository();
  const c = makeBaseCase();
  repo.createCase(c);
  const plan = planOfficialEcourtsTextSync(repo, c.id, sampleOfficialPage);
  const applied = applyEcourtsSyncPlanToRepo(repo, c.id, plan, {
    selectedFields: plan.fieldChanges.map((d) => d.field),
    importHearings: true,
  });
  assert.ok(applied.updatedFields >= 3);
  assert.equal(repo.getCaseBundle(c.id).legalCase.nextHearingDate, '2027-01-25');
});

test('buildEcourtsSyncPlan + applyEcourtsSyncPlanToRepo diffs, deduplicates hearings, and updates case', () => {
  const repo = new LegalCaseRepository();
  const c = makeBaseCase();
  repo.createCase(c);
  repo.upsertHearing(c.id, {
    id: 'hr-existing-1',
    caseId: c.id,
    hearingDate: '2026-12-10',
    purpose: 'Appearance',
    status: 'Scheduled',
    remindersScheduled: true,
    updatedAt: Date.now(),
  });

  const kleopatraPayload = {
    case_status: {
      next_hearing_date: '22/01/2027',
      stage: 'Arguments on Leave to Defend',
      status: 'Pending',
      judge_name: 'Hon. Judge K. R. Joshi',
      court_number: '21',
    },
    hearing_history: [
      {
        business_on_date: '10-12-2026',
        next_hearing_date: '22-01-2027',
        purpose_of_hearing: 'Appearance',
        business: 'Leave to defend application filed',
      },
    ],
    interim_orders: [
      {
        order_date: '10-12-2026',
        order_details: 'Matter posted for arguments',
      },
    ],
  };

  const incoming = normalizeEcourtsPayload('kleopatra', 'MHCC010042152024', kleopatraPayload, Date.UTC(2026, 11, 16));
  const bundle = repo.getCaseBundle(c.id);
  const plan = buildEcourtsSyncPlan(bundle, incoming);

  assert.ok(plan.fieldChanges.some((d) => d.field === 'nextHearingDate' && d.incomingValue === '2027-01-22'));
  assert.equal(plan.newHearings.length, 1);
  assert.equal(plan.updatedHearings.length, 1);

  const applied = applyEcourtsSyncPlanToRepo(repo, c.id, plan, {
    selectedFields: plan.fieldChanges.map((d) => d.field),
    importHearings: true,
  });
  assert.equal(applied.addedHearings, 1);
  assert.equal(applied.updatedHearings, 1);

  const after = repo.getCaseBundle(c.id);
  assert.equal(after.legalCase.nextHearingDate, '2027-01-22');
  assert.equal(after.legalCase.ecourtsStage, 'Arguments on Leave to Defend');
  assert.equal(after.legalCase.judgeName, 'Hon. Judge K. R. Joshi');
  assert.equal(after.legalCase.courtroom, '21');
  assert.equal(after.legalCase.ecourtsLastOrderDate, '2026-12-10');
  assert.equal(after.hearings.length, 2);
});

test('fetchEcourtsCaseLive resolves bare eCourtsIndia orderUrl to clickable proxy PDF URL', async () => {
  let seenUrl = '';
  let seenHeaders = {};
  let seenBody = {};
  const mockFetch = async (url, init) => {
    seenUrl = String(url);
    seenHeaders = init.headers;
    seenBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          courtCaseData: {
            nextHearingDate: '2027-01-28',
            stageOfCaseRaw: 'Final Orders',
            interimOrders: [
              { orderDate: '2026-12-12', orderType: 'Order', orderUrl: 'order-7.pdf' },
            ],
          },
        },
      }),
    };
  };

  const res = await fetchEcourtsCaseLive(
    'MHCC01-004215-2024',
    {
      provider: 'ecourtsindia',
      proxyUrl: 'https://proxy.example.workers.dev/',
      proxyAuthToken: 'sec-123',
      apiKey: 'eci_live_test',
      autoRefreshLive: true,
    },
    mockFetch,
  );

  assert.equal(seenUrl, 'https://proxy.example.workers.dev/api/ecourts/case');
  assert.equal(seenHeaders['X-Proxy-Token'], 'sec-123');
  assert.equal(seenHeaders['X-Ecourts-Api-Key'], 'eci_live_test');
  assert.equal(seenBody.cnr, 'MHCC010042152024');
  assert.equal(seenBody.refresh, true);
  assert.equal(res.nextHearingDate, '2027-01-28');
  assert.equal(res.caseStage, 'Final Orders');
  assert.equal(
    res.orders[0].pdfUrl,
    'https://proxy.example.workers.dev/api/ecourts/order?cnr=MHCC010042152024&filename=order-7.pdf&token=sec-123',
  );
});
