import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initLegalWasm } from '../.build-test/core/wasm-bridge.js';
import { buildPdfImportDraft } from '../.build-test/core/pdf-extractor.js';
import { calculateMaharashtraCourtFeeRefund, calculateSettlementMetrics } from '../.build-test/core/legal-case-engine.js';
import { selectSmartPageNumbers } from '../.build-test/workers/pdf-ocr.worker.js';

const wasmBytes = fs.readFileSync('public/wasm/legal_engine.wasm');

test('Real 6-page Judgment (floating Versus, both addresses, 9% from 20.09.2023) & 45-page Plaint + Settlement Sec 43', async () => {
  await initLegalWasm(wasmBytes);
  const p1 = 'MHCC010145222024\nSuit Lodged on : 24.07.2024\nSuit Admitted on 21.12.2024\nCity Civil and Sessions Court, Mazgaon, Greater Mumbai\nCourt Room No. 83\nSummary Suit No.847 OF 2024\nMrs. Radhabai Sandeep Gadge,\nOcc.: Money Lender (License No.RBI-1897), having her office and residence address at: Room No.3, Nobel CHS, Kurla West, Mumbai - 400 070.\nPlaintiff.\nThrough her duly constituted attorney,\nMr. Sandeep Saibu Gadge, Mumbai - 400 070.\nShashikant D. Ghadigaonkar,\nof Mumbai, an adult Indian\nVersus\nInhabitant, aged 53 years, Occ.: Serivice, having his residence address at Room No.10/1830, Govt. Colony, Bandra East, Mumbai - 400 051 and also having his office address at: Akashwani Amdar Vinas, Near Manrila, Mumbai - 400 032.\nDefendant.';
  const p2 = 'Appearances :\nPlaintiff\n: Adv. Balbheem Patil.\nCORAM: K. A. BHENDWADE\nJUDGMENT\nPlaintiff sued defendant to recover Rs. 2,94,090/- with interest @ 18% per annum on principal amount Rs.2,80,000/-.\nHence, plaintiff issued notice on 04.03.2024 to defendant.';
  const p5 = 'ORDER\nSummary Suit No. 847/2024 is partly decreed with costs.\nPlaintiff is entitled to recover Rs.2,80,000/- with 9% interest p.a. from 20.09.2023 till realization.\nDefendant shall pay within three months.\nDated: 23.11.2026';

  const d1 = await buildPdfImportDraft({ pages: [{ pageNumber: 1, text: p1, usedOcr: false }, { pageNumber: 2, text: p2, usedOcr: false }, { pageNumber: 5, text: p5, usedOcr: false }], rawPdfBytes: new TextEncoder().encode(p1 + p2 + p5) });
  assert.equal(d1.fields.defendantHomeAddress?.value, 'Room No.10/1830, Govt. Colony, Bandra East, Mumbai - 400 051');
  assert.equal(d1.fields.defendantOfficeAddress?.value, 'Akashwani Amdar Vinas, Near Manrila, Mumbai - 400 032');
  assert.equal(d1.fields.advocateName?.value, 'Adv. Balbheem Patil');
  assert.equal(d1.fields.courtInterestStartDate?.value, '2023-09-20');
  assert.equal(d1.fields.filingDate?.value, '2024-07-24');

  assert.deepEqual(selectSmartPageNumbers(45, false), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 43, 44, 45]);
  assert.equal(calculateSettlementMetrics({ baselineClaimPaise: 30_000_000, settledAmountPaise: 24_000_000, amountReceivedPaise: 10_000_000 }).waiverPct, 20);
  assert.equal(calculateMaharashtraCourtFeeRefund({ courtFeePaidPaise: 1_024_000, mode: 'Lok Adalat (Sec 21 LSA)', preEvidenceStage: false }).refundPct, 100);
  assert.equal(calculateMaharashtraCourtFeeRefund({ courtFeePaidPaise: 1_024_000, mode: 'Court Consent Terms (O23 R3)', preEvidenceStage: true }).refundPct, 50);
});
