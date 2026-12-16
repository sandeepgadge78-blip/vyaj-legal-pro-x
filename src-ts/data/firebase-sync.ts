import type { LegalCase } from '../types/legal.js';
import type { LegalCaseBundle, LegalCaseRepository, LegalWorkspaceSnapshot } from './legal-case-repo.js';

const FB_CONFIG_KEY = 'vyaj_legal_firebase_config_v1';
const FB_SYNC_META_KEY = 'vyaj_legal_firebase_sync_meta_v1';

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
}

export interface CloudSyncMeta {
  lastSyncedAt: number | null;
  lastUserEmail: string | null;
  lastProjectId: string | null;
  lastSummary: string;
}

export interface CloudSyncReport {
  pulledCases: number;
  pushedCases: number;
  pushedSubDocs: number;
  skippedAppendDocs: number;
  syncedAt: number;
}

export interface FirestoreSyncAdapter {
  getCollectionDocs(pathSegments: string[]): Promise<Array<Record<string, unknown>>>;
  getExistingDocIds(pathSegments: string[]): Promise<Set<string>>;
  setDocAt(pathSegments: string[], data: Record<string, unknown>): Promise<void>;
}

const MUTABLE_SUBCOLLECTIONS = [
  'documents', 'advocates', 'hearings', 'tasks', 'summons', 'bailiffVisits',
  'decreeServices', 'executionCases', 'showCauseNotices', 'garnisheeNotices', 'appeals',
] as const;

const APPEND_ONLY_SUBCOLLECTIONS = [
  'feePayments', 'recoveries', 'courtDeposits', 'withdrawals', 'expenses', 'auditLogs',
] as const;

export const DEFAULT_FIREBASE_CONFIG: FirebaseWebConfig = {
  apiKey: "AIzaSyCeb95wx4Uxbj4WjGXSVmgrn_ejkLKt01w",
  authDomain: "vyaj-legal-pro-x.firebaseapp.com",
  projectId: "vyaj-legal-pro-x",
  storageBucket: "vyaj-legal-pro-x.firebasestorage.app",
  messagingSenderId: "649750504916",
  appId: "1:649750504916:web:61b47a10dc83678dbfe241",
};

export function parseFirebaseWebConfig(raw: string): FirebaseWebConfig {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Paste your Firebase Web App config JSON first.');
  let normalized = trimmed
    .replace(/^const\s+firebaseConfig\s*=\s*/i, '')
    .replace(/;\s*$/, '');
  if (!normalized.includes('"apiKey"')) {
    normalized = normalized.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*:)/g, '$1"$2"$3');
    normalized = normalized.replace(/'([^']*)'/g, '"$1"');
    normalized = normalized.replace(/,\s*}/g, '}');
  }
  const parsed = JSON.parse(normalized) as Partial<FirebaseWebConfig>;
  if (!parsed.apiKey || !parsed.authDomain || !parsed.projectId) {
    throw new Error('Firebase config must include apiKey, authDomain, and projectId.');
  }
  return {
    apiKey: String(parsed.apiKey).trim(),
    authDomain: String(parsed.authDomain).trim(),
    projectId: String(parsed.projectId).trim(),
    storageBucket: parsed.storageBucket ? String(parsed.storageBucket).trim() : undefined,
    messagingSenderId: parsed.messagingSenderId ? String(parsed.messagingSenderId).trim() : undefined,
    appId: parsed.appId ? String(parsed.appId).trim() : undefined,
  };
}

const FB_CONFIG_DISABLED = '__DISABLED__';

export function loadSavedFirebaseConfig(): FirebaseWebConfig | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(FB_CONFIG_KEY);
    if (raw === FB_CONFIG_DISABLED) return null;
    if (!raw) return DEFAULT_FIREBASE_CONFIG;
    return parseFirebaseWebConfig(raw);
  } catch {
    return null;
  }
}

export function saveFirebaseConfig(config: FirebaseWebConfig | null): void {
  if (typeof localStorage === 'undefined') return;
  if (!config) localStorage.setItem(FB_CONFIG_DISABLED ? FB_CONFIG_KEY : FB_CONFIG_KEY, FB_CONFIG_DISABLED);
  else localStorage.setItem(FB_CONFIG_KEY, JSON.stringify(config));
}

export function loadCloudSyncMeta(): CloudSyncMeta {
  if (typeof localStorage === 'undefined') {
    return { lastSyncedAt: null, lastUserEmail: null, lastProjectId: null, lastSummary: 'Not synced yet' };
  }
  try {
    const raw = localStorage.getItem(FB_SYNC_META_KEY);
    if (raw) return JSON.parse(raw) as CloudSyncMeta;
  } catch {
    // ignore
  }
  return { lastSyncedAt: null, lastUserEmail: null, lastProjectId: null, lastSummary: 'Not synced yet' };
}

