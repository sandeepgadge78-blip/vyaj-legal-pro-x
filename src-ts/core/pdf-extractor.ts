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

const CNR_COURT_PREFIX: Record<string, string> = {
  MHCC01: 'Bombay City Civil Court, Mumbai',
  MHCC02: 'Bombay City Civil Court (Dindoshi), Mumbai',
  MHSC01: 'Court of Small Causes, Mumbai',
  MHSC02: 'Court of Small Causes (Bandra), Mumbai',
  MHHC01: 'High Court of Judicature at Bombay',
  MHTH01: 'District and Sessions Court, Thane',
  MHPU01: 'District and Sessions Court, Pune',
};

const DATE_TOKEN_RE = String.raw`(?:\d{1,2}(?:st|nd|rd|th)?\s+(?:day\s+of\s+)?(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?),?\s+\d{4}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})`;

export function normalizeLegalText(raw: string): string {
  const devanagariDigits = '०१२३४५६७८९';
  let out = raw.replace(/[०-९]/g, (ch) => String(devanagariDigits.indexOf(ch)));
  out = out
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\r\n?/g, '\n');
  return out;
}

/**
 * Normalizes Indian / ISO / English ordinal legal dates to YYYY-MM-DD and validates via Rust WASM.
 */
export function normalizeIndianDate(raw: string): { iso: string | null; warning?: string } {
  const s = normalizeLegalText(raw).trim().replace(/\s+/g, ' ');

  // YYYY-MM-DD
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (!isValidDate(y, mo, d)) return { iso: null, warning: `Invalid date detected: ${raw}` };
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }

  // DD/MM/YYYY or DD.MM.YYYY or DD-MM-YYYY
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) {
    const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
    if (!isValidDate(y, mo, d)) return { iso: null, warning: `Invalid date detected: ${raw}` };
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }

  // "23rd day of November, 2026" or "23rd November, 2026" or "23 Nov 2026"
  m = /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:day\s+of\s+)?([A-Za-z]+),?\s+(\d{4})$/i.exec(s);
  if (m) {
    const d = Number(m[1]);
    const mo = MONTH_MAP[(m[2] ?? '').toLowerCase()] ?? 0;
    const y = Number(m[3]);
    if (!isValidDate(y, mo, d)) return { iso: null, warning: `Invalid date detected: ${raw}` };
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }

  // "November 23, 2026"
  m = /^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i.exec(s);
  if (m) {
    const mo = MONTH_MAP[(m[1] ?? '').toLowerCase()] ?? 0;
    const d = Number(m[2]);
    const y = Number(m[3]);
    if (!isValidDate(y, mo, d)) return { iso: null, warning: `Invalid date detected: ${raw}` };
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }

  return { iso: null, warning: `Unrecognized date format: ${raw}` };
}

export function parseIndianAmountToPaise(raw: string): number | null {
  const cleaned = normalizeLegalText(raw)
    .replace(/(?:Rs\.?|INR|₹|\/-|\s)/gi, '')
    .replace(/,/g, '')
    .trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const parts = cleaned.split('.');
  const rupees = Number(parts[0] ?? '0');
  const paiseStr = (parts[1] ?? '').padEnd(2, '0').slice(0, 2);
  const paise = rupees * 100 + Number(paiseStr || '0');
  if (!Number.isSafeInteger(paise) || validateFinancialBounds(paise, 0) !== 0) return null;
  return paise;
}

