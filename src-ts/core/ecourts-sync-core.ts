import type {
  EcourtsFieldDiff,
  EcourtsHearingItem,
  EcourtsNormalizedCase,
  EcourtsOrderItem,
  EcourtsProviderId,
  EcourtsSyncPlan,
  HearingRecord,
  LegalCase,
} from '../types/legal.js';

const MONTHS: Record<string, string> = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12',
};

/**
 * Validates and normalizes an Indian 16-character CNR (e.g. MHCC01-001234-2024 -> MHCC010012342024).
 */
export function normalizeCnr(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z]{4}\d{12}$/.test(cleaned)) return null;
  return cleaned;
}

/**
 * Parses common Indian court date formats into strict YYYY-MM-DD ISO format.
 * Supports: YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY, "18th December 2026", "18 Dec 2026", ISO timestamps.
 */
export function parseIndianDateToIso(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s || /^(?:n\/?a|none|null|not\s+available|-|--)$/i.test(s)) return undefined;

  // ISO YYYY-MM-DD or YYYY-MM-DDTHH:mm:ss
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(s);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    if (isValidYmd(Number(y), Number(m), Number(d))) return `${y}-${m}-${d}`;
  }

  // DD-MM-YYYY or DD/MM/YYYY or DD.MM.YYYY
  const dmyMatch = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (dmyMatch) {
    const d = Number(dmyMatch[1]);
    const m = Number(dmyMatch[2]);
    const y = Number(dmyMatch[3]);
    if (isValidYmd(y, m, d)) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // "18th December 2026", "18 Dec 2026", "18-Dec-2026"
  const textMatch = /^(\d{1,2})(?:st|nd|rd|th)?[\s,-]+([A-Za-z]+)[\s,-]+(\d{4})$/.exec(s);
  if (textMatch) {
    const d = Number(textMatch[1]);
    const monthKey = (textMatch[2] ?? '').toLowerCase();
    const mStr = MONTHS[monthKey];
    const y = Number(textMatch[3]);
    if (mStr && isValidYmd(y, Number(mStr), d)) {
      return `${String(y).padStart(4, '0')}-${mStr}-${String(d).padStart(2, '0')}`;
    }
  }

  return undefined;
}

