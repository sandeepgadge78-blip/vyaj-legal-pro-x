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