export function parseRateToBps(raw: string): number | null {
  const m = /(\d{1,2}(?:\.\d{1,2})?)\s*%/.exec(normalizeLegalText(raw));
  if (!m) return null;
  const bps = Math.round(Number(m[1]) * 100);
  if (validateFinancialBounds(0, bps) !== 0) return null;
  return bps;
}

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
  const t = normalizeLegalText(fullText).toLowerCase();
  const has = (re: RegExp): boolean => re.test(t);
  const scores: Array<[PdfImportDraft['documentType'], number]> = [
    ['Judgment',
      (has(/\bjudgm?ent\b/) ? 5 : 0) +
      (has(/\bjudgment\s*date\b|\bpronounced\s+in\s+open\s+court\b|\bdelivered\s+on\b|\bo\s*r\s*d\s*e\s*r\b/) ? 3 : 0) +
      (has(/\bdecreed\b/) ? 3 : 0) +
      (has(/\bcourt\s+interest\b|\bdecree\s+principal\b|\bprincipal\s+sum\b/) ? 2 : 0)],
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
        const val = m[1].replace(/\s+/g, ' ').replace(/[.,;:-]+$/, '').trim();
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

function findInText(
  text: string,
  pageNumber: number,
  usedOcr: boolean,
  patterns: RegExp[],
  confidenceOnMatch: FieldConfidence = 'high',
): ExtractedField<string> | null {
  for (const re of patterns) {
    const m = re.exec(text);
    if (m && m[1]) {
      const val = m[1].replace(/\s+/g, ' ').replace(/[.,;:-]+$/, '').trim();
      if (val.length > 0) {
        const start = Math.max(0, m.index - 24);
        const end = Math.min(text.length, m.index + m[0].length + 40);
        return {
          value: val,
          confidence: usedOcr && confidenceOnMatch === 'high' ? 'check' : confidenceOnMatch,
          sourcePage: pageNumber,
          snippet: text.slice(start, end).replace(/\s+/g, ' ').trim(),
        };
      }
    }
  }
  return null;
}

/**
 * Locates the Operative ORDER section at the end of a Judgment (prevents mixing 18% body rate with 9% court rate).
 */
function locateOperativeOrder(pages: PageText[]): { text: string; pageNumber: number; usedOcr: boolean } | null {
  for (let i = pages.length - 1; i >= 0; i--) {
    const p = pages[i]!;
    const idx = p.text.search(/(?:^|\n)\s*(?:FINAL\s+)?O\s*R\s*D\s*E\s*R\s*(?:\n|:|$)/i);
    if (idx >= 0) {
      const combined = [p.text.slice(idx), ...pages.slice(i + 1).map((x) => x.text)].join('\n');
      return { text: combined, pageNumber: p.pageNumber, usedOcr: p.usedOcr };
    }
  }
  return null;
}

/**
 * Extracts Plaintiff & Defendant blocks from Indian Cause Title layout:
 *   [Name + Address] ... Plaintiff
 *   Versus / V/s
 *   [Name + Home/Office Address] ... Defendant
 */
function parseCauseTitleParties(pages: PageText[]): {
  plaintiffName?: ExtractedField<string>;
  plaintiffAddress?: ExtractedField<string>;
  plaintiffOccupation?: ExtractedField<string>;
  defendantName?: ExtractedField<string>;
  defendantHomeAddress?: ExtractedField<string>;
  defendantOfficeAddress?: ExtractedField<string>;
  defendantOccupation?: ExtractedField<string>;
} {
  const result: ReturnType<typeof parseCauseTitleParties> = {};
  const headerPages = pages.slice(0, 2);
  const causeText = headerPages.map((p) => p.text).join('\n');
  const usedOcr = headerPages.some((p) => p.usedOcr);

  const versusMatch = /\n\s*(?:V\s*E\s*R\s*S\s*U\s*S|Versus|V\/s\.?|Vs\.?)\s*\n/i.exec(causeText);
  if (!versusMatch) return result;

  const beforeVs = causeText.slice(0, versusMatch.index);
  const afterVsFull = causeText.slice(versusMatch.index + versusMatch[0].length);
  const defEndIdx = afterVsFull.search(/(?:\.{2,}\s*Defendants?\b|\bAppearances?\b|\bJUDGM?ENT\b|\bLd\.?\s*Adv)/i);
  const defBlock = defEndIdx > 0 ? afterVsFull.slice(0, defEndIdx) : afterVsFull.slice(0, 900);

  // Extract Plaintiff block: take lines after CNR / Suit No / Between
  const plStartMatch = /(?:CNR\s*(?:No\.?)?[^\n]*\n|(?:SUIT|DARKHAST|APPLICATION)\s+NO\.?[^\n]*\n|Between\s*:?\s*\n)/gi;
  let plStart = 0;
  let pm: RegExpExecArray | null;
  while ((pm = plStartMatch.exec(beforeVs)) !== null) {
    plStart = pm.index + pm[0].length;
  }
  const plBlockRaw = beforeVs.slice(plStart).replace(/\.{2,}\s*Plaintiffs?\b[\s\S]*$/i, '').trim();

  const pickPartyName = (block: string): string | null => {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length >= 3 && !/^(?:IN\s+THE|BEFORE|CORAM|CNR|CASE|SUIT|AT\s+MUMBAI|\d+\.|OR\b)/i.test(l));
    for (const line of lines) {
      const cleaned = line
        .replace(/^(?:\d+\s*[.)]\s*)/, '')
        .replace(/,?\s*(?:Age|Aged|Adult|Occ(?:upation)?|R\/at|Residing)[\s\S]*$/i, '')
        .replace(/[.,;:]+$/, '')
        .trim();
      if (cleaned.length >= 3 && /[A-Za-z]/.test(cleaned)) return cleaned;
    }
    return null;
  };

  const plName = pickPartyName(plBlockRaw);
  if (plName) {
    result.plaintiffName = {
      value: plName,
      confidence: usedOcr ? 'check' : 'high',
      sourcePage: 1,
      snippet: plBlockRaw.slice(0, 140).replace(/\s+/g, ' '),
    };
  }
  const plAddr = findInText(plBlockRaw, 1, usedOcr, [
    /(?:Residing\s+at|R\/at|R\/o|Address)[:\s,-]+([^\n]{6,200}(?:\n(?![.\s]*Plaintiff)[^\n]{3,120})?)/i,
  ], 'check');
  if (plAddr) result.plaintiffAddress = plAddr;
  const plOcc = findInText(plBlockRaw, 1, usedOcr, [
    /(?:Occ(?:upation)?|Business|Service)[:\s.-]+([^\n,]{3,60})/i,
  ], 'check');
  if (plOcc) result.plaintiffOccupation = plOcc;

  const defName = pickPartyName(defBlock);
  if (defName) {
    result.defendantName = {
      value: defName,
      confidence: usedOcr ? 'check' : 'high',
      sourcePage: 1,
      snippet: defBlock.slice(0, 140).replace(/\s+/g, ' '),
    };
  }
  const defHome = findInText(defBlock, 1, usedOcr, [
    /(?:Home\s+Address|Residential\s+Address|Residing\s+at|R\/at|R\/o)[:\s,-]+([^\n]{6,200}(?:\n(?!Office|Working|Employed)[^\n]{3,120})?)/i,
  ], 'check');
  if (defHome) result.defendantHomeAddress = defHome;
  const defOff = findInText(defBlock, 1, usedOcr, [
    /(?:Office\s+Address|Office\s+at|Working\s+(?:as|at)|Employed\s+at|Service\s+at|Also\s+at)[:\s,-]+([^\n]{6,200})/i,
  ], 'check');
  if (defOff) result.defendantOfficeAddress = defOff;
  const defOcc = findInText(defBlock, 1, usedOcr, [
    /(?:Occ(?:upation)?|Designation|Service)[:\s.-]+([^\n,]{3,60})/i,
  ], 'check');
  if (defOcc) result.defendantOccupation = defOcc;

  return result;
}