export function saveCloudSyncMeta(meta: CloudSyncMeta): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(FB_SYNC_META_KEY, JSON.stringify(meta));
}

export function sanitizeForFirestore<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined || k === 'dataUrl') continue;
    out[k] = sanitizeForFirestore(v);
  }
  return out as T;
}

function mergeById<T extends { id: string; clientTxId?: string; updatedAt?: number; createdAt?: number }>(
  localArr: T[],
  remoteArr: T[],
): T[] {
  const byId = new Map<string, T>();
  const seenTx = new Set<string>();

  for (const item of remoteArr) {
    byId.set(item.id, item);
    if (item.clientTxId) seenTx.add(item.clientTxId);
  }
  for (const item of localArr) {
    const existing = byId.get(item.id);
    if (!existing) {
      if (item.clientTxId && seenTx.has(item.clientTxId)) continue;
      byId.set(item.id, item);
      if (item.clientTxId) seenTx.add(item.clientTxId);
    } else {
      const localTs = item.updatedAt ?? item.createdAt ?? 0;
      const remoteTs = existing.updatedAt ?? existing.createdAt ?? 0;
      if (localTs > remoteTs) byId.set(item.id, item);
    }
  }
  return Array.from(byId.values());
}

export function mergeCaseBundles(local: LegalCaseBundle, remote: LegalCaseBundle): LegalCaseBundle {
  const newerCase: LegalCase =
    local.legalCase.updatedAt >= remote.legalCase.updatedAt
      ? { ...remote.legalCase, ...local.legalCase }
      : { ...local.legalCase, ...remote.legalCase };

  return {
    legalCase: newerCase,
    documents: mergeById(local.documents, remote.documents),
    advocates: mergeById(local.advocates, remote.advocates),
    feePayments: mergeById(local.feePayments, remote.feePayments),
    hearings: mergeById(local.hearings, remote.hearings),
    tasks: mergeById(local.tasks ?? [], remote.tasks ?? []),
    summons: mergeById(local.summons, remote.summons),
    bailiffVisits: mergeById(local.bailiffVisits, remote.bailiffVisits),
    decreeServices: mergeById(local.decreeServices, remote.decreeServices),
    executionCases: mergeById(local.executionCases, remote.executionCases),
    showCauseNotices: mergeById(local.showCauseNotices, remote.showCauseNotices),
    garnisheeNotices: mergeById(local.garnisheeNotices, remote.garnisheeNotices),
    appeals: mergeById(local.appeals, remote.appeals),
    recoveries: mergeById(local.recoveries, remote.recoveries),
    courtDeposits: mergeById(local.courtDeposits, remote.courtDeposits),
    withdrawals: mergeById(local.withdrawals, remote.withdrawals),
    expenses: mergeById(local.expenses, remote.expenses),
    auditLogs: mergeById(local.auditLogs, remote.auditLogs),
  };
}

export function mergeWorkspaceSnapshots(
  local: LegalWorkspaceSnapshot,
  remote: LegalWorkspaceSnapshot,
): LegalWorkspaceSnapshot {
  const mergedCases: Record<string, LegalCaseBundle> = { ...remote.cases };
  for (const [id, localBundle] of Object.entries(local.cases)) {
    const remoteBundle = mergedCases[id];
    mergedCases[id] = remoteBundle ? mergeCaseBundles(localBundle, remoteBundle) : localBundle;
  }
  return {
    schemaVersion: 1,
    exportedAt: Date.now(),
    cases: mergedCases,
    drafts: { ...remote.drafts, ...local.drafts },
  };
}

