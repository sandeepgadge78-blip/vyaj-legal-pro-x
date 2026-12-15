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

const DATE_TOKEN_RE = String.raw`(?:\d{1,2}[ \t]*(?:st|nd|rd|th)?[ \t]+(?:day[ \t]+of[ \t]+)?(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?),?[ \t]+\d{4}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[ \t]+\d{1,2}[ \t]*(?:st|nd|rd|th)?,?[ \t]+\d{4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})`;
const RATE_TOKEN_RE = String.raw`(\d{1,2}(?:\.\d{1,2})?)[ \t]*(?:%|per[ \t]*cent|percent)`;

const NON_NAME_STOP_RE = /\b(?:date\s+of|institution|filed|filing|submitted|argued|hereby|directed|prayed|failed|states\s+that|says\s+that|the\s+suit|judgment|order|versus|decree|recovery|interest|principal|rupees|appearing|none\s+for|ex-?parte|inhabitant|aged\s+about|having\s+his|having\s+her|gist\s+of|prayer|affidavit|constituted\s+attorney)\b/i;

export function isPlausiblePersonName(raw: string): boolean {
  const s = raw.trim();
  if (s.length < 3 || s.length > 85) return false;
  if (!/[A-Za-z]/.test(s)) return false;
  if (/\d{4}/.test(s)) return false;
  if (NON_NAME_STOP_RE.test(s)) return false;
  return true;
}

export function normalizeLegalText(raw: string): string {
  const devanagariDigits = '०१२३४५६७८९';
  return raw
    .replace(/[०-९]/g, (ch) => String(devanagariDigits.indexOf(ch)))
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\r\n?/g, '\n');
}

