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

export interface DecodedCnr {
  normalized: string;
  stateCode: string;
  districtCode: string;
  establishmentCode: string;
  courtCode: string;
  filingYear: number;
  courtName?: string;
}

interface ScoredCandidate {
  value: string;
  score: number;
  confidence: FieldConfidence;
  sourcePage: number;
  snippet: string;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

// Official eCourts CIS 6-character Court Establishment Codes (Maharashtra + Mumbai focus)
const CNR_COURT_PREFIX: Record<string, string> = {
  MHCC01: 'Bombay City Civil Court at Greater Mumbai',
  MHCC02: 'Bombay City Civil Court (Dindoshi), Mumbai',
  MHCC04: 'Bombay City Civil Court (Mazgaon), Mumbai',
  MHSC01: 'Court of Small Causes, Mumbai',
  MHSC02: 'Court of Small Causes (Bandra), Mumbai',
  MHHC01: 'High Court of Judicature at Bombay',
  HCBM01: 'High Court of Judicature at Bombay (Appellate Side)',
  HCBM02: 'High Court of Judicature at Bombay (Original Side)',
  MHTH01: 'District and Sessions Court, Thane',
  MHTH02: 'Civil Court Senior Division, Thane',
  MHPU01: 'District and Sessions Court, Pune',
  MHPU02: 'Civil Court Senior Division, Pune',
  MHNS01: 'District and Sessions Court, Nashik',
  MHNG01: 'District and Sessions Court, Nagpur',
  MHAU01: 'District and Sessions Court, Chhatrapati Sambhajinagar',
  MHKP01: 'District and Sessions Court, Kolhapur',
  MHRA01: 'District and Sessions Court, Raigad (Alibag)',
  MHPA01: 'District and Sessions Court, Palghar',
};

// Handles standard Indian dates + PDF.js superscript splits ("23 rd November, 2026", "1 st September 1995")
const DATE_TOKEN_RE = String.raw`(?:\d{1,2}\s*(?:st|nd|rd|th)?\s+(?:day\s+of\s+)?(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?),?\s+\d{4}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}\s*(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})`;

// Handles both numeric % and words ("9 percent", "18 per cent")
const RATE_TOKEN_RE = String.raw`(\d{1,2}(?:\.\d{1,2})?)\s*(?:%|per\s*cent|percent)`;

export function normalizeLegalText(raw: string): string {
  const devanagariDigits = '०१२३४५६७८९';
  return raw
    .replace(/[०-९]/g, (ch) => String(devanagariDigits.indexOf(ch)))
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\r\n?/g, '\n');
}

/**
 * Decodes 16-char Indian eCourts CNR (supports hyphenated/spaced printouts like MHCC01-014522-2024).
 */
export function decodeCnr(raw: string): DecodedCnr | null {
  const cleaned = normalizeLegalText(raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z]{4}\d{12}$/.test(cleaned)) return null;
  const courtCode = cleaned.slice(0, 6);
  const filingYear = Number(cleaned.slice(12, 16));
  if (filingYear < 1950 || filingYear > 2100) return null;
  return {
    normalized: cleaned,
    stateCode: cleaned.slice(0, 2),
    districtCode: cleaned.slice(2, 4),
    establishmentCode: cleaned.slice(4, 6),
    courtCode,
    filingYear,
    courtName: CNR_COURT_PREFIX[courtCode],
  };
}

/**
 * Parses Indian English currency words ("Two Lakhs Eighty Thousand") into integer Rupees for OCR cross-validation.
 */
export function parseIndianWordsToRupees(phrase: string): number | null {
  const ones: Record<string, number> = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
    seventeen: 17, eighteen: 18, nineteen: 19,
  };
  const tens: Record<string, number> = {
    twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  };

  const tokens = normalizeLegalText(phrase)
    .toLowerCase()
    .replace(/[^a-z\s-]/g, ' ')
    .replace(/-/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !['rupees', 'rs', 'only', 'and', 'inr'].includes(w));

  if (tokens.length === 0) return null;
  let total = 0;
  let current = 0;
  let matchedAny = false;

  for (const w of tokens) {
    if (w in ones) {
      current += ones[w]!;
      matchedAny = true;
    } else if (w in tens) {
      current += tens[w]!;
      matchedAny = true;
    } else if (w === 'hundred') {
      current = (current || 1) * 100;
      matchedAny = true;
    } else if (w === 'thousand') {
      total += (current || 1) * 1_000;
      current = 0;
      matchedAny = true;
    } else if (w === 'lakh' || w === 'lakhs' || w === 'lac' || w === 'lacs') {
      total += (current || 1) * 100_000;
      current = 0;
      matchedAny = true;
    } else if (w === 'crore' || w === 'crores') {
      total += (current || 1) * 10_000_000;
      current = 0;
      matchedAny = true;
    } else if (w === 'paise' || w === 'paisa') {
      break;
    }
  }
  if (!matchedAny) return null;
  total += current;
  return total > 0 ? total : null;
}

