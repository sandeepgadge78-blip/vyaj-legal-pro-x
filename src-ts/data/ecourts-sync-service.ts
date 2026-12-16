import {
  buildEcourtsSyncPlan,
  normalizeCnr,
  normalizeEcourtsPayload,
  parseOfficialEcourtsText,
} from '../core/ecourts-sync-core.js';
import type {
  EcourtsNormalizedCase,
  EcourtsSyncConfig,
  EcourtsSyncPlan,
  HearingRecord,
  LegalCase,
} from '../types/legal.js';
import type { LegalCaseRepository } from './legal-case-repo.js';

const ECOURTS_CONFIG_KEY = 'vyaj_legal_ecourts_config_v1';

export function createDefaultEcourtsConfig(): EcourtsSyncConfig {
  return {
    provider: 'ecourtsindia',
    proxyUrl: '',
    proxyAuthToken: '',
    apiKey: '',
    autoRefreshLive: false,
  };
}

export function loadEcourtsConfig(): EcourtsSyncConfig {
  try {
    const raw = localStorage.getItem(ECOURTS_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<EcourtsSyncConfig>;
      const provider =
        parsed.provider === 'kleopatra' || parsed.provider === 'custom'
          ? parsed.provider
          : 'ecourtsindia';
      return {
        provider,
        proxyUrl: typeof parsed.proxyUrl === 'string' ? parsed.proxyUrl.trim() : '',
        proxyAuthToken: typeof parsed.proxyAuthToken === 'string' ? parsed.proxyAuthToken.trim() : '',
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
        autoRefreshLive: Boolean(parsed.autoRefreshLive),
      };
    }
  } catch {
    // ignore corrupted config
  }
  return createDefaultEcourtsConfig();
}

export function saveEcourtsConfig(config: EcourtsSyncConfig): void {
  const sanitized: EcourtsSyncConfig = {
    provider: config.provider,
    proxyUrl: config.proxyUrl.trim().replace(/\/+$/, ''),
    proxyAuthToken: config.proxyAuthToken?.trim() ?? '',
    apiKey: config.apiKey?.trim() ?? '',
    autoRefreshLive: Boolean(config.autoRefreshLive),
  };
  localStorage.setItem(ECOURTS_CONFIG_KEY, JSON.stringify(sanitized));
}

export function isEcourtsConfigured(config: EcourtsSyncConfig = loadEcourtsConfig()): boolean {
  return /^https?:\/\/.+/i.test(config.proxyUrl.trim());
}

function buildProxyHeaders(config: EcourtsSyncConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };
  if (config.proxyAuthToken?.trim()) {
    headers['X-Proxy-Token'] = config.proxyAuthToken.trim();
  }
  if (config.apiKey?.trim()) {
    headers['X-Ecourts-Api-Key'] = config.apiKey.trim();
  }
  return headers;
}

export async function testEcourtsProxyHealth(
  config: EcourtsSyncConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  const baseUrl = config.proxyUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+/i.test(baseUrl)) {
    return { ok: false, message: 'Enter a valid Proxy URL starting with https://' };
  }
  try {
    const res = await fetchImpl(`${baseUrl}/health`, {
      method: 'GET',
      headers: buildProxyHeaders(config),
    });
    if (!res.ok) {
      return { ok: false, message: `Proxy returned HTTP ${res.status}` };
    }
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    const serverKeySet = body.hasServerApiKey === true ? 'Server API Key configured' : 'Using client API Key header';
    return { ok: true, message: `Connected (${serverKeySet})` };
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? `Network/CORS error: ${e.message}` : 'Connection failed',
    };
  }
}

export async function fetchEcourtsCaseLive(
  rawCnr: string,
  config: EcourtsSyncConfig,
  fetchImpl: typeof fetch = fetch,
  forceRefresh: boolean = false,
): Promise<EcourtsNormalizedCase> {
  const cnr = normalizeCnr(rawCnr);
  if (!cnr) {
    throw new Error('Invalid 16-character CNR number. Expected format like MHCC010012342024.');
  }
  const baseUrl = config.proxyUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+/i.test(baseUrl)) {
    throw new Error('eCourts Backend Proxy URL is not configured. Go to Settings → Verified eCourts Live API Sync.');
  }

  const endpoint = `${baseUrl}/api/ecourts/case`;
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: buildProxyHeaders(config),
    body: JSON.stringify({
      cnr,
      provider: config.provider,
      refresh: forceRefresh || Boolean(config.autoRefreshLive),
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let detail = errText.slice(0, 180);
    try {
      const parsed = JSON.parse(errText) as { error?: string; message?: string };
      detail = parsed.error || parsed.message || detail;
    } catch {
      // keep raw snippet
    }
    throw new Error(`eCourts Proxy Error (HTTP ${res.status}): ${detail || res.statusText}`);
  }

  const payload = await res.json();
  const normalized = normalizeEcourtsPayload(config.provider, cnr, payload);

  // Resolve bare eCourtsIndia order filenames (e.g. "order-1.pdf") to clickable proxy download URLs
  if (config.provider === 'ecourtsindia') {
    const tokenParam = config.proxyAuthToken?.trim()
      ? `&token=${encodeURIComponent(config.proxyAuthToken.trim())}`
      : '';
    normalized.orders = normalized.orders.map((ord) => {
      if (ord.pdfUrl && !/^https?:\/\//i.test(ord.pdfUrl)) {
        return {
          ...ord,
          pdfUrl: `${baseUrl}/api/ecourts/order?cnr=${encodeURIComponent(cnr)}&filename=${encodeURIComponent(ord.pdfUrl)}${tokenParam}`,
        };
      }
      return ord;
    });
  }

  return normalized;
}