function cleanCapturedAddress(raw: string): string {
  return raw.replace(/\s+/g, ' ').replace(/^(?:address\s+at|at)\s*[:,-]?\s*/i, '').replace(/^[\s:,-]+/, '').replace(/[.,;:-]+$/, '').trim();
}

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
    if (w in ones) { current += ones[w]!; matchedAny = true; }
    else if (w in tens) { current += tens[w]!; matchedAny = true; }
    else if (w === 'hundred') { current = (current || 1) * 100; matchedAny = true; }
    else if (w === 'thousand') { total += (current || 1) * 1_000; current = 0; matchedAny = true; }
    else if (w === 'lakh' || w === 'lakhs' || w === 'lac' || w === 'lacs') { total += (current || 1) * 100_000; current = 0; matchedAny = true; }
    else if (w === 'crore' || w === 'crores') { total += (current || 1) * 10_000_000; current = 0; matchedAny = true; }
    else if (w === 'paise' || w === 'paisa') break;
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
    lum = highContrast ? (lum < threshold ? 0 : 255) : (lum < 80 ? 0 : lum > 220 ? 255 : lum);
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
  weightedPatterns: Array<{
    re: RegExp;
    weight: number;
    confidence?: FieldConfidence;
    validate?: (val: string) => boolean;
  }>,
): ScoredCandidate[] {
  const out: ScoredCandidate[] = [];
  for (const page of pages) {
    for (const { re, weight, confidence = 'high', validate } of weightedPatterns) {
      const m = re.exec(page.text);
      if (!m || !m[1]) continue;
      const val = m[1].replace(/\s+/g, ' ').replace(/[.,;:-]+$/, '').trim();
      if (!val) continue;
      if (validate && !validate(val)) continue;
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
  weightedPatterns: Array<{
    re: RegExp;
    weight: number;
    confidence?: FieldConfidence;
    validate?: (val: string) => boolean;
  }>,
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

function locateOperativeOrder(pages: PageText[]): { text: string; pageNumber: number; usedOcr: boolean } | null {
  const orderRe = /(?:^|\n)[ \t]*:?[ \t]*(?:FINAL[ \t]+)?O[ \t]*R[ \t]*D[ \t]*E[ \t]*R[ \t]*:?[ \t]*(?:\n|$)/i;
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
  constitutedAttorney?: ExtractedField<string>;
  defendantName?: ExtractedField<string>;
  defendantHomeAddress?: ExtractedField<string>;
  defendantOfficeAddress?: ExtractedField<string>;
  defendantOccupation?: ExtractedField<string>;
} {
  const result: ReturnType<typeof parseCauseTitleParties> = {};
  const homeAddrRe = /(?:having\s+(?:his|her|their)\s+(?:office\s+and\s+)?residence\s+(?:address\s+)?at|residence\s+address\s+at|residential\s+address|home\s+address|residing\s+at|r\/at|r\/o)\s*[:,-]?\s*([\s\S]{6,320}?)(?=\s*(?:[.,;]?\s*and\s+also\s+having|\bMob\.?\s*No\.?|\bTel\.?|\.{2,}\s*(?:Defendant|Plaintiff)|\n[ \t]*(?:Defendant|Plaintiff)\.?[ \t]*\n|\boffice\s+address\s+at|\bworking\s+at|\bemployed\s+at|\n\s*\n|$))/i;
  const officeAddrRe = /(?:(?:and\s+also\s+)?having\s+(?:his|her|their)\s+office\s+(?:address\s+)?at|office\s+address\s+at|office\s+address|office\s+at|working\s+(?:as|at)|employed\s+at|service\s+at|also\s+at)\s*[:,-]?\s*([\s\S]{6,320}?)(?=\s*(?:\(?\s*Id\.?\s*No\.?|\.{2,}\s*(?:Defendant|Plaintiff)|\n[ \t]*Defendants?\.?[ \t]*(?:\n|$)|Appearances?|CORAM|JUDGM?ENT|THE\s+PLAINTIFF|\n\s*\n|$))/i;
  const occRe = /(?:Occ(?:upation)?\.?|Designation)[ \t]*[:.-]+[ \t]*([^\n,(]{2,55})/i;

  const pickPartyName = (block: string): string | null => {
    const lines = block.split('\n').map((l) => l.trim()).filter((l) =>
      l.length >= 3 && !/^(?:IN[ \t]+THE|BEFORE|CORAM|CNR|CASE|SUIT|SUMMARY[ \t]+SUIT|CITY[ \t]+CIVIL|COURT[ \t]+ROOM|AT[ \t]+MUMBAI|AT[ \t]+GREATER|FOR[ \t]+GREATER|\d+\.?$|OR\b|Exhibit|U\/O|BOMBAY[ \t]+CITY|VERSUS|V\/S|VS\.?$|THROUGH\s+HER|THROUGH\s+HIS|PLAINTIFF\.?$|DEFENDANT\.?$)/i.test(l),
    );
    for (const line of lines) {
      const cleaned = line
        .replace(/^(?:\d+[ \t]*[.)][ \t]*)/, '')
        .replace(/^(?:Ar\.|Mr\.|Mrs\.|Ms\.|Smt\.|Shri\.?)[ \t]+(?=[A-Z])/i, (m) => (m.toLowerCase().startsWith('ar.') ? 'Mr. ' : m))
        .replace(/,?[ \t]*(?:of[ \t]+Mumb\w*|an[ \t]+adult|Age|Aged|Adult|Occ(?:upation)?|having[ \t]+(?:his|her|their)|R\/at|Residing)[\s\S]*$/i, '')
        .replace(/\.{2,}[ \t]*(?:Plaintiff|Defendant|Decree[ \t]+Holder|Judgment[ \t]+Debtor)[\s\S]*$/i, '')
        .replace(/[.,;:]+$/, '').trim();
      if (isPlausiblePersonName(cleaned)) return cleaned;
    }
    return null;
  };

  let bestWindow: { text: string; pageNumber: number; usedOcr: boolean; richness: number } | null = null;
  for (let i = 0; i < pages.length; i++) {
    const p1 = pages[i]!;
    const p2 = pages[i + 1];
    const combined = p2 ? `${p1.text}\n${p2.text}` : p1.text;
    if (!/\n[ \t]*(?:V[ \t]*E[ \t]*R[ \t]*S[ \t]*U[ \t]*S|Versus|V\/s\.?|Vs\.?)[ \t]*\n/i.test(combined)) continue;
    let richness = 1 + (p1.pageNumber === 1 ? 2 : 0) + (homeAddrRe.test(combined) ? 5 : 0) + (officeAddrRe.test(combined) ? 5 : 0);
    if (!bestWindow || richness > bestWindow.richness) {
      bestWindow = { text: combined, pageNumber: p1.pageNumber, usedOcr: p1.usedOcr || Boolean(p2?.usedOcr), richness };
    }
  }
  if (!bestWindow) return result;

  const { text: causeText, pageNumber: basePage, usedOcr } = bestWindow;
  const versusMatch = /\n[ \t]*(?:V[ \t]*E[ \t]*R[ \t]*S[ \t]*U[ \t]*S|Versus|V\/s\.?|Vs\.?)[ \t]*\n/i.exec(causeText);
  if (!versusMatch) return result;

  const beforeVsRaw = causeText.slice(0, versusMatch.index);
  const afterVsRaw = causeText.slice(versusMatch.index + versusMatch[0].length);

  let plEndInBefore = beforeVsRaw.length;
  let defPrefixFromBefore = '';
  const plMarkerMatch = /(?:^|\n)[ \t]*(?:\.{2,}[ \t]*)?Plaintiffs?\.?[ \t]*(?:\n|$)/i.exec(beforeVsRaw);
  if (plMarkerMatch) {
    const afterPlMarker = beforeVsRaw.slice(plMarkerMatch.index + plMarkerMatch[0].length);
    const pinMatches = Array.from(afterPlMarker.matchAll(/\b\d{3}[ \t]?\d{3}\.?\s*\n/g));
    if (pinMatches.length > 0) {
      const lastPin = pinMatches[pinMatches.length - 1]!;
      const splitOff = plMarkerMatch.index + plMarkerMatch[0].length + (lastPin.index ?? 0) + lastPin[0].length;
      const tail = beforeVsRaw.slice(splitOff).trim();
      if (tail.length >= 4 && !/constituted\s+attorney/i.test(tail)) {
        plEndInBefore = plMarkerMatch.index;
        defPrefixFromBefore = tail + '\n';
      }
    } else {
      plEndInBefore = plMarkerMatch.index;
      if (afterPlMarker.trim().length >= 4 && !/constituted\s+attorney/i.test(afterPlMarker)) {
        defPrefixFromBefore = afterPlMarker.trim() + '\n';
      }
    }
  }

  const plHeaderStartRe = /(?:CNR[ \t]*(?:No\.?)?[^\n]*\n|(?:SUMMARY|SPECIAL|REGULAR|SHORT\s+CAUSE)?[ \t]*(?:SUIT|DARKHAST|APPLICATION)[ \t]+NO\.?[^\n]*\n|U\/O\.?[ \t]*XXXVII[^\n]*\n|Between[ \t]*:?[ \t]*\n)/gi;
  let plStart = 0;
  let pm: RegExpExecArray | null;
  while ((pm = plHeaderStartRe.exec(beforeVsRaw.slice(0, plEndInBefore))) !== null) plStart = pm.index + pm[0].length;
  const plBlockRaw = beforeVsRaw.slice(plStart, plEndInBefore).replace(/\.{2,}[ \t]*Plaintiffs?[\s\S]*$/i, '').trim();

  const poaMatch = /Through\s+(?:her|his|their)\s+(?:duly\s+)?constituted\s+attorney,?\s*\n?\s*(?:Plaintiff\s*\n\s*)?([A-Z][A-Za-z.\s]{3,55}?)(?=\s*(?:of\s+Mumb|\n|,|Aged|Age|an\s+adult|$))/i.exec(beforeVsRaw);
  if (poaMatch?.[1]) {
    const poaName = poaMatch[1].replace(/of\s*Mumb\w*$/i, '').replace(/Gadgeof$/i, 'Gadge').trim();
    if (isPlausiblePersonName(poaName)) result.constitutedAttorney = { value: poaName, confidence: usedOcr ? 'check' : 'high', sourcePage: basePage, snippet: poaMatch[0].replace(/\s+/g, ' ').slice(0, 120) };
  }

  const defCombined = defPrefixFromBefore + afterVsRaw;
  const defEndIdx = defCombined.search(/(?:\.{2,}[ \t]*Defendants?\b|\n[ \t]*Defendants?\.?[ \t]*(?:\n|$)|\bAppearances?\b|\bTHE[ \t]+PLAINTIFF[ \t]+ABOVENAMED\b|\bCORAM\b|:?[ \t]*J[ \t]*U[ \t]*D[ \t]*G[ \t]*M[ \t]*E[ \t]*N[ \t]*T[ \t]*:?)/i);
  const defBlock = defEndIdx > 0 ? defCombined.slice(0, defEndIdx) : defCombined.slice(0, 1300);

  const plName = pickPartyName(plBlockRaw);
  if (plName) result.plaintiffName = { value: plName, confidence: usedOcr ? 'check' : 'high', sourcePage: basePage, snippet: plBlockRaw.slice(0, 140).replace(/\s+/g, ' ') };
  const plHomeM = homeAddrRe.exec(plBlockRaw);
  if (plHomeM?.[1] && cleanCapturedAddress(plHomeM[1]).length >= 6) result.plaintiffAddress = { value: cleanCapturedAddress(plHomeM[1]), confidence: usedOcr ? 'check' : 'high', sourcePage: basePage, snippet: cleanCapturedAddress(plHomeM[1]) };
  const plOcc = findInText(plBlockRaw, basePage, usedOcr, [occRe], 'check');
  if (plOcc) result.plaintiffOccupation = plOcc;

  const defName = pickPartyName(defBlock);
  if (defName) result.defendantName = { value: defName, confidence: usedOcr ? 'check' : 'high', sourcePage: basePage, snippet: defBlock.slice(0, 140).replace(/\s+/g, ' ') };
  const defHomeM = homeAddrRe.exec(defBlock);
  if (defHomeM?.[1] && cleanCapturedAddress(defHomeM[1]).length >= 6) result.defendantHomeAddress = { value: cleanCapturedAddress(defHomeM[1]), confidence: usedOcr ? 'check' : 'high', sourcePage: basePage, snippet: cleanCapturedAddress(defHomeM[1]) };
  const defOffM = officeAddrRe.exec(defBlock);
  if (defOffM?.[1] && cleanCapturedAddress(defOffM[1]).length >= 6) result.defendantOfficeAddress = { value: cleanCapturedAddress(defOffM[1]), confidence: usedOcr ? 'check' : 'high', sourcePage: basePage, snippet: cleanCapturedAddress(defOffM[1]) };
  const defOcc = findInText(defBlock, basePage, usedOcr, [occRe], 'check');
  if (defOcc) result.defendantOccupation = defOcc;

  return result;
}

export function extractRecoveryRowsFromPages(
  pages: PageText[],
  existingRefKeys: Set<string> = new Set(),
): RecoveryRowExtracted[] {
  const rows: RecoveryRowExtracted[] = [];
  const seenInDoc = new Set<string>();
  const rowRe = /(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[^\n\r]{0,90}?(?:Rs\.?|₹|INR)?[ \t]*([\d,]+(?:\.\d{1,2})?)(?:[^\n\r]{0,70}?(?:Ref|UTR|Challan|Receipt|No\.?)[ \t]*[:#-]?[ \t]*([A-Za-z0-9/_-]+))?/gi;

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
    { re: /(?:Salary[ \t]+Month|Pay[ \t]+Period|For[ \t]+the[ \t]+Month[ \t]+of)[ \t]*[:\-][ \t]*([A-Za-z]+[ \t]+\d{4}|\d{4}-\d{2})/i, weight: 90 },
  ]);
  const netRaw = pickBest(normPages, [
    { re: /(?:Net[ \t]+Pay|Net[ \t]+Salary|Take[ \t]+Home)[ \t]*[:\-][ \t]*(?:Rs\.?|₹|INR)?[ \t]*([\d,]+(?:\.\d{1,2})?)/i, weight: 90 },
  ]);
  const employer = pickBest(normPages, [
    { re: /(?:Employer|Company|Organisation|Organization|Office[ \t]+Name)[ \t]*[:\-][ \t]*([^\n\r]{3,90})/i, weight: 85 },
  ]);
  const dept = pickBest(normPages, [
    { re: /(?:Department|Dept\.?)[ \t]*[:\-][ \t]*([^\n\r]{2,80})/i, weight: 85 },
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
  if (/^s\.?c\.?[ \t]*suit$/i.test(s)) return 'Short Cause Suit';
  if (/^sum\.?[ \t]*suit$/i.test(s)) return 'Summary Suit';
  if (/^s\.?c\.?s\.?$/i.test(s)) return 'Special Civil Suit';
  if (/^r\.?c\.?s\.?$/i.test(s)) return 'Regular Civil Suit';
  return s
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bOf\b/g, 'of');
}

/**
 * Super-Intelligent 13-Section Indian Civil Court Extractor v3.1 (Zero Newline-Bleed + Semantic Guard).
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
          const idx = p.text.search(/(?:^|\n)[ \t]*:?[ \t]*(?:FINAL[ \t]+)?O[ \t]*R[ \t]*D[ \t]*E[ \t]*R[ \t]*:?[ \t]*(?:\n|$)/i);
          return idx >= 0 ? { ...p, text: p.text.slice(0, idx) } : p;
        }
        return { ...p, text: '' };
      })
    : pages;

  // 1. Case Identity — CNR
  const rawCnr = pickBest(pages, [
    { re: /(?:CNR[ \t]*(?:No\.?|Number)?[ \t]*[:.-]*[ \t]*)([A-Z]{4}[ \t]*-?[ \t]*\d{2}[ \t]*-?[ \t]*\d{6}[ \t]*-?[ \t]*\d{4})/i, weight: 100 },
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

  // Case Number (supports "SUMMARY SUIT NO. 847 OF 2024", "SUMMARY SUIT NO.797 OF 2019", "S.C. SUIT NO. 847/2024", "Case No: SCS/247/2024")
  setField('caseNumber', pickBest(pages, [
    { re: /(?:Case[ \t]*No\.?)[ \t]*[:\-][ \t]*([A-Za-z0-9./-]+(?:[ \t]+of[ \t]+\d{4})?)/i, weight: 95 },
    { re: /\b((?:Commercial[ \t]+)?(?:Summary|Sum\.?|Special|Regular|Short[ \t]+Cause)[ \t]+(?:Civil[ \t]+)?Suit[ \t]*(?:No\.?|Number)?[ \t]*[:.-]?[ \t]*\d+[ \t]*(?:of|\/)[ \t]*\d{4})/i, weight: 92 },
    { re: /\b((?:S\.?C\.?[ \t]*Suit|R\.?C\.?S\.?|S\.?C\.?S\.?|Regular[ \t]+Darkhast|Special[ \t]+Darkhast|Execution[ \t]+Application|Execution[ \t]+Darkhast)[ \t]*(?:No\.?|Number)?[ \t]*[:.-]?[ \t]*\d+[ \t]*(?:of|\/)[ \t]*\d{4})/i, weight: 90 },
    { re: /(?:Suit[ \t]*No\.?|SCS[ \t]*No\.?|RCS[ \t]*No\.?)[ \t]*[:\-]?[ \t]*([A-Za-z0-9./-]+(?:[ \t]+of[ \t]+\d{4})?)/i, weight: 75 },
  ]));

  const rawCaseType = pickBest(pages, [
    { re: /(?:Case[ \t]*Type|Nature[ \t]+of[ \t]+Suit)[ \t]*[:\-][ \t]*([^\n\r]{3,60}?)(?=[ \t]{2,}|Case[ \t]*No|\n|$)/i, weight: 95 },
    { re: /\b(Commercial[ \t]+Summary[ \t]+Suit|Summary[ \t]+Civil[ \t]+Suit|Summary[ \t]+Suit|Sum\.?[ \t]+Suit|Special[ \t]+Civil[ \t]+Suit|Regular[ \t]+Civil[ \t]+Suit|Short[ \t]+Cause[ \t]+Suit|S\.?C\.?[ \t]+Suit|Commercial[ \t]+Suit|Execution[ \t]+Darkhast|Regular[ \t]+Darkhast|Special[ \t]+Darkhast|Execution[ \t]+Application)\b/i, weight: 88 },
  ]);
  if (rawCaseType) {
    setField('caseType', { ...rawCaseType, value: normalizeSuitTypeLabel(rawCaseType.value) });
  }

  setField('filingDate', pickBest(pages, [
    { re: new RegExp(String.raw`(?:Suit[ \t]+Lodged[ \t]+on|Filing[ \t]*Date|Date[ \t]+of[ \t]+Filing|Date[ \t]+of[ \t]+Institution|Date[ \t]+of[ \t]+Presentation|Instituted[ \t]+on|Presented[ \t]+on|Lodged[ \t]+on|Suit[ \t]+(?:filed|lodged)[ \t]+on|Filed[ \t]+on)[\s:|-]{1,14}(${DATE_TOKEN_RE})`, 'i'), weight: 96 },
  ]));
  setField('registrationDate', pickBest(pages, [
    { re: new RegExp(String.raw`(?:Suit[ \t]+Admitted[ \t]+on|Registration[ \t]*Date|Date[ \t]+of[ \t]+Registration|Registered[ \t]+on|Admitted[ \t]+on)[\s:|-]{1,14}(${DATE_TOKEN_RE})`, 'i'), weight: 96 },
  ]));

  // 2. Court Details (text match first + CNR Establishment Code auto-fallback)
  const rawCourt = pickBest(pages, [
    { re: /(?:IN[ \t]+THE[ \t]+COURT[ \t]+OF[ \t]+(?:THE[ \t]+)?)([^\n\r]{5,110}(?:\n[ \t]*(?:AT|FOR)[ \t]+[A-Za-z ,]{3,45})?)/i, weight: 96 },
    { re: /(?:^|\n)[ \t]*((?:Bombay[ \t]+)?City[ \t]+Civil[ \t]+(?:and|&)[ \t]+Sessions[ \t]+Court[^\n\r]{0,70})/i, weight: 95 },
    { re: /\bIN[ \t]+THE[ \t]+((?:HON'?BLE[ \t]+)?(?:BOMBAY|MUMBA[IY])[ \t]+(?:CITY[ \t]+CIVIL|SMALL[ \t]+CAUSES|HIGH|DISTRICT|COMMERCIAL)[ \t]+COURT[^\n\r]{0,90}(?:\n[ \t]*(?:AT|FOR)[ \t]+[A-Za-z ,]{3,45})?)/i, weight: 92 },
    { re: /(?:Court[ \t]*Name)[ \t]*[:\-][ \t]*([^\n\r]{5,110})/i, weight: 88 },
  ]);
  if (rawCourt) {
    setField('courtName', { ...rawCourt, value: rawCourt.value.replace(/^HON'?BLE[ \t]+/i, '').replace(/\bMUMBAY\b/gi, 'MUMBAI').trim() });
  } else if (decodedCnr?.courtName && fields['cnr']) {
    setField('courtName', {
      value: decodedCnr.courtName,
      confidence: 'check',
      sourcePage: fields['cnr'].sourcePage,
      snippet: `Auto-decoded from CNR ${decodedCnr.courtCode}`,
    });
  }

  setField('courtroom', pickBest(pages, [
    { re: /\([ \t]*C\.?[ \t]*R\.?[ \t]*NO\.?[ \t]*[:.-]?[ \t]*([A-Za-z0-9-]{1,20})[ \t]*\)/i, weight: 95 },
    { re: /(?:Court[ \t]*Room(?:[ \t]*No\.?)?|C\.?[ \t]*R\.?[ \t]*No\.?)[ \t]*[:.-][ \t]*([A-Za-z0-9-]{1,20})/i, weight: 90 },
  ]));

  const rawJudge = pickBest(pages, [
    {
      re: /(?:CORAM|Before)[ \t]*[:.-][ \t]*(?:(?:HIS|HER)[ \t]+HONOUR[ \t]+JUDGE\.?[ \t]*)?(?:Hon'?ble[ \t]+)?(?:Shri\.?[ \t]*|Smt\.?[ \t]*|Justice[ \t]+|Judge[ \t]+)?([A-Z][A-Za-z. \t]{3,55}?)(?=[ \t]*(?:\(?[ \t]*C\.?R\.?|COURT[ \t]+ROOM|Ad-?hoc|DATE[ \t]*:|$|\n))/i,
      weight: 96,
      validate: isPlausiblePersonName,
    },
    {
      re: /(?:Hon'?ble[ \t]+(?:Shri\.?[ \t]*|Smt\.?[ \t]*|Justice[ \t]+|Judge[ \t]+)|Presiding[ \t]+Officer)[ \t]*[:\-]?[ \t]*([A-Z][A-Za-z. \t]{3,60}?)(?=[ \t]{2,}|,|\n|$)/i,
      weight: 88,
      validate: isPlausiblePersonName,
    },
    {
      re: /\([ \t]*([A-Z][A-Za-z. \t]{4,50})[ \t]*\)[ \t]*\n[ \t]*(?:Judge|Ad-?hoc[ \t]+Judge|Civil[ \t]+Judge|Principal[ \t]+Judge)/,
      weight: 84,
      validate: isPlausiblePersonName,
    },
  ]);
  if (rawJudge) {
    setField('judgeName', {
      ...rawJudge,
      value: rawJudge.value.replace(/^(?:(?:HIS|HER)[ \t]+HONOUR[ \t]+JUDGE\.?[ \t]*|Hon'?ble[ \t]+|Shri\.?[ \t]*|Smt\.?[ \t]*|Judge[ \t]+)+/i, '').trim(),
    });
  }

  setField('jurisdiction', pickBest(pages, [
    { re: /(?:Jurisdiction|District)[ \t]*[:\-][ \t]*([^\n\r]{3,60})/i, weight: 90, confidence: 'check' },
    { re: /\b(?:AT|FOR)[ \t]+(GREATER[ \t]+BOMBAY|GREATER[ \t]+MUMBAI|BOMBAY|MUMBAI|THANE|PUNE|NAVI[ \t]+MUMBAI)\b/i, weight: 75, confidence: 'check' },
  ]));

  // 3 & 4. Plaintiff, POA & Defendant (Cause Title across all pages prioritized first)
  const causeParties = parseCauseTitleParties(pages);
  setField('plaintiffName', causeParties.plaintiffName);
  setField('plaintiffAddress', causeParties.plaintiffAddress);
  setField('plaintiffOccupation', causeParties.plaintiffOccupation);
  setField('constitutedAttorney', causeParties.constitutedAttorney);
  setField('defendantName', causeParties.defendantName);
  setField('defendantHomeAddress', causeParties.defendantHomeAddress);
  setField('defendantOfficeAddress', causeParties.defendantOfficeAddress);
  setField('defendantOccupation', causeParties.defendantOccupation);

  const isNonAdvParty = (v: string): boolean => isPlausiblePersonName(v) && !/^(?:Adv\.?|Advocate|Ld\.?[ \t]*Adv|Ex-?parte|None\b)/i.test(v.trim());
  setField('plaintiffName', pickBest(pages, [{ re: /(?:^|\n)[ \t]*Plaintiff(?:[ \t]*Name)?[ \t]*[:\-][ \t]*([^\n\r,]{3,90}?)(?=[ \t]{2,}|\n|$)/i, weight: 88, validate: isNonAdvParty }]));
  setField('defendantName', pickBest(pages, [{ re: /(?:^|\n)[ \t]*(?:Defendant(?:[ \t]*Name)?|Judgment[ \t]+Debtor)[ \t]*[:\-][ \t]*([^\n\r,]{3,90}?)(?=[ \t]{2,}|\n|$)/i, weight: 88, validate: isNonAdvParty }]));
  setField('defendantHomeAddress', pickBest(pages, [{ re: /Defendant[\s\S]{0,180}?(?:having\s+(?:his|her|their)\s+residence\s+(?:address\s+)?at|residence\s+address\s+at|Home[ \t]+Address|Residing[ \t]+at)\s*[:,-]?\s*([\s\S]{6,260}?)(?=\s*(?:[.,;]?\s*and\s+also\s+having|\boffice\s+address|\.{2,}\s*Defendant|\n\s*\n|$))/i, weight: 86, confidence: 'check' }]));
  if (fields['defendantHomeAddress']) fields['defendantHomeAddress'].value = cleanCapturedAddress(fields['defendantHomeAddress'].value);
  setField('defendantOfficeAddress', pickBest(pages, [{ re: /(?:(?:and\s+also\s+)?having\s+(?:his|her|their)\s+office\s+(?:address\s+)?at|office\s+address\s+at|Office[ \t]+Address|Working[ \t]+at|Employed[ \t]+at)\s*[:,-]?\s*([\s\S]{6,260}?)(?=\s*(?:\(?\s*Id\.?\s*No\.?|\.{2,}\s*Defendant|\n[ \t]*Defendant\.?|\n\s*\n|$))/i, weight: 86, confidence: 'check' }]));
  if (fields['defendantOfficeAddress']) fields['defendantOfficeAddress'].value = cleanCapturedAddress(fields['defendantOfficeAddress'].value);

  setField('moneyLendingLicense', pickBest(pages, [{ re: /(?:License|Licence)[ \t]*No\.?[ \t]*[:.-]?[ \t]*([A-Z]{2,5}[ \t]*-?[ \t]*\d{2,8})/i, weight: 95 }]));
  setField('defendantEmployeeId', pickBest(pages, [{ re: /\(?\s*Id\.?[ \t]*No\.?[ \t]*[:.-]?[ \t]*([A-Z0-9/-]{5,20})\s*\)?/i, weight: 88, confidence: 'check' }]));

  // 5. Advocate
  setField('advocateName', pickBest(pages, [
    { re: /(?:^|\n)[ \t]*(?:For[ \t]+(?:the[ \t]+)?)?Plaintiff[ \t]*\n?[ \t]*[:\-][ \t]*((?:Adv\.?|Advocate|Ld\.?[ \t]*Adv\.?)[ \t]+[A-Z][A-Za-z. \t]{2,55})(?=[ \t]{2,}|\n|$)/i, weight: 98, validate: isPlausiblePersonName },
    { re: /(?:Mr\.?|Ms\.?|Mrs\.?|Shri\.?|Smt\.?|Adv\.?)[ \t]+([A-Z][A-Za-z. \t]{2,55}),?[ \t]*\n?[ \t]*(?:i\/b[ \t]+[A-Za-z. \t&]{2,40},?[ \t]+)?(?:learned[ \t]+counsel|Ld\.?[ \t]*Advocate|Advocate)[ \t]+(?:appearing[ \t]+)?for[ \t]+(?:the[ \t]+)?Plaintiff/i, weight: 96, validate: isPlausiblePersonName },
    { re: /(?:Advocate[ \t]+for[ \t]+(?:the[ \t]+)?Plaintiff|Ld\.?[ \t]*Adv\.?[ \t]+for[ \t]+(?:the[ \t]+)?Plaintiff)[ \t]*[:\-][ \t]*([^\n\r]{3,75}?)(?=[ \t]{2,}|Mobile|Phone|\n|$)/i, weight: 94, validate: isPlausiblePersonName },
    { re: /(?:^|\n)[ \t]*(?:Advocate(?:[ \t]*Name)?|Ld\.?[ \t]+Adv\.?)[ \t]*[:\-][ \t]*([^\n\r]{3,75}?)(?=[ \t]{2,}|Mobile|Phone|\n|$)/i, weight: 78, validate: isPlausiblePersonName },
  ]));
  setField('advocateContact', pickBest(pages, [{ re: /Advocate[\s\S]{0,220}?(?:Mob(?:ile)?\.?[ \t]*No\.?|Phone|Contact)[ \t]*[:.-]*[ \t]*([+\d \t/-]{10,24})/i, weight: 88, confidence: 'check' }]));

  // 6. Loan (Body narration only)
  setField('loanDate', pickBest(bodyPages, [
    { re: new RegExp(String.raw`(?:Loan[ \t]*Date|Date[ \t]+of[ \t]+Loan|Promissory[ \t]+Note[ \t]+dated|Demand[ \t]+Promissory[ \t]+Note[ \t]+dated|Loan[ \t]+Agreement[ \t]+dated|Advanced[ \t]+(?:on|dated)|Lent[ \t]+(?:on|dated)|Disbursed[ \t]+on)[ \t]*[:\-]?[ \t]+(${DATE_TOKEN_RE})`, 'i'), weight: 92 },
  ]));
  setField('originalPrincipal', pickBest(bodyPages, [
    { re: /(?:Original[ \t]+Principal|Principal[ \t]+(?:Loan[ \t]+)?(?:Sum|Amount)(?:[ \t]+of)?|Mool[ \t]+Muddal|Hand[ \t]+Loan[ \t]+of|Loan[ \t]+Amount(?:[ \t]+of)?|Advanced[ \t]+(?:a[ \t]+)?(?:hand[ \t]+loan|sum|amount)[ \t]+of)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)[ \t]*([\d,]+(?:\.\d{1,2})?)/i, weight: 95 },
    { re: /(?:Original[ \t]+Principal|Principal[ \t]+Amount|Loan[ \t]+Amount)[ \t]*[:\-][ \t]*(?:Rs\.?|₹|INR)?[ \t]*([\d,]+(?:\.\d{1,2})?)/i, weight: 88 },
  ]));
  const rawOrigRate = pickBest(bodyPages, [
    { re: new RegExp(String.raw`(?:Agreement[ \t]+Interest|Original[ \t]+Interest|Contractual[ \t]+Interest|Agreed[ \t]+(?:Rate[ \t]+of[ \t]+)?Interest)[^\n\r]{0,35}?${RATE_TOKEN_RE}`, 'i'), weight: 95 },
    { re: new RegExp(String.raw`(?:interest[ \t]+(?:@|at[ \t]+the[ \t]+rate[ \t]+of))[ \t]*${RATE_TOKEN_RE}[ \t]*(?:p\.?a\.?|per[ \t]+annum)`, 'i'), weight: 86 },
  ]);
  if (rawOrigRate) {
    setField('agreementInterestRate', { ...rawOrigRate, value: normalizeRateDisplay(`${rawOrigRate.value}%`) });
  }

  // 7. Claim
  setField('claimedAmount', pickBest(pages, [
    { re: /(?:Claim(?:ed)?[ \t]+Amount|Suit[ \t]+Claim|Total[ \t]+Claim|Recovery[ \t]+of[ \t]+(?:a[ \t]+)?(?:total[ \t]+)?(?:sum|amount)[ \t]+of)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?[ \t]*([\d,]+(?:\.\d{1,2})?)/i, weight: 94 },
  ]));
  setField('interestClaimed', pickBest(bodyPages, [
    { re: /(?:Interest[ \t]+Claimed|Accrued[ \t]+Interest|Towards[ \t]+Interest)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?[ \t]*([\d,]+(?:\.\d{1,2})?)/i, weight: 88, confidence: 'check' },
  ]));
  setField('claimCalculationDate', pickBest(bodyPages, [
    { re: new RegExp(String.raw`(?:Claim[ \t]+Calculation[ \t]+Date|Calculated[ \t]+up[ \t]*to|Interest[ \t]+till)[ \t]*[:\-]?[ \t]+(${DATE_TOKEN_RE})`, 'i'), weight: 85, confidence: 'check' },
  ]));

  setField('courtFeePaid', pickBest(pages, [
    { re: /Court[ \t]+Fees?[ \t]+Stamps?[\s|:-]{1,20}(?:Rs\.?|₹)?[ \t]*([\d,]+(?:\.\d{1,2})?)/i, weight: 96 },
    { re: /(?:paid[ \t]+(?:Rs\.?|₹|INR)[ \t]*([\d,]+(?:\.\d{1,2})?)[ \t]*(?:\/-)?[ \t]*court[ \t]+fee)/i, weight: 92 },
  ]));
  setField('courtFeeGrn', pickBest(pages, [{ re: /\b(MH\d{14,18}[A-Z0-9]?)\b/, weight: 94 }]));

  // 8 & 9. Judgment & Decree (PRIORITIZE Operative : O R D E R : block)
  if (operativeOrder) {
    setField('judgmentResult', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:Suit[ \t]+(?:No\.?[ \t]*[\d/of \t]+[ \t]+)?is[ \t]+(?:hereby[ \t]+)?)((?:Ex-?parte[ \t]+)?(?:Partly[ \t]+)?Decreed(?:[ \t]+with[ \t]+costs)?|Dismissed)/i,
      /\b((?:Ex-?parte[ \t]+)?(?:Partly[ \t]+)?Decreed(?:[ \t]+with[ \t]+costs)?|Dismissed)\b/i,
    ]));
    setField('awardedAmount', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:entitled[ \t]+to[ \t]+recover|do[ \t]+pay[ \t]+to[ \t]+the[ \t]+plaintiff|directed[ \t]+to[ \t]+pay|awarded[ \t]+amount|decreetal[ \t]+amount|sum[ \t]+of)[^\n\r]{0,30}?(?:Rs\.?|₹|INR)[ \t]*([\d,]+(?:\.\d{1,2})?)/i,
    ]));
    setField('decreePrincipal', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:on[ \t]+(?:the[ \t]+)?principal[ \t]+(?:sum|amount)(?:[ \t]+of)?|decree[ \t]+principal|principal[ \t]+sum[ \t]+adjudged|entitled[ \t]+to[ \t]+recover)[^\n\r]{0,25}?(?:Rs\.?|₹|INR)[ \t]*([\d,]+(?:\.\d{1,2})?)/i,
    ]));
    const orderRate = findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      new RegExp(String.raw`(?:with|carry|carrying)[ \t]+${RATE_TOKEN_RE}[ \t]+interest`, 'i'),
      new RegExp(String.raw`(?:future[ \t]+interest|court[ \t]+interest|interest[ \t]+(?:@|at[ \t]+the[ \t]+rate[ \t]+of))[^\n\r]{0,25}?${RATE_TOKEN_RE}`, 'i'),
    ]);
    setField('courtInterestStartDate', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      new RegExp(String.raw`interest[^\n\r]{0,35}?from[ \t]+(${DATE_TOKEN_RE})`, 'i'),
    ]));
    if (orderRate) {
      setField('courtInterestRate', { ...orderRate, value: normalizeRateDisplay(`${orderRate.value}%`) });
    }
    setField('judgmentDate', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      new RegExp(String.raw`(?:Dated[ \t]+this|Dated|Pronounced[ \t]+(?:in[ \t]+open[ \t]+court[ \t]+)?on|Date[ \t]+of[ \t]+pronouncement[ \t]+of[ \t]+Judgment|Date[ \t]+of[ \t]+Judgment|Judgment[ \t]*Date|Dictated[ \t]+on|Signed[ \t]+on|Date)[\s:|-]{1,12}(${DATE_TOKEN_RE})`, 'i'),
    ]));
    setField('paymentPeriod', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:within[ \t]+(?:a[ \t]+period[ \t]+of[ \t]+)?|payment[ \t]+period[ \t]*[:\-][ \t]*)(\d{1,3}[ \t]*(?:days?|months?|weeks?)|(?:one|two|three|six|eight)[ \t]+(?:days?|weeks?|months?))/i,
    ], 'check'));
    setField('courtCosts', findInText(operativeOrder.text, operativeOrder.pageNumber, operativeOrder.usedOcr, [
      /(?:costs?[ \t]+(?:of[ \t]+the[ \t]+suit|awarded|quantified[ \t]+at)?|pay[ \t]+costs?[ \t]+of)[^\n\r]{0,25}?(?:Rs\.?|₹|INR)[ \t]*([\d,]+(?:\.\d{1,2})?)/i,
    ]));
  }

  // Fallback Judgment/Decree search
  setField('judgmentDate', pickBest(pages, [
    { re: new RegExp(String.raw`(?:Suit[ \t]+Decided[ \t]+on|PRONOUNCED[ \t]+ON|Date[ \t]+of[ \t]+Pronouncement[ \t]+of[ \t]+Judgment|Judgment[ \t]*Date|Date[ \t]+of[ \t]+Judgment|Date[ \t]+of[ \t]+Decision|Decided[ \t]+on|Delivered[ \t]+on|Dated[ \t]+this)[\s:|-]{1,14}(${DATE_TOKEN_RE})`, 'i'), weight: 95 },
    { re: new RegExp(String.raw`(?:CORAM[\s\S]{0,160}?DATE)[ \t]*[:.-][ \t]*(${DATE_TOKEN_RE})`, 'i'), weight: 90 },
  ]));
  setField('judgmentResult', pickBest(pages, [
    { re: /(?:Result|Order|Suit[ \t]+is(?:[ \t]+hereby)?)[ \t]*[:\-]?[ \t]+((?:Ex-?parte[ \t]+)?(?:Partly[ \t]+)?Decreed(?:[ \t]+with[ \t]+costs)?|Dismissed)/i, weight: 90 },
  ]));
  setField('awardedAmount', pickBest(pages, [
    { re: /(?:Awarded[ \t]+Amount|Decreetal[ \t]+Amount|Directed[ \t]+to[ \t]+pay)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?[ \t]*([\d,]+(?:\.\d{1,2})?)/i, weight: 88 },
  ]));
  setField('decreeDate', pickBest(pages, [
    { re: new RegExp(String.raw`(?:Decree[ \t]*Date|Date[ \t]+of[ \t]+Decree)[ \t]*[:\-]?[ \t]+(${DATE_TOKEN_RE})`, 'i'), weight: 95 },
  ]));
  setField('decreePrincipal', pickBest(pages, [
    { re: /(?:Decree[ \t]+Principal|Principal[ \t]+Sum[ \t]+Adjudged)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?[ \t]*([\d,]+(?:\.\d{1,2})?)/i, weight: 92 },
  ]));
  const rawCourtRate = pickBest(pages, [
    { re: new RegExp(String.raw`(?:Court[ \t]+Interest|Future[ \t]+Interest|Awarded[ \t]+Interest)[^\n\r]{0,25}?${RATE_TOKEN_RE}`, 'i'), weight: 92 },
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
    { re: /(?:within[ \t]+(?:a[ \t]+period[ \t]+of[ \t]+)?|payment[ \t]+period[ \t]*[:\-][ \t]*)(\d{1,3}[ \t]*(?:days?|months?|weeks?)|(?:one|two|three|six|eight)[ \t]+(?:days?|weeks?|months?))/i, weight: 85, confidence: 'check' },
  ]));

  // 11. Evidence & Exhibits
  const exhibitMatches = Array.from(
    fullText.matchAll(/\b(?:Exh(?:ibit)?\.?[ \t]*-?[ \t]*(?:No\.?[ \t]*)?[A-Za-z0-9/-]+|Ex\.[ \t]*\d+|Form[ \t]+No\.?[ \t]*10)\b/gi),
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
    { re: new RegExp(String.raw`(?:notice[ \t]+of[ \t]+demand[ \t]+dated|Legal[ \t]+Notice[ \t]+dated|Demand[ \t]+Notice[ \t]+dated|Advocate'?s?[ \t]+Notice[ \t]+dated|issued[ \t]+notice[ \t]+on|Notice[ \t]+dated|Notice[ \t]+Date)[ \t]*[:\-]?[ \t]+(${DATE_TOKEN_RE})`, 'i'), weight: 90, confidence: 'check' },
  ]));
  setField('noticeServiceInfo', pickBest(pages, [
    { re: /(?:Notice[ \t]+Service|RPAD|Registered[ \t]+Post|Affidavit[ \t]+of[ \t]+Service|Served[ \t]+on)[ \t]*[:\-]?[ \t]+([^\n\r]{4,90})/i, weight: 80, confidence: 'check' },
  ]));

  // 13. Court Costs
  setField('courtCosts', pickBest(pages, [
    { re: /(?:Court[ \t]+Costs?|Costs?[ \t]+of[ \t]+the[ \t]+Suit|Awarded[ \t]+Costs?)[^\n\r]{0,20}?(?:Rs\.?|₹|INR)?[ \t]*([\d,]+(?:\.\d{1,2})?)/i, weight: 90 },
  ]));

  // Amount-vs-Words OCR Cross-Verification
  const amtWordsRe = /(?:Rs\.?|₹|INR)[ \t]*([\d,]+(?:\.\d{1,2})?)[ \t]*(?:\/-)?[ \t]*\([ \t]*Rupees[ \t]+([A-Za-z \t-]{4,120})\)/gi;
  let awm: RegExpExecArray | null;
  while ((awm = amtWordsRe.exec(fullText)) !== null) {
    const numPaise = parseIndianAmountToPaise(awm[1] ?? '');
    const wordsRupees = parseIndianWordsToRupees(awm[2] ?? '');
    if (numPaise !== null && wordsRupees !== null && Math.round(numPaise / 100) !== wordsRupees) {
      warnings.push(`OCR number vs words mismatch: Rs. ${awm[1]} vs Rupees ${awm[2]?.trim()} (verify carefully)`);
    }
  }

  // Normalize & validate extracted dates via Rust WASM calendar
  const dateKeys = ['filingDate', 'registrationDate', 'loanDate', 'claimCalculationDate', 'judgmentDate', 'decreeDate', 'courtInterestStartDate', 'noticeDate'];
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
  const amountKeys = ['originalPrincipal', 'claimedAmount', 'awardedAmount', 'decreePrincipal', 'courtCosts', 'courtFeePaid'];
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
    documentType === 'Recovery' || /\brecovery[ \t]+statement\b|\bchallan\b|\bcourt[ \t]+deposit\b/i.test(fullText)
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