export function normalizeIndianDate(raw: string): { iso: string | null; warning?: string } {
  const s = normalizeLegalText(raw)
    .trim()
    .replace(/(\d{1,2})\s+(st|nd|rd|th)\b/gi, '$1$2')
    .replace(/\s+/g, ' ');

  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (!isValidDate(y, mo, d)) return { iso: null, warning: `Invalid date detected: ${raw}` };
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }

  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) {
    const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
    if (!isValidDate(y, mo, d)) return { iso: null, warning: `Invalid date detected: ${raw}` };
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }

  m = /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:day\s+of\s+)?([A-Za-z]+),?\s+(\d{4})$/i.exec(s);
  if (m) {
    const d = Number(m[1]);
    const mo = MONTH_MAP[(m[2] ?? '').toLowerCase()] ?? 0;
    const y = Number(m[3]);
    if (!isValidDate(y, mo, d)) return { iso: null, warning: `Invalid date detected: ${raw}` };
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }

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
  const m = new RegExp(RATE_TOKEN_RE, 'i').exec(normalizeLegalText(raw));
  if (!m) return null;
  const bps = Math.round(Number(m[1]) * 100);
  if (validateFinancialBounds(0, bps) !== 0) return null;
  return bps;
}

function normalizeRateDisplay(raw: string): string {
  const m = new RegExp(RATE_TOKEN_RE, 'i').exec(raw);
  return m ? `${m[1]}%` : raw.trim();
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
      (has(/\bjudgm?ent\b|j\s+u\s+d\s+g\s+m\s+e\s+n\s+t/) ? 5 : 0) +
      (has(/\bjudgment\s*date\b|\bpronounced\s+(?:in\s+open\s+court|on)\b|\bdelivered\s+on\b|\bdictated\s+and\s+pronounced\b|o\s+r\s+d\s+e\s+r/) ? 3 : 0) +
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

function collectCandidates(
  pages: PageText[],
  weightedPatterns: Array<{ re: RegExp; weight: number; confidence?: FieldConfidence }>,
): ScoredCandidate[] {
  const out: ScoredCandidate[] = [];
  for (const page of pages) {
    for (const { re, weight, confidence = 'high' } of weightedPatterns) {
      const m = re.exec(page.text);
      if (!m || !m[1]) continue;
      const val = m[1].replace(/\s+/g, ' ').replace(/[.,;:-]+$/, '').trim();
      if (!val) continue;
      const start = Math.max(0, m.index - 24);
      const end = Math.min(page.text.length, m.index + m[0].length + 44);
      const pageBoost = page.pageNumber <= 2 ? 4 : 0;
      const ocrPenalty = page.usedOcr ? 6 : 0;
      out.push({
        value: val,
        score: weight + pageBoost - ocrPenalty,
        confidence: page.usedOcr && confidence === 'high' ? 'check' : confidence,
        sourcePage: page.pageNumber,
        snippet: page.text.slice(start, end).replace(/\s+/g, ' ').trim(),
      });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

function pickBest(
  pages: PageText[],
  weightedPatterns: Array<{ re: RegExp; weight: number; confidence?: FieldConfidence }>,
): ExtractedField<string> | null {
  const top = collectCandidates(pages, weightedPatterns)[0];
  if (!top) return null;
  return {
    value: top.value,
    confidence: top.confidence,
    sourcePage: top.sourcePage,
    snippet: top.snippet,
  };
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
        const end = Math.min(text.length, m.index + m[0].length + 44);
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
 * Locates Operative ORDER block (handles "O R D E R", ": O R D E R :", "FINAL ORDER").
 */
function locateOperativeOrder(pages: PageText[]): { text: string; pageNumber: number; usedOcr: boolean } | null {
  const orderRe = /(?:^|\n)\s*:?\s*(?:FINAL\s+)?O\s*R\s*D\s*E\s*R\s*:?\s*(?:\n|$)/i;
  for (let i = pages.length - 1; i >= 0; i--) {
    const p = pages[i]!;
    const idx = p.text.search(orderRe);
    if (idx >= 0) {
      const combined = [p.text.slice(idx), ...pages.slice(i + 1).map((x) => x.text)].join('\n');
      return { text: combined, pageNumber: p.pageNumber, usedOcr: p.usedOcr };
    }
  }
  return null;
}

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
  const defEndIdx = afterVsFull.search(/(?:\.{2,}\s*Defendants?\b|\bAppearances?\b|\bCORAM\b|:?\s*J\s*U\s*D\s*G\s*M\s*E\s*N\s*T\s*:?|\bLd\.?\s*Adv)/i);
  const defBlock = defEndIdx > 0 ? afterVsFull.slice(0, defEndIdx) : afterVsFull.slice(0, 950);

  const plStartMatch = /(?:CNR\s*(?:No\.?)?[^\n]*\n|(?:SUIT|DARKHAST|APPLICATION)\s+NO\.?[^\n]*\n|Between\s*:?\s*\n)/gi;
  let plStart = 0;
  let pm: RegExpExecArray | null;
  while ((pm = plStartMatch.exec(beforeVs)) !== null) {
    plStart = pm.index + pm[0].length;
  }
  const plBlockRaw = beforeVs.slice(plStart).replace(/\.{2,}\s*Plaintiffs?(?:\s*\/\s*Decree\s+Holder)?\b[\s\S]*$/i, '').trim();

  const pickPartyName = (block: string): string | null => {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length >= 3 && !/^(?:IN\s+THE|BEFORE|CORAM|CNR|CASE|SUIT|AT\s+MUMBAI|AT\s+GREATER|\d+\.|OR\b|Exhibit)/i.test(l));
    for (const line of lines) {
      const cleaned = line
        .replace(/^(?:\d+\s*[.)]\s*)/, '')
        .replace(/,?\s*(?:Age|Aged|Adult|Occ(?:upation)?|R\/at|Residing)[\s\S]*$/i, '')
        .replace(/\.{2,}\s*(?:Plaintiff|Defendant|Decree\s+Holder|Judgment\s+Debtor)[\s\S]*$/i, '')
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
  const monthField = pickBest(normPages, [
    { re: /(?:Salary\s+Month|Pay\s+Period|For\s+the\s+Month\s+of)[:\s-]+([A-Za-z]+\s+\d{4}|\d{4}-\d{2})/i, weight: 90 },
  ]);
  const netRaw = pickBest(normPages, [
    { re: /(?:Net\s+Pay|Net\s+Salary|Take\s+Home)[:\s-]+(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i, weight: 90 },
  ]);
  const employer = pickBest(normPages, [
    { re: /(?:Employer|Company|Organisation|Organization|Office\s+Name)[:\s-]+([^\n\r]{3,90})/i, weight: 85 },
  ]);
  const dept = pickBest(normPages, [
    { re: /(?:Department|Dept\.?)[:\s-]+([^\n\r]{2,80})/i, weight: 85 },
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
  return s
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bOf\b/g, 'of');
}

/**
 * Super-Intelligent 13-Section Indian Civil Court Extractor v3.0 (Multi-Candidate Scored Engine).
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

  const operativeOrder = locateOperativeOrder(pages);
  const bodyPages = operativeOrder
    ? pages.map((p) => {
        if (p.pageNumber < operativeOrder.pageNumber) return p;
        if (p.pageNumber === operativeOrder.pageNumber) {
          const idx = p.text.search(/(?:^|\n)\s*:?\s*(?:FINAL\s+)?O\s*R\s*D\s*E\s*R\s*:?\s*(?:\n|$)/i);
          return idx >= 0 ? { ...p, text: p.text.slice(0, idx) } : p;
        }
        return { ...p, text: '' };
      })
    : pages;

  // 1. Case Identity — CNR (supports hyphenated MHCC01-000202-2018 & compact MHCC010145222024)
  const rawCnr = pickBest(pages, [
    { re: /(?:CNR\s*(?:No\.?|Number)?\s*[:.-]*\s*)([A-Z]{4}\s*-?\s*\d{2}\s*-?\s*\d{6}\s*-?\s*\d{4})/i, weight: 100 },
    { re: /\b([A-Z]{4}\d{12})\b/, weight: 85 },
  ]);
  let decodedCnr: DecodedCnr | null = null;
  if (rawCnr) {
    decodedCnr = decodeCnr(rawCnr.value);
    if (decodedCnr) {
      setField('cnr', { ...rawCnr, value: decodedCnr.normalized });
    } else {
      setField('cnr', { ...rawCnr, confidence: 'check' });
      warnings.push(`CNR format requires verification: ${rawCnr.value}`);
    }
  }

  // Case Number (supports "NO.797 OF 2019", "NO. 847 OF 2024", "Case No: SCS/247/2024", "EXECUTION APPLICATION NO. 502 OF 2017")
  setField('caseNumber', pickBest(pages, [
    { re: /(?:Case\s*No\.?)[:\s-]+([A-Za-z0-9./-]+(?:\s+of\s+\d{4})?)/i, weight: 95 },
    { re: /\b((?:Commercial\s+)?(?:Summary|Special|Regular|Short\s+Cause)\s+(?:Civil\s+)?Suit\s*(?:No\.?|Number)?\s*[:.-]?\s*\d+\s*(?:of|\/)\s*\d{4})/i, weight: 92 },
    { re: /\b((?:S\.?C\.?\s*Suit|R\.?C\.?S\.?|S\.?C\.?S\.?|Regular\s+Darkhast|Special\s+Darkhast|Execution\s+Application)\s*(?:No\.?|Number)?\s*[:.-]?\s*\d+\s*(?:of|\/)\s*\d{4})/i, weight: 90 },
    { re: /(?:Suit\s*No\.?|SCS\s*No\.?|RCS\s*No\.?)[:\s-]+([A-Za-z0-9./-]+(?:\s+of\s+\d{4})?)/i, weight: 75 },
  ]));

  const rawCaseType = pickBest(pages, [
    { re: /(?:Case\s*Type|Nature\s+of\s+Suit)[:\s-]+([^\n\r]{3,60}?)(?=\s{2,}|Case\s*No|\n|$)/i, weight: 95 },
    { re: /\b(Commercial\s+Summary\s+Suit|Summary\s+Civil\s+Suit|Summary\s+Suit|Special\s+Civil\s+Suit|Regular\s+Civil\s+Suit|Short\s+Cause\s+Suit|Commercial\s+Suit|Execution\s+Darkhast|Regular\s+Darkhast|Special\s+Darkhast|Execution\s+Application)\b/i, weight: 88 },
  ]);
  if (rawCaseType) {
    setField('caseType', { ...rawCaseType, value: normalizeSuitTypeLabel(rawCaseType.value) });
  }

  setField('filingDate', pickBest(pages, [
    { re: new RegExp(String.raw`(?:Filing\s*Date|Date\s+of\s+Filing|Date\s+of\s+Institution|Instituted\s+on|Presented\s+on|Suit\s+filed\s+on|Filed\s+on)[:\s-]+(${DATE_TOKEN_RE})`, 'i'), weight: 95 },
  ]));
  setField('registrationDate', pickBest(pages, [
    { re: new RegExp(String.raw`(?:Registration\s*Date|Date\s+of\s+Registration|Registered\s+on)[:\s-]+(${DATE_TOKEN_RE})`, 'i'), weight: 95 },
  ]));

  // 2. Court Details (Mumbai City Civil Court at Greater Bombay / Mumbai + CNR establishment decoder fallback)
  const rawCourt = pickBest(pages, [
    { re: /(?:IN\s+THE\s+COURT\s+OF\s+(?:THE\s+)?)([^\n\r]{5,110}(?:\n\s*(?:AT|FOR)\s+[A-Za-z ,]{3,45})?)/i, weight: 95 },
    { re: /\bIN\s+THE\s+((?:HON'?BLE\s+)?(?:BOMBAY\s+)?(?:CITY\s+CIVIL|SMALL\s+CAUSES|HIGH|DISTRICT|COMMERCIAL)\s+COURT[^\n\r]{0,90}(?:\n\s*(?:AT|FOR)\s+[A-Za-z ,]{3,45})?)/i, weight: 92 },
    { re: /(?:Court\s*Name)[:\s-]+([^\n\r]{5,110})/i, weight: 88 },
  ]);
  if (rawCourt) {
    setField('courtName', { ...rawCourt, value: rawCourt.value.replace(/^HON'?BLE\s+/i, '').trim() });
  } else if (decodedCnr?.courtName && fields['cnr']) {
    setField('courtName', {
      value: decodedCnr.courtName,
      confidence: 'check',
      sourcePage: fields['cnr'].sourcePage,
      snippet: `Auto-decoded from CNR ${decodedCnr.courtCode}`,
    });
  }

  setField('courtroom', pickBest(pages, [
    { re: /\(\s*C\.?\s*R\.?\s*NO\.?\s*[:.-]?\s*([A-Za-z0-9-]{1,20})\s*\)/i, weight: 95 },
    { re: /(?:Court\s*Room(?:\s*No\.?)?|C\.?\s*R\.?\s*No\.?)[:\s.-]+([A-Za-z0-9-]{1,20})/i, weight: 90 },
  ]));

  const rawJudge = pickBest(pages, [
    { re: /(?:CORAM|Before)\s*[:.-]\s*(?:(?:HIS|HER)\s+HONOUR\s+JUDGE\.?\s*)?(?:Hon'?ble\s+)?(?:Shri\.?\s*|Smt\.?\s*|Justice\s+|Judge\s+)?([A-Z][A-Za-z.\s]{3,55}?)(?=\s*(?:\(?\s*C\.?R\.?|COURT\s+ROOM|Ad-?hoc|DATE\s*:|$|\n))/i, weight: 96 },
    { re: /(?:Hon'?ble\s+(?:Shri\.?\s*|Smt\.?\s*|Justice\s+|Judge\s+)|Presiding\s+Officer)[:\s-]+([^\n\r]{3,75})/i, weight: 88 },
    { re: /\(\s*([A-Z][A-Za-z.\s]{4,50})\s*\)\s*\n\s*(?:Judge|Ad-?hoc\s+Judge|Civil\s+Judge|Principal\s+Judge)/, weight: 82 },
  ]);
  if (rawJudge) {
    setField('judgeName', {
      ...rawJudge,
      value: rawJudge.value.replace(/^(?:(?:HIS|HER)\s+HONOUR\s+JUDGE\.?\s*|Hon'?ble\s+|Shri\.?\s*|Smt\.?\s*|Judge\s+)+/i, '').trim(),
    });
  }

  setField('jurisdiction', pickBest(pages, [
    { re: /(?:Jurisdiction|District)[:\s-]+([^\n\r]{3,60})/i, weight: 90, confidence: 'check' },
    { re: /\b(?:AT|FOR)\s+(GREATER\s+BOMBAY|GREATER\s+MUMBAI|BOMBAY|MUMBAI|THANE|PUNE|NAVI\s+MUMBAI)\b/i, weight: 75, confidence: 'check' },
  ]));

  // 3 & 4. Plaintiff & Defendant (explicit labels + real Indian Versus Cause Title blocks)
  setField('plaintiffName', pickBest(pages, [
    { re: /(?:^|\n)\s*Plaintiff(?:\s*Name)?[:\s-]+([^\n\r,]{3,90})/i, weight: 92 },
  ]));
  setField('defendantName', pickBest(pages, [
    { re: /(?:^|\n)\s*(?:Defendant(?:\s*Name)?|Judgment\s+Debtor)[:\s-]+([^\n\r,]{3,90})/i, weight: 92 },
  ]));
  setField('defendantHomeAddress', pickBest(pages, [
    { re: /(?:Defendant|Judgment\s+Debtor)[\s\S]{0,220}?(?:Home\s+Address|Residing\s+at|Residential\s+Address)[:\s-]+([^\n\r]{6,180})/i, weight: 85, confidence: 'check' },
  ]));
  setField('defendantOfficeAddress', pickBest(pages, [
    { re: /(?:Office\s+Address|Working\s+at|Employed\s+at)[:\s-]+([^\n\r]{6,180})/i, weight: 85, confidence: 'check' },
  ]));

  const causeParties = parseCauseTitleParties(pages);
  setField('plaintiffName', causeParties.plaintiffName);
  setField('plaintiffAddress', causeParties.plaintiffAddress);
  setField('plaintiffOccupation', causeParties.plaintiffOccupation);
  setField('defendantName', causeParties.defendantName);
  setField('defendantHomeAddress', causeParties.defendantHomeAddress);
  setField('defendantOfficeAddress', causeParties.defendantOfficeAddress);
  setField('defendantOccupation', causeParties.defendantOccupation);

  // 5. Advocate
  setField('advocateName', pickBest(pages, [
    { re: /(?:Advocate\s+for\s+(?:the\s+)?Plaintiff|Ld\.?\s*Adv\.?\s+for\s+(?:the\s+)?Plaintiff)[:\s-]+([^\n\r]{3,80}?)(?=\s{2,}|Mobile|Phone|\n|$)/i, weight: 95 },
    { re: /(?:Mr\.?|Ms\.?|Mrs\.?|Shri\.?|Adv\.?)\s+([A-Z][A-Za-z.\s]{2,55}),?\s+(?:learned\s+counsel|Ld\.?\s*Advocate|Advocate)\s+(?:appearing\s+)?for\s+(?:the\s+)?Plaintiff/i, weight: 92 },
    { re: /(?:Advocate(?:\s*Name)?|Ld\.?\s+Adv\.?)[:\s-]+([^\n\r]{3,80}?)(?=\s{2,}|Mobile|Phone|\n|$)/i, weight: 78 },
  ]));
  setField('advocateContact', pickBest(pages, [
    { re: /Advocate[\s\S]{0,140}?(?:Mob(?:ile)?|Phone|Contact)[:\s-]*([+\d\s-]{10,16})/i, weight: 85, confidence: 'check' },
  ]));

  // 6. Loan (Body narration only — never confused with Operative Order terms)
  setField('loanDate', pickBest(bodyPages, [
    { re: new RegExp(String.raw`(?:Loan\s*Date|Date\s+of\s+Loan|Promissory\s+Note\s+dated|Demand\s+Promissory\s+Note\s+dated|Loan\s+Agreement\s+dated|Advanced\s+(?:on|dated)|Lent\s+(?:on|dated))[:\s-]+(${DATE_TOKEN_RE})`, 'i'), weight: 92 },
  ]));
  setField('originalPrincipal', pickBest(bodyPages, [
    { re: /(?:Original\s+Principal|Principal\s+(?:Loan\s+)?(?:Sum|Amount)(?:\s+of)?|Mool\s+Muddal|Hand\s+Loan\s+of|Loan\s+Amount(?:\s+of)?|Advanced\s+(?:a\s+)?(?:hand\s+loan|sum|amount)\s+of)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)\s*([\d,]+(?:\.\d{1,2})?)/i, weight: 95 },
    { re: /(?:Original\s+Principal|Principal\s+Amount|Loan\s+Amount)[:\s-]+(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i, weight: 88 },
  ]));
  const rawOrigRate = pickBest(bodyPages, [
    { re: new RegExp(String.raw`(?:Agreement\s+Interest|Original\s+Interest|Contractual\s+Interest|Agreed\s+(?:Rate\s+of\s+)?Interest)[^\n\r]{0,35}?${RATE_TOKEN_RE}`, 'i'), weight: 95 },
    { re: new RegExp(String.raw`(?:interest\s+(?:@|at\s+the\s+rate\s+of))\s*${RATE_TOKEN_RE}\s*(?:p\.?a\.?|per\s+annum)`, 'i'), weight: 86 },
  ]);
  if (rawOrigRate) {
    setField('agreementInterestRate', { ...rawOrigRate, value: normalizeRateDisplay(`${rawOrigRate.value}%`) });
  }

  // 7. Claim
  setField('claimedAmount', pickBest(pages, [
    { re: /(?:Claim(?:ed)?\s+Amount|Suit\s+Claim|Total\s+Claim|Recovery\s+of\s+(?:a\s+)?(?:total\s+)?(?:sum|amount)\s+of)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i, weight: 94 },
  ]));
  setField('interestClaimed', pickBest(bodyPages, [
    { re: /(?:Interest\s+Claimed|Accrued\s+Interest|Towards\s+Interest)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i, weight: 88, confidence: 'check' },
  ]));
  setField('claimCalculationDate', pickBest(bodyPages, [
    { re: new RegExp(String.raw`(?:Claim\s+Calculation\s+Date|Calculated\s+up\s*to|Interest\s+till)[:\s-]+(${DATE_TOKEN_RE})`, 'i'), weight: 85, confidence: 'check' },
  ]));

  // 8 & 9. Judgment & Decree (PRIORITIZE Operative : O R D E R : block)
  if (operativeOrder) {
    setField('judgmentResult', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:Suit\s+(?:No\.?\s*[\d/of\s]+\s+)?is\s+(?:hereby\s+)?)((?:Ex-?parte\s+)?(?:Partly\s+)?Decreed(?:\s+with\s+costs)?|Dismissed)/i,
      /\b((?:Ex-?parte\s+)?(?:Partly\s+)?Decreed(?:\s+with\s+costs)?|Dismissed)\b/i,
    ]));
    setField('awardedAmount', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:do\s+pay\s+to\s+the\s+plaintiff|directed\s+to\s+pay|awarded\s+amount|decreetal\s+amount|sum\s+of)[^\n\r]{0,30}?(?:Rs\.?|₹|INR)\s*([\d,]+(?:\.\d{1,2})?)/i,
    ]));
    setField('decreePrincipal', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:on\s+(?:the\s+)?principal\s+(?:sum|amount)(?:\s+of)?|decree\s+principal|principal\s+sum\s+adjudged)[^\n\r]{0,25}?(?:Rs\.?|₹|INR)\s*([\d,]+(?:\.\d{1,2})?)/i,
    ]));
    const orderRate = findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      new RegExp(String.raw`(?:future\s+interest|court\s+interest|interest\s+(?:@|at\s+the\s+rate\s+of))[^\n\r]{0,25}?${RATE_TOKEN_RE}`, 'i'),
    ]);
    if (orderRate) {
      setField('courtInterestRate', { ...orderRate, value: normalizeRateDisplay(`${orderRate.value}%`) });
    }
    setField('judgmentDate', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      new RegExp(String.raw`(?:Dated\s+this|Pronounced\s+(?:in\s+open\s+court\s+)?on|Date\s+of\s+pronouncement\s+of\s+Judgment|Date\s+of\s+Judgment|Judgment\s*Date|Date)[:\s-]+(${DATE_TOKEN_RE})`, 'i'),
    ]));
    setField('paymentPeriod', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:within\s+(?:a\s+period\s+of\s+)?|payment\s+period[:\s-]+)(\d{1,3}\s*(?:days?|months?|weeks?)|(?:one|two|three|six|eight)\s+(?:days?|weeks?|months?))/i,
    ], 'check'));
    setField('courtCosts', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:costs?\s+(?:of\s+the\s+suit|awarded|quantified\s+at)?|pay\s+costs?\s+of)[^\n\r]{0,25}?(?:Rs\.?|₹|INR)\s*([\d,]+(?:\.\d{1,2})?)/i,
    ]));
  }

  // Fallback Judgment/Decree search (includes CORAM header "DATE : 14th February, 2020" & "PRONOUNCED ON :")
  setField('judgmentDate', pickBest(pages, [
    { re: new RegExp(String.raw`(?:PRONOUNCED\s+ON|Date\s+of\s+pronouncement\s+of\s+Judgment|Judgment\s*Date|Date\s+of\s+Judgment|Date\s+of\s+Decision|Decided\s+on|Delivered\s+on|Dated\s+this)[:\s-]+(${DATE_TOKEN_RE})`, 'i'), weight: 95 },
    { re: new RegExp(String.raw`(?:CORAM[\s\S]{0,160}?DATE)\s*[:.-]\s*(${DATE_TOKEN_RE})`, 'i'), weight: 90 },
  ]));
  setField('judgmentResult', pickBest(pages, [
    { re: /(?:Result|Order|Suit\s+is(?:\s+hereby)?)[:\s-]+((?:Ex-?parte\s+)?(?:Partly\s+)?Decreed(?:\s+with\s+costs)?|Dismissed)/i, weight: 90 },
  ]));
  setField('awardedAmount', pickBest(pages, [
    { re: /(?:Awarded\s+Amount|Decreetal\s+Amount|Directed\s+to\s+pay)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i, weight: 88 },
  ]));
  setField('decreeDate', pickBest(pages, [
    { re: new RegExp(String.raw`(?:Decree\s*Date|Date\s+of\s+Decree)[:\s-]+(${DATE_TOKEN_RE})`, 'i'), weight: 95 },
  ]));
  setField('decreePrincipal', pickBest(pages, [
    { re: /(?:Decree\s+Principal|Principal\s+Sum\s+Adjudged)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i, weight: 92 },
  ]));
  const rawCourtRate = pickBest(pages, [
    { re: new RegExp(String.raw`(?:Court\s+Interest|Future\s+Interest|Awarded\s+Interest)[^\n\r]{0,25}?${RATE_TOKEN_RE}`, 'i'), weight: 92 },
  ]);
  if (rawCourtRate) {
    setField('courtInterestRate', { ...rawCourtRate, value: normalizeRateDisplay(`${rawCourtRate.value}%`) });
  }

  if (!fields['claimedAmount'] && fields['awardedAmount']) {
    setField('claimedAmount', { ...fields['awardedAmount'], confidence: 'check' });
  }
  if (!fields['originalPrincipal'] && fields['decreePrincipal']) {
    setField('originalPrincipal', { ...fields['decreePrincipal'], confidence: 'check' });
  }

  // 10. Deadlines
  setField('paymentPeriod', pickBest(pages, [
    { re: /(?:within\s+(?:a\s+period\s+of\s+)?|payment\s+period[:\s-]+)(\d{1,3}\s*(?:days?|months?|weeks?)|(?:one|two|three|six|eight)\s+(?:days?|weeks?|months?))/i, weight: 85, confidence: 'check' },
  ]));

  // 11. Evidence & Exhibits (including Maharashtra Money-Lending Form No. 10 & Promissory Note markers)
  const exhibitMatches = Array.from(
    fullText.matchAll(/\b(?:Exh(?:ibit)?\.?\s*-?\s*(?:No\.?\s*)?[A-Za-z0-9/-]+|Ex\.\s*\d+|Form\s+No\.?\s*10)\b/gi),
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
  setField('noticeDate', pickBest(pages, [
    { re: new RegExp(String.raw`(?:Legal\s+Notice\s+dated|Demand\s+Notice\s+dated|Advocate'?s?\s+Notice\s+dated|Notice\s+Date)[:\s-]+(${DATE_TOKEN_RE})`, 'i'), weight: 90, confidence: 'check' },
  ]));
  setField('noticeServiceInfo', pickBest(pages, [
    { re: /(?:Notice\s+Service|RPAD|Registered\s+Post|Affidavit\s+of\s+Service|Served\s+on)[:\s-]+([^\n\r]{4,90})/i, weight: 80, confidence: 'check' },
  ]));

  // 13. Court Costs
  setField('courtCosts', pickBest(pages, [
    { re: /(?:Court\s+Costs?|Costs?\s+of\s+the\s+Suit|Awarded\s+Costs?)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?\s*([\d,]+(?:\.\d{1,2})?)/i, weight: 90 },
  ]));

  // Amount-vs-Words OCR Cross-Verification: checks "Rs. 2,80,000/- (Rupees Two Lakhs Eighty Thousand Only)"
  const amtWordsRe = /(?:Rs\.?|₹|INR)\s*([\d,]+(?:\.\d{1,2})?)\s*(?:\/-)?\s*\(\s*Rupees\s+([A-Za-z\s-]{4,120})\)/gi;
  let awm: RegExpExecArray | null;
  while ((awm = amtWordsRe.exec(fullText)) !== null) {
    const numPaise = parseIndianAmountToPaise(awm[1] ?? '');
    const wordsRupees = parseIndianWordsToRupees(awm[2] ?? '');
    if (numPaise !== null && wordsRupees !== null) {
      const numRupees = Math.round(numPaise / 100);
      if (numRupees !== wordsRupees) {
        warnings.push(`OCR number vs words mismatch: Rs. ${awm[1]} vs Rupees ${awm[2]?.trim()} (verify carefully)`);
      }
    }
  }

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

  // Chronology sanity check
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

  // Amount bounds validation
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