function isValidYmd(y: number, m: number, d: number): boolean {
  if (y < 1950 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function pickStr(obj: Record<string, unknown> | null, keys: string[]): string | undefined {
  if (!obj) return undefined;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim().length > 0) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return undefined;
}

function pickArr(obj: Record<string, unknown> | null, keys: string[]): unknown[] {
  if (!obj) return [];
  const out: unknown[] = [];
  for (const k of keys) {
    const v = obj[k];
    if (Array.isArray(v)) out.push(...v);
  }
  return out;
}

function inferHearingStatus(
  hearingDate: string,
  purpose?: string,
  businessSummary?: string,
  todayIso?: string,
): 'Scheduled' | 'Completed' | 'Adjourned' {
  const text = `${purpose ?? ''} ${businessSummary ?? ''}`.toLowerCase();
  if (/adjourn|postpon/.test(text)) return 'Adjourned';
  if (businessSummary && businessSummary.trim().length > 0) return 'Completed';
  if (todayIso && hearingDate < todayIso) return 'Completed';
  return 'Scheduled';
}

function splitCourtroomAndJudge(raw?: string): { courtroom?: string; judgeName?: string } {
  if (!raw) return {};
  const cleaned = raw.trim();
  const splitMatch = /^(\d{1,3})\s*[-–:]\s*(.+)$/.exec(cleaned);
  if (splitMatch) {
    return {
      courtroom: (splitMatch[1] ?? '').trim(),
      judgeName: (splitMatch[2] ?? '').trim(),
    };
  }
  return { judgeName: cleaned };
}

/**
 * Normalizes JSON responses from:
 * - eCourtsIndia Partner API (`data.courtCaseData`, `historyOfCaseHearings`, `businessOnDateEntries`, `judgmentOrders`, `interimOrders`)
 * - Kleopatra E-Courts API (`case_status`, `hearing_history`, `interim_orders`, `final_orders`)
 * - Custom proxy adapters
 */
export function normalizeEcourtsPayload(
  provider: EcourtsProviderId,
  cnr: string,
  payload: unknown,
  nowMs: number = Date.now(),
): EcourtsNormalizedCase {
  const warnings: string[] = [];
  const root = asRecord(payload);
  if (!root) {
    return {
      cnr,
      provider,
      fetchedAt: nowMs,
      hearings: [],
      orders: [],
      rawWarnings: ['Empty or non-JSON response received from eCourts proxy.'],
    };
  }

  // Unwrap envelope: { data: { courtCaseData: { ... } } } | { data: { ... } } | { case: { ... } } | root
  const outerData =
    asRecord(root.data) ??
    asRecord(root.case) ??
    asRecord(root.result) ??
    root;

  const data =
    asRecord(outerData.courtCaseData) ??
    asRecord(outerData.court_case_data) ??
    outerData;

  const details =
    asRecord(data.caseDetails) ??
    asRecord(data.case_details) ??
    asRecord(data.details) ??
    data;

  const statusObj =
    asRecord(data.caseStatus) ??
    asRecord(data.case_status) ??
    asRecord(data.status) ??
    data;

  const courtObj =
    asRecord(data.courtDetails) ??
    asRecord(data.court_details) ??
    asRecord(data.court) ??
    statusObj;

  const todayIso = new Date(nowMs).toISOString().slice(0, 10);

  const rawCaseNumber =
    pickStr(details, ['registrationNumber', 'registration_number', 'caseNumber', 'case_number', 'caseNo', 'case_no']) ??
    pickStr(data, ['registrationNumber', 'registration_number', 'caseNumber', 'case_number']);

  const caseType =
    pickStr(details, ['caseType', 'case_type', 'type', 'caseTypeName']) ??
    pickStr(data, ['caseType', 'case_type']);

  const courtName =
    pickStr(courtObj, ['courtName', 'court_name', 'courtComplex', 'court_complex', 'establishmentName', 'name']) ??
    pickStr(data, ['courtName', 'court_name', 'court', 'courtComplex', 'court_complex']);

  const rawCourtJudge =
    pickStr(statusObj, ['courtNumberAndJudge', 'court_number_and_judge', 'judge', 'judgeName', 'judge_name', 'coram']) ??
    pickStr(courtObj, ['courtNumberAndJudge', 'court_number_and_judge', 'judge', 'judgeName', 'judge_name']) ??
    pickStr(data, ['courtNumberAndJudge', 'court_number_and_judge', 'judgeName', 'judge_name', 'judge', 'courtOf']);

  let courtroom =
    pickStr(statusObj, ['courtNumber', 'court_number', 'courtroom', 'court_room']) ??
    pickStr(courtObj, ['courtNumber', 'court_number', 'courtroom']) ??
    pickStr(data, ['courtroom', 'courtNumber', 'court_number']);

  const parsedJudge = splitCourtroomAndJudge(rawCourtJudge);
  if (!courtroom && parsedJudge.courtroom) courtroom = parsedJudge.courtroom;
  const judgeName = parsedJudge.judgeName;

  const filingDate = parseIndianDateToIso(
    pickStr(details, ['filingDate', 'filing_date', 'dateOfFiling', 'date_of_filing']) ??
    pickStr(data, ['filingDate', 'filing_date']),
  );

  const registrationDate = parseIndianDateToIso(
    pickStr(details, ['registrationDate', 'registration_date', 'dateOfRegistration', 'date_of_registration']) ??
    pickStr(data, ['registrationDate', 'registration_date']),
  );

  let nextHearingDate = parseIndianDateToIso(
    pickStr(statusObj, ['nextHearingDate', 'next_hearing_date', 'nextDate', 'next_date']) ??
    pickStr(data, ['nextHearingDate', 'next_hearing_date', 'nextDate', 'next_date']),
  );

  // Real eCourtsIndia uses stageOfCaseRaw (exact court text) and stageOfCase (normalized enum)
  const caseStage =
    pickStr(statusObj, ['stageOfCaseRaw', 'stage_of_case_raw', 'caseStage', 'case_stage', 'stageOfCase', 'stage_of_case', 'stage', 'purposeOfHearing', 'purpose']) ??
    pickStr(data, ['stageOfCaseRaw', 'stage_of_case_raw', 'caseStage', 'case_stage', 'stageOfCase', 'stage']);

  const caseStatus =
    pickStr(statusObj, ['caseStatus', 'case_status', 'status', 'disposalType', 'disposalNature', 'nature_of_disposal']) ??
    pickStr(data, ['caseStatus', 'case_status', 'statusText', 'disposalType']);

  // Merge hearing history arrays (eCourtsIndia: historyOfCaseHearings + businessOnDateEntries)
  const rawHearings = [
    ...pickArr(data, [
      'historyOfCaseHearings',
      'history_of_case_hearings',
      'businessOnDateEntries',
      'business_on_date_entries',
      'hearingHistory',
      'hearing_history',
      'hearings',
      'history',
      'caseHistory',
      'case_history',
    ]),
    ...pickArr(statusObj, ['historyOfCaseHearings', 'hearingHistory', 'hearing_history', 'hearings']),
  ];

  const hearingMap = new Map<string, EcourtsHearingItem>();
  for (const row of rawHearings) {
    const r = asRecord(row);
    if (!r) continue;
    const hDate = parseIndianDateToIso(
      pickStr(r, ['hearingDate', 'hearing_date', 'businessOnDate', 'business_on_date', 'date']),
    );
    if (!hDate) continue;
    const nDate = parseIndianDateToIso(
      pickStr(r, ['nextHearingDate', 'next_hearing_date', 'nextDate', 'next_date']),
    );
    const purpose = pickStr(r, ['purpose', 'purposeOfHearing', 'purpose_of_hearing', 'purposeOfListing', 'stage']);
    const businessSummary = pickStr(r, ['business', 'businessSummary', 'business_summary', 'notes', 'order', 'remarks']);
    const rowJudge = pickStr(r, ['judge', 'judgeName', 'judge_name', 'courtOf', 'coram']);

    const prev = hearingMap.get(hDate);
    const mergedPurpose = purpose || prev?.purpose;
    const mergedBusiness = businessSummary || prev?.businessSummary;
    const mergedNext = nDate || prev?.nextHearingDate;
    const mergedJudge = rowJudge || prev?.judgeName;
    const status = inferHearingStatus(hDate, mergedPurpose, mergedBusiness, todayIso);

    hearingMap.set(hDate, {
      hearingDate: hDate,
      nextHearingDate: mergedNext,
      purpose: mergedPurpose,
      judgeName: mergedJudge,
      businessSummary: mergedBusiness,
      status,
    });
  }

  const hearings = [...hearingMap.values()].sort((a, b) => a.hearingDate.localeCompare(b.hearingDate));
  if (!nextHearingDate && hearings.length > 0) {
    const latest = hearings[hearings.length - 1];
    if (latest?.nextHearingDate) nextHearingDate = latest.nextHearingDate;
  }

  if (nextHearingDate && !hearingMap.has(nextHearingDate)) {
    hearings.push({
      hearingDate: nextHearingDate,
      purpose: caseStage || 'Scheduled Hearing (eCourts)',
      judgeName,
      status: 'Scheduled',
    });
    hearings.sort((a, b) => a.hearingDate.localeCompare(b.hearingDate));
  }

  // Merge orders arrays (eCourtsIndia: judgmentOrders + interimOrders)
  const rawOrders = [
    ...pickArr(data, [
      'judgmentOrders',
      'judgment_orders',
      'interimOrders',
      'interim_orders',
      'orders',
      'finalOrders',
      'final_orders',
      'judgments',
    ]),
  ];
  const orders: EcourtsOrderItem[] = [];
  const seenOrderKeys = new Set<string>();
  for (const row of rawOrders) {
    const r = asRecord(row);
    if (!r) continue;
    const oDate = parseIndianDateToIso(
      pickStr(r, ['orderDate', 'order_date', 'date', 'judgmentDate', 'judgment_date']),
    );
    if (!oDate) continue;
    const orderType = pickStr(r, ['orderType', 'order_type', 'type', 'orderNumber', 'order_number']);
    const summary = pickStr(r, ['summary', 'description', 'orderDetails', 'order_details', 'title', 'aiSummary', 'ai_summary', 'text']);
    const pdfUrl = pickStr(r, ['pdfUrl', 'pdf_url', 'orderUrl', 'order_url', 'url', 'downloadUrl']);
    const key = `${oDate}|${orderType ?? ''}|${pdfUrl ?? ''}`;
    if (seenOrderKeys.has(key)) continue;
    seenOrderKeys.add(key);
    orders.push({ orderDate: oDate, orderType, summary, pdfUrl });
  }
  orders.sort((a, b) => b.orderDate.localeCompare(a.orderDate));

  // Stale next hearing date guard (per eCourtsIndia docs: ~35% of cached pending records may have past nextHearingDate)
  const isDisposed = Boolean(
    (caseStatus && /dispos|closed|decided|dismiss|withdrawn/i.test(caseStatus)) ||
    pickStr(data, ['decisionDate', 'decision_date']),
  );
  if (!isDisposed && nextHearingDate && nextHearingDate < todayIso) {
    warnings.push(
      `Stale eCourts record detected: Next Hearing Date (${nextHearingDate}) is already past for a Pending case. Enable "Trigger live court refresh" and re-fetch to get the latest court date.`,
    );
  }

  if (!nextHearingDate && hearings.length === 0 && !caseStage && !courtName) {
    warnings.push('No recognizable case status or hearing dates found in API response. Check proxy mapping or CNR.');
  }

  return {
    cnr,
    provider,
    fetchedAt: nowMs,
    caseNumber: rawCaseNumber,
    caseType,
    courtName,
    courtroom,
    judgeName,
    filingDate,
    registrationDate,
    nextHearingDate,
    caseStage,
    caseStatus,
    hearings,
    orders,
    rawWarnings: warnings,
  };
}

/**
 * Parses copy-pasted Case Status text directly from official `https://services.ecourts.gov.in/ecourtindia_v6/`
 * (100% free, zero-server, works immediately on Day 1 for any Indian District/Taluka/City Civil Court).
 */
export function parseOfficialEcourtsText(
  cnr: string,
  rawText: string,
  nowMs: number = Date.now(),
): EcourtsNormalizedCase {
  const warnings: string[] = [];
  const text = rawText.replace(/\r\n?/g, '\n');
  const todayIso = new Date(nowMs).toISOString().slice(0, 10);

  const extractAfterLabel = (labelRe: RegExp): string | undefined => {
    const m = labelRe.exec(text);
    if (!m || !m[1]) return undefined;
    return m[1].replace(/\s+/g, ' ').trim();
  };

  const caseType = extractAfterLabel(/Case\s+Type[ \t]*[:\t]+[ \t]*([^\n]+)/i);
  const filingDate = parseIndianDateToIso(
    extractAfterLabel(/Filing\s+Date[ \t]*[:\t]+[ \t]*([0-9A-Za-z ,/-]{6,25})/i),
  );
  const registrationDate = parseIndianDateToIso(
    extractAfterLabel(/Registration\s+Date[ \t]*[:\t]+[ \t]*([0-9A-Za-z ,/-]{6,25})/i),
  );
  const nextHearingDate = parseIndianDateToIso(
    extractAfterLabel(/Next\s+Hearing\s+Date[ \t]*[:\t]+[ \t]*([0-9A-Za-z ,/-]{6,30})/i),
  );
  const caseStage = extractAfterLabel(/(?:Case\s+Stage|Stage\s+of\s+Case)[ \t]*[:\t]+[ \t]*([^\n]+)/i);
  const rawStatus = extractAfterLabel(/(?:Case\s+Status|Nature\s+of\s+Disposal)[ \t]*[:\t]+[ \t]*([^\n]+)/i);
  const rawCourtJudge = extractAfterLabel(/Court\s+Number\s+and\s+Judge[ \t]*[:\t]+[ \t]*([^\n]+)/i);
  const courtName = extractAfterLabel(/(?:Court\s+Complex|Establishment\s+Name|Court\s+Name)[ \t]*[:\t]+[ \t]*([^\n]+)/i);

  const { courtroom, judgeName } = splitCourtroomAndJudge(rawCourtJudge);

  // Extract Case History rows: e.g. "JudgeName | 10-12-2026 | 15-01-2027 | For Written Statement"
  const hearingMap = new Map<string, EcourtsHearingItem>();
  const lines = text.split('\n');
  const dateTokenRe = /\b(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}-\d{2}-\d{2})\b/g;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Skip header/label lines
    if (/^(?:Filing\s+Date|Registration\s+Date|First\s+Hearing\s+Date|Next\s+Hearing\s+Date|Decision\s+Date)/i.test(trimmed)) {
      continue;
    }
    const dates: string[] = [];
    let dm: RegExpExecArray | null;
    dateTokenRe.lastIndex = 0;
    while ((dm = dateTokenRe.exec(trimmed)) !== null) {
      const iso = parseIndianDateToIso(dm[1]);
      if (iso) dates.push(iso);
    }
    if (dates.length >= 2) {
      const hDate = dates[0]!;
      const nDate = dates[1]!;
      // Text after second date is typically Purpose of Hearing
      const lastDateMatch = trimmed.lastIndexOf(dates[1]!.split('-').reverse().join('-'));
      const parts = trimmed.split(/\t+|\s{2,}|\|/).map((p) => p.trim()).filter(Boolean);
      const purpose = parts.length >= 4 ? parts[parts.length - 1] : (lastDateMatch > 0 ? trimmed.slice(lastDateMatch + 10).trim() : undefined);
      const rowJudge = parts.length >= 4 && !/^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$/.test(parts[0]!) ? parts[0] : judgeName;
      hearingMap.set(hDate, {
        hearingDate: hDate,
        nextHearingDate: nDate,
        purpose: purpose || 'Hearing (Official eCourts)',
        judgeName: rowJudge,
        status: inferHearingStatus(hDate, purpose, undefined, todayIso),
      });
    }
  }

  const hearings = [...hearingMap.values()].sort((a, b) => a.hearingDate.localeCompare(b.hearingDate));
  if (nextHearingDate && !hearingMap.has(nextHearingDate)) {
    hearings.push({
      hearingDate: nextHearingDate,
      purpose: caseStage || 'Scheduled Hearing (Official eCourts)',
      judgeName,
      status: 'Scheduled',
    });
    hearings.sort((a, b) => a.hearingDate.localeCompare(b.hearingDate));
  }

  // Extract Orders section lines if present (e.g., "1 | 10-12-2026 | Interim Order")
  const orders: EcourtsOrderItem[] = [];
  const orderSectionIdx = text.search(/(?:Interim\s+Orders|Final\s+Orders|Order\s+Details)/i);
  if (orderSectionIdx >= 0) {
    const orderLines = text.slice(orderSectionIdx, orderSectionIdx + 4000).split('\n');
    for (const ol of orderLines) {
      const m = /\b(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}-\d{2}-\d{2})\b\s*[\t| ]+([^\n]{3,120})/.exec(ol);
      if (m) {
        const oDate = parseIndianDateToIso(m[1]);
        const details = (m[2] ?? '').trim();
        if (oDate && details && !/Order\s+Date|Order\s+Details/i.test(details)) {
          orders.push({ orderDate: oDate, orderType: 'Court Order', summary: details });
        }
      }
    }
  }
  orders.sort((a, b) => b.orderDate.localeCompare(a.orderDate));

  if (!nextHearingDate && !caseStage && !judgeName && hearings.length === 0) {
    warnings.push(
      'Could not find Next Hearing Date, Case Stage, or Case History in pasted text. Copy the full Case Status page from services.ecourts.gov.in (Select All → Copy).',
    );
  }

  return {
    cnr,
    provider: 'custom',
    fetchedAt: nowMs,
    caseType,
    courtName,
    courtroom,
    judgeName,
    filingDate,
    registrationDate,
    nextHearingDate,
    caseStage,
    caseStatus: rawStatus || (nextHearingDate ? 'Pending' : undefined),
    hearings,
    orders,
    rawWarnings: warnings,
  };
}

