import type {
  ExtractedField,
  FieldConfidence,
  LegalCase,
  PdfImportDraft,
} from '../types/legal.js';
import {
  cpc60AttachableSalary,
  isValidDate,
  sha256Hex,
  validateDateOrder,
  validateFinancialBounds,
} from './wasm-bridge.js';

export interface PageText {
  pageNumber: number;
  text: string;
  usedOcr: boolean;
}

export interface ConflictItem {
  fieldKey: string;
  label: string;
  existingValue: string;
  incomingValue: string;
  sourcePage: number;
}

export interface SalarySlipExtraction {
  salaryMonth: ExtractedField<string> | null;
  netSalaryPaise: ExtractedField<number> | null;
  employerName: ExtractedField<string> | null;
  department: ExtractedField<string> | null;
  advisoryAttachablePaise: number | null;
}

export interface RecoveryRowExtracted {
  date: string;
  month: string;
  amountPaise: number;
  reference: string;
  sourcePage: number;
  selected: boolean;
  warnings: string[];
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

/**
 * Normalizes Indian / ISO / text dates to YYYY-MM-DD and validates via Rust WASM calendar.
 */
export function normalizeIndianDate(raw: string): { iso: string | null; warning?: string } {
  const s = raw.trim().replace(/\s+/g, ' ');
  // YYYY-MM-DD
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (!isValidDate(y, mo, d)) return { iso: null, warning: `Invalid date detected: ${raw}` };
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }
  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) {
    const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
    if (!isValidDate(y, mo, d)) return { iso: null, warning: `Invalid date detected: ${raw}` };
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }
  // DD Mon YYYY (e.g. 23 Nov 2026)
  m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+),?\s+(\d{4})$/.exec(s);
  if (m) {
    const d = Number(m[1]);
    const mo = MONTH_MAP[(m[2] ?? '').toLowerCase()] ?? 0;
    const y = Number(m[3]);
    if (!isValidDate(y, mo, d)) return { iso: null, warning: `Invalid date detected: ${raw}` };
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }
  return { iso: null, warning: `Unrecognized date format: ${raw}` };
}

/**
 * Parses Indian currency strings (Rs. 2,80,000 / ₹2,94,090.50 / INR 50000) into exact integer paise.
 */
export function parseIndianAmountToPaise(raw: string): number | null {
  const cleaned = raw.replace(/(?:Rs\.?|INR|₹|\/-|\s)/gi, '').replace(/,/g, '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const parts = cleaned.split('.');
  const rupees = Number(parts[0] ?? '0');
  const paiseStr = (parts[1] ?? '').padEnd(2, '0').slice(0, 2);
  const paise = rupees * 100 + Number(paiseStr || '0');
  if (!Number.isSafeInteger(paise) || validateFinancialBounds(paise, 0) !== 0) return null;
  return paise;
}

export function parseRateToBps(raw: string): number | null {
  const m = /(\d{1,2}(?:\.\d{1,2})?)\s*%/.exec(raw);
  if (!m) return null;
  const bps = Math.round(Number(m[1]) * 100);
  if (validateFinancialBounds(0, bps) !== 0) return null;
  return bps;
}

/**
 * High-contrast grayscale + adaptive threshold preprocessing for scanned Court PDFs (Retry OCR).
 */
export function preprocessImageForOcr(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  highContrast: boolean,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length);
  const threshold = highContrast ? 165 : 140;
  const totalPixels = Math.min(width * height, Math.floor(rgba.length / 4));
  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    const r = rgba[idx] ?? 255;
    const g = rgba[idx + 1] ?? 255;
    const b = rgba[idx + 2] ?? 255;
    let lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    if (highContrast) {
      lum = lum < threshold ? 0 : 255;
    } else {
      lum = lum < 80 ? 0 : lum > 220 ? 255 : lum;
    }
    out[idx] = lum;
    out[idx + 1] = lum;
    out[idx + 2] = lum;
    out[idx + 3] = 255;
  }
  return out;
}