export async function fetchAndPlanEcourtsSync(
  repo: LegalCaseRepository,
  caseId: string,
  config: EcourtsSyncConfig = loadEcourtsConfig(),
  fetchImpl: typeof fetch = fetch,
  forceRefresh: boolean = false,
): Promise<EcourtsSyncPlan> {
  const bundle = repo.getCaseBundle(caseId);
  if (!bundle) throw new Error(`Case ${caseId} not found`);
  const incoming = await fetchEcourtsCaseLive(bundle.legalCase.cnr, config, fetchImpl, forceRefresh);
  return buildEcourtsSyncPlan(bundle, incoming);
}

/**
 * Zero-cost, zero-server verified sync: parses copy-pasted text from official services.ecourts.gov.in
 * and produces the exact same Verified Diff Plan.
 */
export function planOfficialEcourtsTextSync(
  repo: LegalCaseRepository,
  caseId: string,
  rawText: string,
): EcourtsSyncPlan {
  const bundle = repo.getCaseBundle(caseId);
  if (!bundle) throw new Error(`Case ${caseId} not found`);
  const cnr = normalizeCnr(bundle.legalCase.cnr) ?? bundle.legalCase.cnr;
  const incoming = parseOfficialEcourtsText(cnr, rawText);
  return buildEcourtsSyncPlan(bundle, incoming);
}

export function applyEcourtsSyncPlanToRepo(
  repo: LegalCaseRepository,
  caseId: string,
  plan: EcourtsSyncPlan,
  options: {
    selectedFields: string[];
    importHearings: boolean;
  },
): { updatedFields: number; addedHearings: number; updatedHearings: number } {
  const bundle = repo.getCaseBundle(caseId);
  if (!bundle) throw new Error(`Case ${caseId} not found`);

  const selectedSet = new Set(options.selectedFields);
  const patch: Partial<LegalCase> = {
    ecourtsLastSyncedAt: plan.incoming.fetchedAt,
    ecourtsLastSyncProvider: plan.incoming.provider,
  };

  let updatedFields = 0;
  for (const diff of plan.fieldChanges) {
    if (!selectedSet.has(diff.field)) continue;
    (patch as Record<string, unknown>)[diff.field] = diff.incomingValue;
    updatedFields += 1;
  }

  const latestOrder = plan.orders[0];
  if (latestOrder) {
    patch.ecourtsLastOrderDate = latestOrder.orderDate;
    patch.ecourtsLastOrderSummary =
      latestOrder.summary || latestOrder.orderType || 'Order uploaded on eCourts';
  }

  repo.updateCase(caseId, patch);

  let addedHearings = 0;
  let updatedHearings = 0;

  if (options.importHearings) {
    const now = Date.now();
    for (const item of plan.newHearings) {
      const rec: HearingRecord = {
        id: `hr-ecourts-${item.hearingDate}`,
        caseId,
        hearingDate: item.hearingDate,
        purpose: item.purpose || 'eCourts Synced Hearing',
        status: item.status,
        nextHearingDate: item.nextHearingDate,
        notes: [
          item.judgeName ? `Judge: ${item.judgeName}` : '',
          item.businessSummary ? `Business: ${item.businessSummary}` : '',
          `[Verified eCourts Sync · ${plan.incoming.provider}]`,
        ].filter(Boolean).join(' | '),
        remindersScheduled: item.status === 'Scheduled',
        updatedAt: now,
      };
      repo.upsertHearing(caseId, rec);
      addedHearings += 1;
    }

    const existingMap = new Map(bundle.hearings.map((h) => [h.id, h]));
    for (const upd of plan.updatedHearings) {
      const existing = existingMap.get(upd.existingId);
      if (!existing) continue;
      const mergedNotes = [
        existing.notes || '',
        upd.item.businessSummary && !(existing.notes || '').includes(upd.item.businessSummary)
          ? `eCourts Business: ${upd.item.businessSummary}`
          : '',
      ].filter(Boolean).join(' | ');

      repo.upsertHearing(caseId, {
        ...existing,
        purpose: upd.item.purpose || existing.purpose,
        nextHearingDate: upd.item.nextHearingDate || existing.nextHearingDate,
        status: existing.status === 'Scheduled' ? upd.item.status : existing.status,
        notes: mergedNotes || existing.notes,
        updatedAt: now,
      });
      updatedHearings += 1;
    }
  }

  return { updatedFields, addedHearings, updatedHearings };
}