/**
 * Computes a verified diff plan between the local case bundle and incoming eCourts data.
 * Never mutates local state directly — allows the advocate to review every change before applying.
 */
export function buildEcourtsSyncPlan(
  local: { legalCase: LegalCase; hearings: HearingRecord[] },
  incoming: EcourtsNormalizedCase,
): EcourtsSyncPlan {
  const c = local.legalCase;
  const fieldChanges: EcourtsFieldDiff[] = [];

  const pushDiff = (
    field: EcourtsFieldDiff['field'],
    label: string,
    currentVal: string | undefined,
    incomingVal: string | undefined,
  ): void => {
    const inc = incomingVal?.trim();
    if (!inc) return;
    const cur = (currentVal ?? '').trim();
    if (cur.toLowerCase() === inc.toLowerCase()) return;
    fieldChanges.push({
      field,
      label,
      currentValue: cur || 'Not set',
      incomingValue: inc,
      selected: true,
    });
  };

  pushDiff('nextHearingDate', 'Next Hearing Date', c.nextHearingDate, incoming.nextHearingDate);
  pushDiff('ecourtsStage', 'eCourts Case Stage', c.ecourtsStage, incoming.caseStage);
  pushDiff('ecourtsStatus', 'eCourts Case Status', c.ecourtsStatus, incoming.caseStatus);
  pushDiff('judgeName', 'Presiding Judge', c.judgeName, incoming.judgeName);
  pushDiff('courtroom', 'Courtroom / CR No.', c.courtroom, incoming.courtroom);
  pushDiff('courtName', 'Court Name', c.courtName, incoming.courtName);
  pushDiff('filingDate', 'Filing Date', c.filingDate, incoming.filingDate);
  pushDiff('registrationDate', 'Registration Date', c.registrationDate, incoming.registrationDate);

  const existingByDate = new Map<string, HearingRecord>();
  for (const h of local.hearings) {
    existingByDate.set(h.hearingDate, h);
  }

  const newHearings: EcourtsHearingItem[] = [];
  const updatedHearings: Array<{ existingId: string; item: EcourtsHearingItem }> = [];

  for (const item of incoming.hearings) {
    const existing = existingByDate.get(item.hearingDate);
    if (!existing) {
      newHearings.push(item);
    } else {
      const purposeChanged = Boolean(item.purpose && item.purpose !== existing.purpose);
      const nextChanged = Boolean(item.nextHearingDate && item.nextHearingDate !== existing.nextHearingDate);
      const notesChanged = Boolean(item.businessSummary && (!existing.notes || !existing.notes.includes(item.businessSummary)));
      const statusChanged = item.status !== existing.status && existing.status === 'Scheduled';
      if (purposeChanged || nextChanged || notesChanged || statusChanged) {
        updatedHearings.push({ existingId: existing.id, item });
      }
    }
  }

  return {
    incoming,
    fieldChanges,
    newHearings,
    updatedHearings,
    orders: incoming.orders,
  };
}