export function extractRecoveryRowsFromPages(
  pages: PageText[],
  existingRefKeys: Set<string> = new Set(),
): RecoveryRowExtracted[] {
  const rows: RecoveryRowExtracted[] = [];
  const seenInDoc = new Set<string>();
  const rowRe = /(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[^\n\r]{0,90}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)(?:[^\n\r]{0,70}?(?:Ref|UTR|Challan|Receipt|No\.?)[:\s#-]*([A-Za-z0-9/_-]+))?/gi;

  for (const rawPage of pages) {
    const text = normalizeLegalText(rawPage.text);
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      rowRe.lastIndex = 0;
      const m = rowRe.exec(line);
      if (!m) continue;
      const rawDate = m[1] ?? '';
      const rawAmt = m[2] ?? '';
      const rawRef = (m[3] ?? '').trim();

      const warnings: string[] = [];
      const norm = normalizeIndianDate(rawDate);
      if (!norm.iso) warnings.push(norm.warning ?? `Invalid date: ${rawDate}`);
      const amountPaise = parseIndianAmountToPaise(rawAmt);
      if (amountPaise === null || amountPaise <= 0) continue;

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
        sourcePage: rawPage.pageNumber,
        selected: warnings.length === 0,
        warnings,
      });
    }
  }
  return rows;
}