export function identifyDocumentType(fullText: string): PdfImportDraft['documentType'] {
  const t = fullText.toLowerCase();
  const has = (re: RegExp): boolean => re.test(t);
  const scores: Array<[PdfImportDraft['documentType'], number]> = [
    ['Judgment',
      (has(/\bjudgm?ent\b/) ? 5 : 0) +
      (has(/\bjudgment\s*date\b|\bpronounced\s+in\s+open\s+court\b/) ? 3 : 0) +
      (has(/\bdecreed\b/) ? 3 : 0) +
      (has(/\bcourt\s+interest\b|\bdecree\s+principal\b/) ? 2 : 0)],
    ['Decree',
      (has(/\bdecree\s+in\s+original\s+suit\b|\bdrawing\s+of\s+decree\b|\bdecreetal\s+amount\b/) ? 6 : 0) +
      (has(/\bdecree\s*date\b|\bdecree\s*no\.?\b/) ? 3 : 0)],
    ['Plaint',
      (has(/\bplaint\b/) ? 5 : 0) +
      (has(/\bprayer\b|\bcause\s+of\s+action\b/) ? 3 : 0) +
      (has(/\bplaintiff\b/) && has(/\bdefendant\b/) ? 1 : 0)],
    ['Recovery',
      (has(/\brecovery\s+statement\b|\bcourt\s+deposit\b|\bsalary\s+attachment\b/) ? 5 : 0) +
      (has(/\bchallan\b|\breceipt\s+no\.?\b|\butr\b/) ? 2 : 0)],
    ['SalarySlip',
      (has(/\bsalary\s+slip\b|\bpay\s+slip\b|\bnet\s+pay\b|\bnet\s+salary\b/) ? 5 : 0) +
      (has(/\bbasic\s+pay\b|\bemployee\s+id\b/) ? 2 : 0)],
  ];
  scores.sort((a, b) => b[1] - a[1]);
  const top = scores[0];
  return top && top[1] >= 3 ? top[0] : 'Unknown';
}

function findAcrossPages(
  pages: PageText[],
  patterns: RegExp[],
  confidenceOnMatch: FieldConfidence = 'high',
): ExtractedField<string> | null {
  for (const page of pages) {
    for (const re of patterns) {
      const m = re.exec(page.text);
      if (m && m[1]) {
        const val = m[1].replace(/\s+/g, ' ').trim();
        if (val.length > 0) {
          const start = Math.max(0, m.index - 24);
          const end = Math.min(page.text.length, m.index + m[0].length + 40);
          return {
            value: val,
            confidence: page.usedOcr && confidenceOnMatch === 'high' ? 'check' : confidenceOnMatch,
            sourcePage: page.pageNumber,
            snippet: page.text.slice(start, end).replace(/\s+/g, ' ').trim(),
          };
        }
      }
    }
  }
  return null;
}

/**
 * Extracts multi-row Recovery transactions (date, month, amount, ref) from Court Statement / Recovery PDFs.
 */
