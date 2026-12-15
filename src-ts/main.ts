import { initLegalWasm, isWasmActive } from './core/wasm-bridge.js';
import { runIsolated } from './core/feature-flags.js';
import { isIdleLockDue, loadPinRecord } from './core/pin-security.js';
import { LegalCaseRepository, type LegalWorkspaceSnapshot } from './data/legal-case-repo.js';
import { requestPersistentStorage } from './data/legal-document-vault.js';
import { isBackupDue } from './data/gdrive-smart-backup.js';
import { clearNode, el } from './ui/dom-utils.js';
import { handleTopModalPop, RouteStack } from './ui/nav-history.js';
import { mountPinLockScreen } from './ui/pin-lock-screen.js';
import { renderCasesDashboard } from './features/legal-cases.js';

const STORAGE_KEY = 'vyaj_legal_pro_x_workspace_v1';
const BACKUP_STATE_KEY = 'vyaj_legal_gdrive_backup_state_v1';

type Route =
  | { kind: 'dashboard' }
  | { kind: 'case'; caseId: string }
  | { kind: 'calendar' }
  | { kind: 'reports'; caseId?: string }
  | { kind: 'settings' };

async function boot(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) return;

  await initLegalWasm('./wasm/legal_engine.wasm');
  void requestPersistentStorage();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }

  const repo = new LegalCaseRepository();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) repo.importSnapshot(JSON.parse(raw) as LegalWorkspaceSnapshot);
  } catch {
    // Corrupted local cache ignored safely
  }

  repo.subscribe('all', () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(repo.exportSnapshot()));
    } catch {
      // Storage quota handled gracefully
    }
  });

  let isLocked = Boolean(loadPinRecord()?.enabled);
  let lastActivityMs = Date.now();
  let cleanupView: (() => void) | null = null;
  let idleTimerId: number | null = null;

  const markActivity = (): void => { lastActivityMs = Date.now(); };
  window.addEventListener('pointerdown', markActivity, { passive: true });
  window.addEventListener('keydown', markActivity, { passive: true });

  function lockApp(): void {
    const rec = loadPinRecord();
    if (!rec?.enabled) return;
    if (cleanupView) { cleanupView(); cleanupView = null; }
    if (idleTimerId !== null) { window.clearInterval(idleTimerId); idleTimerId = null; }
    isLocked = true;
    mountPinLockScreen({
      root: root!,
      record: rec,
      onUnlocked: () => {
        isLocked = false;
        lastActivityMs = Date.now();
        mountMainApp();
      },
    });
  }

  function mountMainApp(): void {
    const routeStack = new RouteStack<Route>({ kind: 'dashboard' });
    let suppressNextPop = false;

    if (window.history && typeof window.history.replaceState === 'function') {
      window.history.replaceState({ vyajRoute: { kind: 'dashboard' } }, '');
    }

    const topBackBtn = el('button', {
      className: 'btn btn-sm',
      style: 'display:none;',
      onClick: () => goBack(),
    }, '← Back');

    const lockBtn = el('button', {
      className: 'btn btn-sm',
      style: loadPinRecord()?.enabled ? 'display:inline-flex;' : 'display:none;',
      onClick: () => lockApp(),
    }, 'Lock');

    const syncLockBtnVisibility = (): void => {
      lockBtn.style.display = loadPinRecord()?.enabled ? 'inline-flex' : 'none';
    };

    const topbar = el('header', { className: 'topbar' },
      el('div', { style: 'display:flex;align-items:center;gap:10px;' },
        topBackBtn,
        el('div', { className: 'brand', style: 'cursor:pointer', onClick: () => goHome() },
          el('span', { className: 'brand-title' }, 'VYAJ LEGAL PRO X'),
          el('span', { className: 'brand-sub' }, `Civil Court Cases · ${isWasmActive() ? 'Rust WASM i128 Active' : 'Exact BigInt Fallback'}`),
        ),
      ),
      el('div', { style: 'display:flex;align-items:center;gap:6px;' },
        lockBtn,
        el('span', { className: isWasmActive() ? 'badge badge-success' : 'badge badge-warn' }, isWasmActive() ? 'WASM 23KB' : 'BIGINT'),
      ),
    );
    const bannerSlot = el('div', { className: 'container', style: 'padding-bottom:0;' });
    const mainEl = el('main', { className: 'container' });
    clearNode(root!);
    root!.appendChild(topbar);
    root!.appendChild(bannerSlot);
    root!.appendChild(mainEl);

    try {
      const rawState = localStorage.getItem(BACKUP_STATE_KEY);
      const st = rawState ? JSON.parse(rawState) : { enabled: true, intervalDays: 7, lastBackupAt: null };
      if (repo.listCases().length > 0 && isBackupDue(st)) {
        bannerSlot.appendChild(
          el('div', { className: 'alert alert-warn', style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;' },
            el('span', {}, '7-Day Google Drive Smart Backup is due (skips automatically if unchanged).'),
            el('button', { className: 'btn btn-primary btn-sm', onClick: () => navigate({ kind: 'settings' }) }, 'Sync Now'),
          ),
        );
      }
    } catch {
      // ignore
    }

    if (idleTimerId !== null) window.clearInterval(idleTimerId);
    idleTimerId = window.setInterval(() => {
      if (!isLocked && isIdleLockDue(loadPinRecord(), lastActivityMs)) {
        lockApp();
      }
    }, 15_000);

    function syncTopBackButton(): void {
      topBackBtn.style.display = routeStack.current().kind !== 'dashboard' ? 'inline-flex' : 'none';
    }

    function navigate(next: Route): void {
      routeStack.push(next);
      if (window.history && typeof window.history.pushState === 'function') {
        window.history.pushState({ vyajRoute: next }, '');
      }
      void renderCurrent();
    }

    function goBack(): void {
      if (!routeStack.canGoBack()) {
        routeStack.reset({ kind: 'dashboard' });
        void renderCurrent();
        return;
      }
      if (window.history && window.history.length > 1) {
        window.history.back();
      } else {
        routeStack.pop();
        void renderCurrent();
      }
    }

    function goHome(): void {
      if (routeStack.current().kind === 'dashboard') return;
      routeStack.reset({ kind: 'dashboard' });
      suppressNextPop = true;
      if (window.history && typeof window.history.pushState === 'function') {
        window.history.pushState({ vyajRoute: { kind: 'dashboard' } }, '');
      }
      suppressNextPop = false;
      void renderCurrent();
    }

    window.onpopstate = (ev: PopStateEvent) => {
      if (suppressNextPop || isLocked) return;
      if (handleTopModalPop()) return;
      if (routeStack.canGoBack()) {
        routeStack.pop();
      } else {
        const stateRoute = (ev.state as { vyajRoute?: Route } | null)?.vyajRoute;
        routeStack.reset(stateRoute ?? { kind: 'dashboard' });
      }
      void renderCurrent();
    };

    async function renderCurrent(): Promise<void> {
      if (cleanupView) { cleanupView(); cleanupView = null; }
      syncTopBackButton();
      clearNode(mainEl);
      const currentView = routeStack.current();

      if (currentView.kind === 'dashboard') {
        runIsolated('dashboard', () => {
          cleanupView = renderCasesDashboard({
            container: mainEl,
            repo,
            onOpenCase: (caseId) => navigate({ kind: 'case', caseId }),
            onOpenCalendar: () => navigate({ kind: 'calendar' }),
            onOpenReports: (caseId) => navigate({ kind: 'reports', caseId }),
            onOpenSettings: () => navigate({ kind: 'settings' }),
          });
        }, undefined);
        return;
      }

      if (currentView.kind === 'case') {
        const { renderCaseWorkspace } = await import('./features/legal-case-details.js');
        cleanupView = renderCaseWorkspace({
          container: mainEl,
          repo,
          caseId: currentView.caseId,
          onBack: () => goBack(),
          onOpenReports: (cid) => navigate({ kind: 'reports', caseId: cid }),
        });
        return;
      }

      if (currentView.kind === 'calendar') {
        const { renderHearingCalendar } = await import('./features/legal-calendar.js');
        cleanupView = renderHearingCalendar({
          container: mainEl,
          repo,
          onOpenCase: (cid) => navigate({ kind: 'case', caseId: cid }),
          onBack: () => goBack(),
        });
        return;
      }

      if (currentView.kind === 'reports') {
        const { renderLegalReports } = await import('./features/legal-reports.js');
        cleanupView = renderLegalReports({
          container: mainEl,
          repo,
          initialCaseId: currentView.caseId,
          onBack: () => goBack(),
        });
        return;
      }

      if (currentView.kind === 'settings') {
        const { renderLegalSettings } = await import('./features/legal-settings.js');
        cleanupView = renderLegalSettings({
          container: mainEl,
          repo,
          onBack: () => goBack(),
          onPinStateChanged: syncLockBtnVisibility,
          onLockNow: lockApp,
        });
      }
    }

    void renderCurrent();
  }

  if (isLocked) {
    lockApp();
  } else {
    mountMainApp();
  }
}

void boot();