export async function syncWorkspaceWithAdapter(params: {
  uid: string;
  repo: LegalCaseRepository;
  adapter: FirestoreSyncAdapter;
}): Promise<CloudSyncReport> {
  const { uid, repo, adapter } = params;
  const casesColPath = ['users', uid, 'legalCases'];

  const remoteCaseDocs = await adapter.getCollectionDocs(casesColPath);
  const remoteCasesMap: Record<string, LegalCaseBundle> = {};
  const remoteAppendIdMap = new Map<string, Set<string>>();

  for (const rawCase of remoteCaseDocs) {
    const lc = rawCase as unknown as LegalCase;
    if (!lc.id) continue;
    const base = [...casesColPath, lc.id];

    const [
      documents, advocates, feePayments, hearings, tasks, summons, bailiffVisits,
      decreeServices, executionCases, showCauseNotices, garnisheeNotices, appeals,
      recoveries, courtDeposits, withdrawals, expenses, auditLogs,
    ] = await Promise.all([
      adapter.getCollectionDocs([...base, 'documents']),
      adapter.getCollectionDocs([...base, 'advocates']),
      adapter.getCollectionDocs([...base, 'feePayments']),
      adapter.getCollectionDocs([...base, 'hearings']),
      adapter.getCollectionDocs([...base, 'tasks']),
      adapter.getCollectionDocs([...base, 'summons']),
      adapter.getCollectionDocs([...base, 'bailiffVisits']),
      adapter.getCollectionDocs([...base, 'decreeServices']),
      adapter.getCollectionDocs([...base, 'executionCases']),
      adapter.getCollectionDocs([...base, 'showCauseNotices']),
      adapter.getCollectionDocs([...base, 'garnisheeNotices']),
      adapter.getCollectionDocs([...base, 'appeals']),
      adapter.getCollectionDocs([...base, 'recoveries']),
      adapter.getCollectionDocs([...base, 'courtDeposits']),
      adapter.getCollectionDocs([...base, 'withdrawals']),
      adapter.getCollectionDocs([...base, 'expenses']),
      adapter.getCollectionDocs([...base, 'auditLogs']),
    ]);

    const bundle: LegalCaseBundle = {
      legalCase: lc,
      documents: documents as unknown as LegalCaseBundle['documents'],
      advocates: advocates as unknown as LegalCaseBundle['advocates'],
      feePayments: feePayments as unknown as LegalCaseBundle['feePayments'],
      hearings: hearings as unknown as LegalCaseBundle['hearings'],
      tasks: tasks as unknown as LegalCaseBundle['tasks'],
      summons: summons as unknown as LegalCaseBundle['summons'],
      bailiffVisits: bailiffVisits as unknown as LegalCaseBundle['bailiffVisits'],
      decreeServices: decreeServices as unknown as LegalCaseBundle['decreeServices'],
      executionCases: executionCases as unknown as LegalCaseBundle['executionCases'],
      showCauseNotices: showCauseNotices as unknown as LegalCaseBundle['showCauseNotices'],
      garnisheeNotices: garnisheeNotices as unknown as LegalCaseBundle['garnisheeNotices'],
      appeals: appeals as unknown as LegalCaseBundle['appeals'],
      recoveries: recoveries as unknown as LegalCaseBundle['recoveries'],
      courtDeposits: courtDeposits as unknown as LegalCaseBundle['courtDeposits'],
      withdrawals: withdrawals as unknown as LegalCaseBundle['withdrawals'],
      expenses: expenses as unknown as LegalCaseBundle['expenses'],
      auditLogs: auditLogs as unknown as LegalCaseBundle['auditLogs'],
    };

    for (const sub of APPEND_ONLY_SUBCOLLECTIONS) {
      remoteAppendIdMap.set(
        `${lc.id}:${sub}`,
        new Set((bundle[sub] as Array<{ id: string }>).map((x) => x.id)),
      );
    }
    remoteCasesMap[lc.id] = bundle;
  }

  const localSnap = repo.exportSnapshot();
  const merged = mergeWorkspaceSnapshots(localSnap, {
    schemaVersion: 1,
    exportedAt: Date.now(),
    cases: remoteCasesMap,
    drafts: {},
  });
  repo.importSnapshot(merged);

  let pushedCases = 0;
  let pushedSubDocs = 0;
  let skippedAppendDocs = 0;

  for (const bundle of Object.values(merged.cases)) {
    const casePayload = sanitizeForFirestore({ ...bundle.legalCase, uid });
    const base = [...casesColPath, bundle.legalCase.id];
    await adapter.setDocAt(base, casePayload as unknown as Record<string, unknown>);
    pushedCases += 1;

    for (const sub of MUTABLE_SUBCOLLECTIONS) {
      const arr = bundle[sub] as Array<{ id: string }>;
      for (const item of arr) {
        await adapter.setDocAt([...base, sub, item.id], sanitizeForFirestore(item) as unknown as Record<string, unknown>);
        pushedSubDocs += 1;
      }
    }

    for (const sub of APPEND_ONLY_SUBCOLLECTIONS) {
      let existingIds = remoteAppendIdMap.get(`${bundle.legalCase.id}:${sub}`);
      if (!existingIds) {
        existingIds = await adapter.getExistingDocIds([...base, sub]);
      }
      const arr = bundle[sub] as Array<{ id: string }>;
      for (const item of arr) {
        if (existingIds.has(item.id)) {
          skippedAppendDocs += 1;
          continue;
        }
        await adapter.setDocAt([...base, sub, item.id], sanitizeForFirestore(item) as unknown as Record<string, unknown>);
        existingIds.add(item.id);
        pushedSubDocs += 1;
      }
    }
  }

  return {
    pulledCases: remoteCaseDocs.length,
    pushedCases,
    pushedSubDocs,
    skippedAppendDocs,
    syncedAt: Date.now(),
  };
}