export function extractRecoveryRowsFromPages(
  pages: PageText[],
  existingRefKeys: Set<string> = new Set(),
): RecoveryRowExtracted[] {
  const rows: RecoveryRowExtracted[] = [];
  const seenInDoc = new Set<string>();
  // Matches lines containing a date, an Indian amount, and optional reference token
  const rowRe = /(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[^\n\r]{0,90}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)(?:[^\n\r]{0,70}?(?:Ref|UTR|Challan|Receipt|No\.?)[:\s#-]*([A-Za-z0-9/_-]+))?/gi;

  for (const page of pages) {
    const lines = page.text.split(/\r?\n/);
    for (const line of lines) {
      rowRe.lastIndex = 0;
      const m = rowRe.exec(line);
      if (!m) continue;
      const rawDate = m[1] ?? '';
      const rawAmt = m[2] ?? '';
      const rawRef = (m[3] ?? '').trim();

      const warnings: string[] = [];
      const norm = normalizeIndianDate(rawDate);
      if (!norm.iso) {
        warnings.push(norm.warning ?? `Invalid date: ${rawDate}`);
      }
      const amountPaise = parseIndianAmountToPaise(rawAmt);
      if (amountPaise === null || amountPaise <= 0) {
        warnings.push(`Invalid or zero amount: ${rawAmt}`);
        continue;
      }

      const isoDate = norm.iso ?? rawDate;
      const month = norm.iso ? norm.iso.slice(0, 7) : 'Unknown';
      const dedupeKey = `${isoDate}|${amountPaise}|${rawRef.toLowerCase()}`;

      if (existingRefKeys.has(dedupeKey) || seenInDoc.has(dedupeKey)) {
        warnings.push('Possible duplicate payment detected');
      }
      seenInDoc.add(dedupeKey);

      rows.push({
        date: isoDate,
        month,
        amountPaise,
        reference: rawRef || 'Not verified',
        sourcePage: page.pageNumber,
        selected: warnings.length === 0,
        warnings,
      });
    }
  }
  return rows;
}

/**
 * Extracts Salary Slip details (Section 10) + CPC Section 60(1)(i) advisory attachable cap.
 */
export function extractSalarySlipFromPages(pages: PageText[]): SalarySlipExtraction {
  const monthField = findAcrossPages(pages, [
    /(?:Salary\s+Month|Pay\s+Period|For\s+the\s+Month\s+of)[:\s-]+([A-Za-z]+\s+\d{4}|\d{4}-\d{2})/i,
  ]);
  const netRaw = findAcrossPages(pages, [
    /(?:Net\s+Pay|Net\s+Salary|Take\s+Home)[:\s-]+(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]);
  const employer = findAcrossPages(pages, [
    /(?:Employer|Company|Organisation|Organization|Office\s+Name)[:\s-]+([^\n\r]{3,90})/i,
  ]);
  const dept = findAcrossPages(pages, [
    /(?:Department|Dept\.?)[:\s-]+([^\n\r]{2,80})/i,
  ]);

  let netSalaryPaise: ExtractedField<number> | null = null;
  let advisoryAttachablePaise: number | null = null;
  if (netRaw) {
    const p = parseIndianAmountToPaise(netRaw.value);
    if (p !== null) {
      netSalaryPaise = { ...netRaw, value: p };
      advisoryAttachablePaise = cpc60AttachableSalary(p);
    }
  }

  return {
    salaryMonth: monthField,
    netSalaryPaise,
    employerName: employer,
    department: dept,
    advisoryAttachablePaise,
  };
}

/**
 * Full 13-section automatic extraction + date/amount/chronology validation (Section 4).
 */
export async function buildPdfImportDraft(params: {
  pages: PageText[];
  rawPdfBytes: Uint8Array;
  existingPaymentKeys?: Set<string>;
}): Promise<PdfImportDraft> {
  const { pages, rawPdfBytes, existingPaymentKeys = new Set() } = params;
  const fullText = pages.map((p) => p.text).join('\n');
  const docSha256 = await sha256Hex(rawPdfBytes);
  const documentType = identifyDocumentType(fullText);
  const warnings: string[] = [];

  const fields: Record<string, ExtractedField<string>> = {};
  const setField = (key: string, val: ExtractedField<string> | null): void => {
    if (val) fields[key] = val;
  };

  // 1. Case Identity
  setField('cnr', findAcrossPages(pages, [
    /(?:CNR\s*(?:No\.?|Number)?[:\s-]*)([A-Z]{4}\d{12})/i,
    /\b([A-Z]{4}\d{12})\b/,
  ]));
  setField('caseNumber', findAcrossPages(pages, [
    /(?:Case\s*No\.?|Suit\s*No\.?|Summary\s+Suit\s*No\.?|SCS\s*No\.?|RCS\s*No\.?|Special\s+Civil\s+Suit\s*No\.?)[:\s-]*([A-Za-z0-9./-]{3,40})/i,
  ]));
  setField('caseType', findAcrossPages(pages, [
    /(?:Case\s*Type|Nature\s+of\s+Suit)[:\s-]*([^\n\r]{3,60})/i,
    /\b(Summary\s+Civil\s+Suit|Special\s+Civil\s+Suit|Regular\s+Civil\s+Suit|Execution\s+Darkhast|Commercial\s+Suit)\b/i,
  ]));
  setField('filingDate', findAcrossPages(pages, [
    /(?:Filing\s*Date|Date\s+of\s+Filing|Instituted\s+on)[:\s-]*(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]+\s+\d{4})/i,
  ]));
  setField('registrationDate', findAcrossPages(pages, [
    /(?:Registration\s*Date|Registered\s+on)[:\s-]*(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}-\d{2}-\d{2})/i,
  ]));

  // 2. Court Details
  setField('courtName', findAcrossPages(pages, [
    /(?:IN\s+THE\s+COURT\s+OF\s+)([^\n\r]{5,110})/i,
    /(?:Court\s*Name)[:\s-]*([^\n\r]{5,110})/i,
  ]));
  setField('courtroom', findAcrossPages(pages, [/(?:Court\s*Room|C\.?R\.?\s*No\.?)[:\s-]*([^\n\r]{1,40})/i]));
  setField('judgeName', findAcrossPages(pages, [/(?:Before|Coram|Hon'?ble\s+Judge|Presiding\s+Officer)[:\s-]*([^\n\r]{3,80})/i]));
  setField('jurisdiction', findAcrossPages(pages, [/(?:Jurisdiction|District|At)[:\s-]*([^\n\r]{3,60})/i], 'check'));

  // 3. Plaintiff
  setField('plaintiffName', findAcrossPages(pages, [
    /(?:Plaintiff(?:\s*Name)?)[:\s-]+([^\n\r,]{3,90})/i,
  ]));
  setField('plaintiffAddress', findAcrossPages(pages, [
    /Plaintiff[\s\S]{0,160}?(?:Residing\s+at|Address)[:\s-]+([^\n\r]{6,160})/i,
  ], 'check'));
  setField('plaintiffOccupation', findAcrossPages(pages, [
    /Plaintiff[\s\S]{0,140}?(?:Occupation)[:\s-]+([^\n\r]{3,60})/i,
  ], 'check'));

  // 4. Defendant
  setField('defendantName', findAcrossPages(pages, [
    /(?:Defendant(?:\s*Name)?|Judgment\s+Debtor)[:\s-]+([^\n\r,]{3,90})/i,
  ]));
  setField('defendantHomeAddress', findAcrossPages(pages, [
    /(?:Defendant|Judgment\s+Debtor)[\s\S]{0,200}?(?:Home\s+Address|Residing\s+at|Residential\s+Address)[:\s-]+([^\n\r]{6,180})/i,
  ], 'check'));
  setField('defendantOfficeAddress', findAcrossPages(pages, [
    /(?:Office\s+Address|Working\s+at|Employed\s+at)[:\s-]+([^\n\r]{6,180})/i,
  ], 'check'));
  setField('defendantOccupation', findAcrossPages(pages, [
    /(?:Defendant)[\s\S]{0,140}?(?:Occupation|Service)[:\s-]+([^\n\r]{3,60})/i,
  ], 'check'));

  // 5. Advocate
  setField('advocateName', findAcrossPages(pages, [
    /(?:Advocate\s+for\s+(?:the\s+)?Plaintiff|Advocate(?:\s*Name)?|Ld\.?\s+Adv\.?)[:\s-]+([^\n\r]{3,80})/i,
  ]));
  setField('advocateContact', findAcrossPages(pages, [
    /Advocate[\s\S]{0,120}?(?:Mob(?:ile)?|Phone|Contact)[:\s-]*([+\d\s-]{10,16})/i,
  ], 'check'));

  // 6. Loan
  setField('loanDate', findAcrossPages(pages, [
    /(?:Loan\s*Date|Date\s+of\s+Loan|Advanced\s+on|Promissory\s+Note\s+dated)[:\s-]*(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}-\d{2}-\d{2})/i,
  ]));
  setField('originalPrincipal', findAcrossPages(pages, [
    /(?:Original\s+Principal|Principal\s+(?:Loan\s+)?Amount|Mool\s+Muddal|Loan\s+Amount)[:\s-]*(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]));
  setField('agreementInterestRate', findAcrossPages(pages, [
    /(?:Agreement\s+Interest|Original\s+Interest|Contractual\s+Interest|Agreed\s+Rate)[^\n\r]{0,30}?(\d{1,2}(?:\.\d{1,2})?\s*%)/i,
  ]));

  // 7. Claim
  setField('claimedAmount', findAcrossPages(pages, [
    /(?:Claim(?:ed)?\s+Amount|Suit\s+Claim|Total\s+Claim)[:\s-]*(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]));
  setField('interestClaimed', findAcrossPages(pages, [
    /(?:Interest\s+Claimed|Accrued\s+Interest)[:\s-]*(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ], 'check'));
  setField('claimCalculationDate', findAcrossPages(pages, [
    /(?:Claim\s+Calculation\s+Date|Calculated\s+up\s*to)[:\s-]*(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}-\d{2}-\d{2})/i,
  ], 'check'));

  // 8. Judgment
  setField('judgmentDate', findAcrossPages(pages, [
    /(?:Judgment\s*Date|Date\s+of\s+Judgment|Pronounced\s+on|Decided\s+on)[:\s-]*(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}-\d{2}-\d{2})/i,
  ]));
  setField('judgmentResult', findAcrossPages(pages, [
    /(?:Result|Order|Suit\s+is)[:\s-]*(Decreed(?:\s+with\s+costs)?|Partly\s+Decreed|Dismissed|Ex-?parte\s+Decreed)/i,
  ]));
  setField('awardedAmount', findAcrossPages(pages, [
    /(?:Awarded\s+Amount|Decreetal\s+Amount|Directed\s+to\s+pay)[:\s-]*(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]));

  // 9. Decree
  setField('decreeDate', findAcrossPages(pages, [
    /(?:Decree\s*Date|Date\s+of\s+Decree)[:\s-]*(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}-\d{2}-\d{2})/i,
  ]));
  setField('decreePrincipal', findAcrossPages(pages, [
    /(?:Decree\s+Principal|Principal\s+Sum\s+Adjudged)[:\s-]*(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]));
  setField('courtInterestRate', findAcrossPages(pages, [
    /(?:Court\s+Interest|Future\s+Interest|Awarded\s+Interest|interest\s+@|rate\s+of)[^\n\r]{0,25}?(\d{1,2}(?:\.\d{1,2})?\s*%)/i,
  ]));

  // 10. Deadlines
  setField('paymentPeriod', findAcrossPages(pages, [
    /(?:within\s+|payment\s+period[:\s-]+)(\d{1,3}\s*(?:days?|months?))/i,
  ], 'check'));

  // 11. Evidence & Exhibits
  const exhibitMatches = Array.from(fullText.matchAll(/\b(?:Exh(?:ibit)?\.?\s*No\.?\s*[A-Za-z0-9/-]+)\b/gi)).map((x) => x[0]);
  if (exhibitMatches.length > 0) {
    setField('exhibitNumbers', {
      value: Array.from(new Set(exhibitMatches)).join(', '),
      confidence: 'check',
      sourcePage: 1,
      snippet: exhibitMatches.slice(0, 5).join(', '),
    });
  }

  // 12. Legal Notice
  setField('noticeDate', findAcrossPages(pages, [
    /(?:Legal\s+Notice\s+dated|Demand\s+Notice\s+dated|Notice\s+Date)[:\s-]*(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}-\d{2}-\d{2})/i,
  ], 'check'));
  setField('noticeServiceInfo', findAcrossPages(pages, [
    /(?:Notice\s+Service|RPAD|Served\s+on)[:\s-]*([^\n\r]{4,90})/i,
  ], 'check'));

  // 13. Court Costs
  setField('courtCosts', findAcrossPages(pages, [
    /(?:Court\s+Costs?|Costs?\s+of\s+the\s+Suit|Awarded\s+Costs?)[:\s-]*(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]));

  // Step 5: Normalize & validate extracted dates and amounts via Rust WASM
  const dateKeys = ['filingDate', 'registrationDate', 'loanDate', 'claimCalculationDate', 'judgmentDate', 'decreeDate', 'noticeDate'];
  for (const k of dateKeys) {
    const f = fields[k];
    if (!f) continue;
    const norm = normalizeIndianDate(f.value);
    if (!norm.iso) {
      warnings.push(`${k}: ${norm.warning ?? 'Invalid date'}`);
      f.confidence = 'not_verified';
    } else {
      f.value = norm.iso;
    }
  }

  // Chronology sanity check: loanDate <= filingDate <= judgmentDate
  const checkOrder = (k1: string, k2: string, label: string): void => {
    const a = fields[k1]?.value;
    const b = fields[k2]?.value;
    if (!a || !b) return;
    const p1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(a);
    const p2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(b);
    if (!p1 || !p2) return;
    const code = validateDateOrder(Number(p1[1]), Number(p1[2]), Number(p1[3]), Number(p2[1]), Number(p2[2]), Number(p2[3]));
    if (code !== 0) {
      warnings.push(`Date chronology warning: ${label} (${a} vs ${b})`);
    }
  };
  checkOrder('loanDate', 'filingDate', 'Loan date is after Filing date');
  checkOrder('filingDate', 'judgmentDate', 'Filing date is after Judgment date');

  // Amount validation
  const amountKeys = ['originalPrincipal', 'claimedAmount', 'awardedAmount', 'decreePrincipal', 'courtCosts'];
  for (const k of amountKeys) {
    const f = fields[k];
    if (!f) continue;
    const paise = parseIndianAmountToPaise(f.value);
    if (paise === null) {
      warnings.push(`${k}: Invalid or out-of-bounds amount (${f.value})`);
      f.confidence = 'not_verified';
    }
  }

  // Multi-row recovery extraction when Recovery document or statement lines exist
  const recoveryRows =
    documentType === 'Recovery' || /recovery|challan|deposit/i.test(fullText)
      ? extractRecoveryRowsFromPages(pages, existingPaymentKeys)
      : undefined;

  if (pages.every((p) => p.text.trim().length < 20)) {
    warnings.push('Very little text extracted — use Retry OCR for scanned document.');
  }

  return {
    draftId: `draft-${docSha256.slice(0, 12)}-${Date.now()}`,
    docSha256,
    documentType,
    fields,
    recoveryRows,
    warnings,
    createdAt: Date.now(),
  };
}

/**
 * Review Conflicts button logic: compares newly imported PDF fields against an existing LegalCase.
 */
export function reviewDraftConflicts(
  existingCase: LegalCase,
  draft: PdfImportDraft,
): ConflictItem[] {
  const conflicts: ConflictItem[] = [];
  const compare = (key: string, label: string, current: string | undefined): void => {
    const incoming = draft.fields[key];
    if (!incoming || !current) return;
    const cNorm = current.trim().toLowerCase();
    const iNorm = incoming.value.trim().toLowerCase();
    if (cNorm && iNorm && cNorm !== iNorm) {
      conflicts.push({
        fieldKey: key,
        label,
        existingValue: current,
        incomingValue: incoming.value,
        sourcePage: incoming.sourcePage,
      });
    }
  };

  compare('caseNumber', 'Case Number', existingCase.caseNumber);
  compare('cnr', 'CNR Number', existingCase.cnr);
  compare('courtName', 'Court Name', existingCase.courtName);
  compare('defendantName', 'Defendant Name', existingCase.primaryDefendantName);
  compare('filingDate', 'Filing Date', existingCase.filingDate);
  compare('judgmentDate', 'Judgment Date', existingCase.judgmentDate);
  compare('decreeDate', 'Decree Date', existingCase.decreeDate);

  const incomingPrincipal = draft.fields['originalPrincipal'];
  if (incomingPrincipal) {
    const p = parseIndianAmountToPaise(incomingPrincipal.value);
    if (p !== null && p !== existingCase.originalPrincipalPaise) {
      conflicts.push({
        fieldKey: 'originalPrincipal',
        label: 'Original Principal',
        existingValue: String(existingCase.originalPrincipalPaise / 100),
        incomingValue: String(p / 100),
        sourcePage: incomingPrincipal.sourcePage,
      });
    }
  }

  const incomingCourtRate = draft.fields['courtInterestRate'];
  if (incomingCourtRate && existingCase.courtInterestBps !== undefined) {
    const bps = parseRateToBps(incomingCourtRate.value);
    if (bps !== null && bps !== existingCase.courtInterestBps) {
      conflicts.push({
        fieldKey: 'courtInterestRate',
        label: 'Court Interest Rate',
        existingValue: `${existingCase.courtInterestBps / 100}%`,
        incomingValue: `${bps / 100}%`,
        sourcePage: incomingCourtRate.sourcePage,
      });
    }
  }

  return conflicts;
}
