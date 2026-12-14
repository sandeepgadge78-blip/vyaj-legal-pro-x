export interface LegalFeatureFlags {
  ENABLE_LEGAL_PRO_X: boolean;
  ENABLE_PDF_OCR_WORKER: boolean;
  ENABLE_RUST_WASM: boolean;
  ENABLE_GDRIVE_7DAY_AUTO_BACKUP: boolean;
  ENABLE_HEARING_REMINDERS: boolean;
}

const DEFAULT_FLAGS: LegalFeatureFlags = {
  ENABLE_LEGAL_PRO_X: true,
  ENABLE_PDF_OCR_WORKER: true,
  ENABLE_RUST_WASM: true,
  ENABLE_GDRIVE_7DAY_AUTO_BACKUP: true,
  ENABLE_HEARING_REMINDERS: true,
};

let runtimeFlags: LegalFeatureFlags = { ...DEFAULT_FLAGS };

export function getFeatureFlags(): Readonly<LegalFeatureFlags> {
  return runtimeFlags;
}

export function setFeatureFlag<K extends keyof LegalFeatureFlags>(
  key: K,
  value: LegalFeatureFlags[K],
): void {
  runtimeFlags = { ...runtimeFlags, [key]: value };
}

export function runIsolated<T>(
  moduleName: string,
  fn: () => T,
  fallback: T,
): { ok: true; value: T } | { ok: false; value: T; error: string } {
  try {
    return { ok: true, value: fn() };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[ErrorIsolation:${moduleName}]`, message);
    return { ok: false, value: fallback, error: message };
  }
}