export interface FirebaseAuthUserInfo {
  uid: string;
  email: string | null;
  displayName: string | null;
}

async function getFirebaseRuntime(config: FirebaseWebConfig) {
  const [{ initializeApp, getApps, getApp }, authMod, fsMod] = await Promise.all([
    import('firebase/app'),
    import('firebase/auth'),
    import('firebase/firestore/lite'),
  ]);
  const appName = `vyaj-legal-${config.projectId}`;
  const existing = getApps().find((a) => a.name === appName);
  const app = existing ? getApp(appName) : initializeApp(config, appName);
  const auth = authMod.getAuth(app);
  const db = fsMod.getFirestore(app);
  return { app, auth, db, authMod, fsMod };
}

export async function getCurrentFirebaseUser(config: FirebaseWebConfig): Promise<FirebaseAuthUserInfo | null> {
  const { auth, authMod } = await getFirebaseRuntime(config);
  if (auth.currentUser) {
    return {
      uid: auth.currentUser.uid,
      email: auth.currentUser.email,
      displayName: auth.currentUser.displayName,
    };
  }
  return new Promise((resolve) => {
    const unsub = authMod.onAuthStateChanged(auth, (u) => {
      unsub();
      resolve(u ? { uid: u.uid, email: u.email, displayName: u.displayName } : null);
    });
  });
}

export async function signInWithGoogleFirebase(config: FirebaseWebConfig): Promise<FirebaseAuthUserInfo> {
  const { auth, authMod } = await getFirebaseRuntime(config);
  const provider = new authMod.GoogleAuthProvider();
  const cred = await authMod.signInWithPopup(auth, provider);
  return { uid: cred.user.uid, email: cred.user.email, displayName: cred.user.displayName };
}

export async function signInWithEmailFirebase(
  config: FirebaseWebConfig,
  email: string,
  password: string,
  createNew: boolean = false,
): Promise<FirebaseAuthUserInfo> {
  const { auth, authMod } = await getFirebaseRuntime(config);
  const cred = createNew
    ? await authMod.createUserWithEmailAndPassword(auth, email.trim(), password)
    : await authMod.signInWithEmailAndPassword(auth, email.trim(), password);
  return { uid: cred.user.uid, email: cred.user.email, displayName: cred.user.displayName };
}

export async function signOutFirebase(config: FirebaseWebConfig): Promise<void> {
  const { auth, authMod } = await getFirebaseRuntime(config);
  await authMod.signOut(auth);
}

export async function runLiveFirestoreSync(
  config: FirebaseWebConfig,
  repo: LegalCaseRepository,
): Promise<CloudSyncReport> {
  const { db, fsMod } = await getFirebaseRuntime(config);
  const user = await getCurrentFirebaseUser(config);
  if (!user) throw new Error('Sign in to Firebase before syncing.');

  const adapter: FirestoreSyncAdapter = {
    async getCollectionDocs(pathSegments: string[]) {
      const colRef = fsMod.collection(db, pathSegments[0]!, ...pathSegments.slice(1));
      const snap = await fsMod.getDocs(colRef);
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }));
    },
    async getExistingDocIds(pathSegments: string[]) {
      const colRef = fsMod.collection(db, pathSegments[0]!, ...pathSegments.slice(1));
      const snap = await fsMod.getDocs(colRef);
      return new Set(snap.docs.map((d) => d.id));
    },
    async setDocAt(pathSegments: string[], data: Record<string, unknown>) {
      const docRef = fsMod.doc(db, pathSegments[0]!, ...pathSegments.slice(1));
      await fsMod.setDoc(docRef, data, { merge: false });
    },
  };

  const report = await syncWorkspaceWithAdapter({ uid: user.uid, repo, adapter });
  saveCloudSyncMeta({
    lastSyncedAt: report.syncedAt,
    lastUserEmail: user.email,
    lastProjectId: config.projectId,
    lastSummary: `Synced ${report.pushedCases} case(s), ${report.pushedSubDocs} doc(s), pulled ${report.pulledCases}`,
  });
  return report;
}