export function extractSalarySlipFromPages(pages: PageText[]): SalarySlipExtraction {
  const normPages = pages.map((p) => ({ ...p, text: normalizeLegalText(p.text) }));
  const monthField = findAcrossPages(normPages, [
    /(?:Salary\s+Month|Pay\s+Period|For\s+the\s+Month\s+of)[:\s-]+([A-Za-z]+\s+\d{4}|\d{4}-\d{2})/i,
  ]);
  const netRaw = findAcrossPages(normPages, [
    /(?:Net\s+Pay|Net\s+Salary|Take\s+Home)[:\s-]+(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]);
  const employer = findAcrossPages(normPages, [
    /(?:Employer|Company|Organisation|Organization|Office\s+Name)[:\s-]+([^\n\r]{3,90})/i,
  ]);
  const dept = findAcrossPages(normPages, [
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

  return { salaryMonth: monthField, netSalaryPaise, employerName: employer, department: dept, advisoryAttachablePaise };
}

function normalizeSuitTypeLabel(raw: string): string {
  const s = raw.replace(/\s+/g, ' ').trim();
  if (/^s\.?c\.?\s*suit$/i.test(s)) return 'Short Cause Suit';
  if (/^s\.?c\.?s\.?$/i.test(s)) return 'Special Civil Suit';
  if (/^r\.?c\.?s\.?$/i.test(s)) return 'Regular Civil Suit';
  return s.replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bOf\b/g, 'of');
}

/**
 * Ultra-Smart 13-Section Indian Civil Court Extractor v2.0 (Section 4).
 */
export async function buildPdfImportDraft(params: {
  pages: PageText[];
  rawPdfBytes: Uint8Array;
  existingPaymentKeys?: Set<string>;
}): Promise<PdfImportDraft> {
  const { rawPdfBytes, existingPaymentKeys = new Set() } = params;
  const pages = params.pages.map((p) => ({ ...p, text: normalizeLegalText(p.text) }));
  const fullText = pages.map((p) => p.text).join('\n');
  const docSha256 = await sha256Hex(rawPdfBytes);
  const documentType = identifyDocumentType(fullText);
  const warnings: string[] = [];

  const fields: Record<string, ExtractedField<string>> = {};
  const setField = (key: string, val: ExtractedField<string> | null | undefined): void => {
    if (val && val.value.trim().length > 0 && !fields[key]) {
      fields[key] = val;
    }
  };

  // Locate Operative ORDER section (critical for Decree Principal, Court 9% rate, Judgment Date, Costs)
  const operativeOrder = locateOperativeOrder(pages);
  const bodyPages = operativeOrder
    ? pages.map((p) => {
        if (p.pageNumber < operativeOrder.pageNumber) return p;
        if (p.pageNumber === operativeOrder.pageNumber) {
          const idx = p.text.search(/(?:^|\n)\s*(?:FINAL\s+)?O\s*R\s*D\s*E\s*R\s*(?:\n|:|$)/i);
          return idx >= 0 ? { ...p, text: p.text.slice(0, idx) } : p;
        }
        return { ...p, text: '' };
      })
    : pages;

  // 1. Case Identity (CNR, Full Case Number with Year, Case Type, Filing & Registration Date)
  setField('cnr', findAcrossPages(pages, [
    /(?:CNR\s*(?:No\.?|Number)?[:\s-]*)([A-Z]{4}\d{12})/i,
    /\b([A-Z]{4}\d{12})\b/,
  ]));

  // Check explicit "Case No: SCS/247/2024" first; then full Indian typed suit header "SUMMARY SUIT NO. 847 OF 2024"
  setField('caseNumber', findAcrossPages(pages, [
    /(?:Case\s*No\.?)[:\s-]+([A-Za-z0-9./-]+(?:\s+of\s+\d{4})?)/i,
    /\b((?:Commercial\s+)?(?:Summary|Special|Regular|Short\s+Cause)\s+(?:Civil\s+)?Suit\s*(?:No\.?|Number)?\s*[:.-]?\s*\d+\s*(?:of|\/)\s*\d{4})/i,
    /\b((?:S\.?C\.?\s*Suit|R\.?C\.?S\.?|S\.?C\.?S\.?|Regular\s+Darkhast|Special\s+Darkhast|Execution\s+Application)\s*(?:No\.?|Number)?\s*[:.-]?\s*\d+\s*(?:of|\/)\s*\d{4})/i,
    /(?:Suit\s*No\.?|SCS\s*No\.?|RCS\s*No\.?)[:\s-]+([A-Za-z0-9./-]+(?:\s+of\s+\d{4})?)/i,
  ]));

  setField('caseType', findAcrossPages(pages, [
    /(?:Case\s*Type|Nature\s+of\s+Suit)[:\s-]+([^\n\r]{3,60}?)(?=\s{2,}|Case\s*No|\n|$)/i,
    /\b(Commercial\s+Summary\s+Suit|Summary\s+Civil\s+Suit|Summary\s+Suit|Special\s+Civil\s+Suit|Regular\s+Civil\s+Suit|Short\s+Cause\s+Suit|Commercial\s+Suit|Execution\s+Darkhast|Regular\s+Darkhast|Special\s+Darkhast|Execution\s+Application)\b/i,
  ]));
  if (fields['caseType']) {
    fields['caseType'].value = normalizeSuitTypeLabel(fields['caseType'].value);
  }

  setField('filingDate', findAcrossPages(pages, [
    new RegExp(String.raw`(?:Filing\s*Date|Date\s+of\s+Filing|Date\s+of\s+Institution|Instituted\s+on|Presented\s+on|Suit\s+filed\s+on|Filed\s+on)[:\s-]+(${DATE_TOKEN_RE})`, 'i'),
  ]));
  setField('registrationDate', findAcrossPages(pages, [
    new RegExp(String.raw`(?:Registration\s*Date|Date\s+of\s+Registration|Registered\s+on)[:\s-]+(${DATE_TOKEN_RE})`, 'i'),
  ]));

  // 2. Court Details (Mumbai City Civil Court, Small Causes, High Court, District Court + CNR fallback)
  setField('courtName', findAcrossPages(pages, [
    /(?:IN\s+THE\s+COURT\s+OF\s+(?:THE\s+)?)([^\n\r]{5,110}(?:\n\s*(?:AT|FOR)\s+[A-Za-z ,]{3,45})?)/i,
    /\b(IN\s+THE\s+(?:HON'?BLE\s+)?(?:BOMBAY\s+)?(?:CITY\s+CIVIL|SMALL\s+CAUSES|HIGH|DISTRICT|COMMERCIAL)\s+COURT[^\n\r]{0,90}(?:\n\s*(?:AT|FOR)\s+[A-Za-z ,]{3,45})?)/i,
    /(?:Court\s*Name)[:\s-]+([^\n\r]{5,110})/i,
  ]));
  if (fields['courtName']) {
    fields['courtName'].value = fields['courtName'].value.replace(/^IN\s+THE\s+/i, '').trim();
  } else if (fields['cnr']) {
    const prefix = fields['cnr'].value.slice(0, 6).toUpperCase();
    const mapped = CNR_COURT_PREFIX[prefix];
    if (mapped) {
      setField('courtName', {
        value: mapped,
        confidence: 'check',
        sourcePage: fields['cnr'].sourcePage,
        snippet: `Resolved from CNR prefix ${prefix}`,
      });
    }
  }

  setField('courtroom', findAcrossPages(pages, [
    /(?:Court\s*Room(?:\s*No\.?)?|C\.?R\.?\s*No\.?)[:\s-]+([A-Za-z0-9-]{1,25})/i,
  ]));
  setField('judgeName', findAcrossPages(pages, [
    /(?:Before|Coram|Hon'?ble\s+(?:Shri\.?\s*|Smt\.?\s*|Justice\s+|Judge\s+)|Presiding\s+Officer)[:\s-]+([^\n\r]{3,80})/i,
    /\(\s*([A-Z][A-Za-z.\s]{4,50})\s*\)\s*\n\s*(?:Judge|Ad-?hoc\s+Judge|Civil\s+Judge|Principal\s+Judge)/,
  ]));
  if (fields['judgeName']) {
    fields['judgeName'].value = fields['judgeName'].value.replace(/^(?:Hon'?ble\s+)?(?:Shri\.?\s*|Smt\.?\s*)/i, '').trim();
  }
  setField('jurisdiction', findAcrossPages(pages, [
    /(?:Jurisdiction|District)[:\s-]+([^\n\r]{3,60})/i,
    /\b(?:AT|FOR)\s+(GREATER\s+MUMBAI|MUMBAI|THANE|PUNE|NAVI\s+MUMBAI)\b/i,
  ], 'check'));

  // 3 & 4. Plaintiff & Defendant (explicit labels first, then real Indian Cause Title Versus parser)
  setField('plaintiffName', findAcrossPages(pages, [
    /(?:^|\n)\s*Plaintiff(?:\s*Name)?[:\s-]+([^\n\r,]{3,90})/i,
  ]));
  setField('defendantName', findAcrossPages(pages, [
    /(?:^|\n)\s*(?:Defendant(?:\s*Name)?|Judgment\s+Debtor)[:\s-]+([^\n\r,]{3,90})/i,
  ]));
  setField('defendantHomeAddress', findAcrossPages(pages, [
    /(?:Defendant|Judgment\s+Debtor)[\s\S]{0,220}?(?:Home\s+Address|Residing\s+at|Residential\s+Address)[:\s-]+([^\n\r]{6,180})/i,
  ], 'check'));
  setField('defendantOfficeAddress', findAcrossPages(pages, [
    /(?:Office\s+Address|Working\s+at|Employed\s+at)[:\s-]+([^\n\r]{6,180})/i,
  ], 'check'));

  const causeParties = parseCauseTitleParties(pages);
  setField('plaintiffName', causeParties.plaintiffName);
  setField('plaintiffAddress', causeParties.plaintiffAddress);
  setField('plaintiffOccupation', causeParties.plaintiffOccupation);
  setField('defendantName', causeParties.defendantName);
  setField('defendantHomeAddress', causeParties.defendantHomeAddress);
  setField('defendantOfficeAddress', causeParties.defendantOfficeAddress);
  setField('defendantOccupation', causeParties.defendantOccupation);

  // 5. Advocate
  setField('advocateName', findAcrossPages(pages, [
    /(?:Advocate\s+for\s+(?:the\s+)?Plaintiff|Ld\.?\s*Adv\.?\s+for\s+(?:the\s+)?Plaintiff)[:\s-]+([^\n\r]{3,80}?)(?=\s{2,}|Mobile|Phone|\n|$)/i,
    /(?:Mr\.?|Ms\.?|Mrs\.?|Shri\.?|Adv\.?)\s+([A-Z][A-Za-z.\s]{2,55}),?\s+(?:Ld\.?\s*)?Advocate\s+for\s+(?:the\s+)?Plaintiff/i,
    /(?:Advocate(?:\s*Name)?|Ld\.?\s+Adv\.?)[:\s-]+([^\n\r]{3,80}?)(?=\s{2,}|Mobile|Phone|\n|$)/i,
  ]));
  setField('advocateContact', findAcrossPages(pages, [
    /Advocate[\s\S]{0,140}?(?:Mob(?:ile)?|Phone|Contact)[:\s-]*([+\d\s-]{10,16})/i,
  ], 'check'));

  // 6. Loan (searched in Body pages so Operative ORDER doesn't confuse original terms)
  setField('loanDate', findAcrossPages(bodyPages, [
    new RegExp(String.raw`(?:Loan\s*Date|Date\s+of\s+Loan|Promissory\s+Note\s+dated|Demand\s+Promissory\s+Note\s+dated|Advanced\s+(?:on|dated)|Lent\s+(?:on|dated))[:\s-]+(${DATE_TOKEN_RE})`, 'i'),
  ]));
  setField('originalPrincipal', findAcrossPages(bodyPages, [
    /(?:Original\s+Principal|Principal\s+(?:Loan\s+)?(?:Sum|Amount)(?:\s+of)?|Mool\s+Muddal|Hand\s+Loan\s+of|Loan\s+Amount(?:\s+of)?|Advanced\s+(?:a\s+)?(?:hand\s+loan|sum|amount)\s+of)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)\s*([\d,]+(?:\.\d{1,2})?)/i,
    /(?:Original\s+Principal|Principal\s+Amount|Loan\s+Amount)[:\s-]+(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]));
  setField('agreementInterestRate', findAcrossPages(bodyPages, [
    /(?:Agreement\s+Interest|Original\s+Interest|Contractual\s+Interest|Agreed\s+(?:Rate\s+of\s+)?Interest)[^\n\r]{0,35}?(\d{1,2}(?:\.\d{1,2})?\s*%)/i,
    /(?:interest\s+(?:@|at\s+the\s+rate\s+of))\s*(\d{1,2}(?:\.\d{1,2})?\s*%)\s*(?:p\.?a\.?|per\s+annum)/i,
  ]));

  // 7. Claim
  setField('claimedAmount', findAcrossPages(pages, [
    /(?:Claim(?:ed)?\s+Amount|Suit\s+Claim|Total\s+Claim|Recovery\s+of\s+(?:a\s+)?(?:total\s+)?sum\s+of)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]));
  setField('interestClaimed', findAcrossPages(bodyPages, [
    /(?:Interest\s+Claimed|Accrued\s+Interest|Towards\s+Interest)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ], 'check'));
  setField('claimCalculationDate', findAcrossPages(bodyPages, [
    new RegExp(String.raw`(?:Claim\s+Calculation\s+Date|Calculated\s+up\s*to|Interest\s+till)[:\s-]+(${DATE_TOKEN_RE})`, 'i'),
  ], 'check'));

  // 8 & 9. Judgment & Decree (PRIORITIZE Operative ORDER block at the end of the Judgment!)
  if (operativeOrder) {
    setField('judgmentResult', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:Suit\s+is\s+(?:hereby\s+)?)((?:Ex-?parte\s+)?(?:Partly\s+)?Decreed(?:\s+with\s+costs)?|Dismissed)/i,
      /\b((?:Ex-?parte\s+)?(?:Partly\s+)?Decreed(?:\s+with\s+costs)?|Dismissed)\b/i,
    ]));
    setField('awardedAmount', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:do\s+pay\s+to\s+the\s+plaintiff|directed\s+to\s+pay|awarded\s+amount|decreetal\s+amount|sum\s+of)[^\n\r]{0,30}?(?:Rs\.?|₹|INR)\s*([\d,]+(?:\.\d{1,2})?)/i,
    ]));
    setField('decreePrincipal', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:on\s+(?:the\s+)?principal\s+(?:sum|amount)(?:\s+of)?|decree\s+principal|principal\s+sum\s+adjudged)[^\n\r]{0,25}?(?:Rs\.?|₹|INR)\s*([\d,]+(?:\.\d{1,2})?)/i,
    ]));
    setField('courtInterestRate', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:interest\s+(?:@|at\s+the\s+rate\s+of)|future\s+interest\s+(?:@|at\s+the\s+rate\s+of)|court\s+interest)[^\n\r]{0,25}?(\d{1,2}(?:\.\d{1,2})?\s*%)/i,
    ]));
    setField('judgmentDate', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      new RegExp(String.raw`(?:Dated\s+this|Pronounced\s+(?:in\s+open\s+court\s+)?on|Date\s+of\s+Judgment|Judgment\s*Date|Date)[:\s-]+(${DATE_TOKEN_RE})`, 'i'),
    ]));
    setField('paymentPeriod', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:within\s+(?:a\s+period\s+of\s+)?|payment\s+period[:\s-]+)(\d{1,3}\s*(?:days?|months?)|(?:one|two|three|six)\s+months?)/i,
    ], 'check'));
    setField('courtCosts', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:costs?\s+(?:of\s+the\s+suit|awarded|quantified\s+at)?|pay\s+costs?\s+of)[^\n\r]{0,25}?(?:Rs\.?|₹|INR)\s*([\d,]+(?:\.\d{1,2})?)/i,
    ]));
  }

  // Fallback Judgment/Decree search across all pages if no standalone ORDER block existed
  setField('judgmentDate', findAcrossPages(pages, [
    new RegExp(String.raw`(?:Judgment\s*Date|Date\s+of\s+Judgment|Date\s+of\s+Decision|Pronounced\s+on|Decided\s+on|Delivered\s+on|Dated\s+this)[:\s-]+(${DATE_TOKEN_RE})`, 'i'),
  ]));
  setField('judgmentResult', findAcrossPages(pages, [
    /(?:Result|Order|Suit\s+is(?:\s+hereby)?)[:\s-]+((?:Ex-?parte\s+)?(?:Partly\s+)?Decreed(?:\s+with\s+costs)?|Dismissed)/i,
  ]));
  setField('awardedAmount', findAcrossPages(pages, [
    /(?:Awarded\s+Amount|Decreetal\s+Amount|Directed\s+to\s+pay)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]));
  setField('decreeDate', findAcrossPages(pages, [
    new RegExp(String.raw`(?:Decree\s*Date|Date\s+of\s+Decree)[:\s-]+(${DATE_TOKEN_RE})`, 'i'),
  ]));
  setField('decreePrincipal', findAcrossPages(pages, [
    /(?:Decree\s+Principal|Principal\s+Sum\s+Adjudged)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]));
  setField('courtInterestRate', findAcrossPages(pages, [
    /(?:Court\s+Interest|Future\s+Interest|Awarded\s+Interest)[^\n\r]{0,25}?(\d{1,2}(?:\.\d{1,2})?\s*%)/i,
  ]));

  // Cross-fill claimedAmount from awardedAmount (as check) if Plaint claim wasn't separately labeled
  if (!fields['claimedAmount'] && fields['awardedAmount']) {
    setField('claimedAmount', { ...fields['awardedAmount'], confidence: 'check' });
  }
  if (!fields['originalPrincipal'] && fields['decreePrincipal']) {
    setField('originalPrincipal', { ...fields['decreePrincipal'], confidence: 'check' });
  }

  // 10. Deadlines
  setField('paymentPeriod', findAcrossPages(pages, [
    /(?:within\s+(?:a\s+period\s+of\s+)?|payment\s+period[:\s-]+)(\d{1,3}\s*(?:days?|months?)|(?:one|two|three|six)\s+months?)/i,
  ], 'check'));

  // 11. Evidence & Exhibits
  const exhibitMatches = Array.from(
    fullText.matchAll(/\b(?:Exh(?:ibit)?\.?\s*(?:No\.?\s*)?[A-Za-z0-9/-]+|Ex\.\s*\d+)\b/gi),
  ).map((x) => x[0].replace(/\s+/g, ' ').trim());
  if (exhibitMatches.length > 0) {
    setField('exhibitNumbers', {
      value: Array.from(new Set(exhibitMatches)).join(', '),
      confidence: 'check',
      sourcePage: 1,
      snippet: exhibitMatches.slice(0, 6).join(', '),
    });
  }

  // 12. Legal Notice
  setField('noticeDate', findAcrossPages(pages, [
    new RegExp(String.raw`(?:Legal\s+Notice\s+dated|Demand\s+Notice\s+dated|Advocate'?s?\s+Notice\s+dated|Notice\s+Date)[:\s-]+(${DATE_TOKEN_RE})`, 'i'),
  ], 'check'));
  setField('noticeServiceInfo', findAcrossPages(pages, [
    /(?:Notice\s+Service|RPAD|Registered\s+Post|Served\s+on)[:\s-]+([^\n\r]{4,90})/i,
  ], 'check'));

  // 13. Court Costs
  setField('courtCosts', findAcrossPages(pages, [
    /(?:Court\s+Costs?|Costs?\s+of\s+the\s+Suit|Awarded\s+Costs?)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ]));

  // Normalize & validate extracted dates via Rust WASM calendar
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
    if (code !== 0) warnings.push(`Date chronology warning: ${label} (${a} vs ${b})`);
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

  const recoveryRows =
    documentType === 'Recovery' || /\brecovery\s+statement\b|\bchallan\b|\bcourt\s+deposit\b/i.test(fullText)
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

export function reviewDraftConflicts(
  existingCase: LegalCase,
  draft: PdfImportDraft,
): ConflictItem[] {
  const conflicts: ConflictItem[] = [];
  const compare = (key: string, label: string, current: string | undefined): void => {
    const incoming = draft.fields[key];
    if (!incoming || !current) return;
    if (current.trim().toLowerCase() !== incoming.value.trim().toLowerCase()) {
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
