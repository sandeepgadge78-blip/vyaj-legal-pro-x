const PIN_STORAGE_KEY = 'vyaj_legal_pin_security_v1';
const PBKDF2_ITERATIONS = 210_000;
const MAX_FAILED_ATTEMPTS = 5;
const BASE_LOCKOUT_MS = 30_000;

export interface PinSecurityRecord {
  enabled: boolean;
  saltBase64: string;
  hashBase64: string;
  iterations: number;
  autoLockMinutes: number;
  failedAttempts: number;
  lockoutCount: number;
  lockedUntilMs: number;
  updatedAt: number;
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] ?? 0);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

export function validatePinFormat(pin: string): string | null {
  if (!/^\d{8,12}$/.test(pin.trim())) {
    return 'New PIN must be 8 to 12 numeric digits (0-9).';
  }
  return null;
}

async function derivePinHash(pin: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
    keyMaterial,
    256,
  );
  return new Uint8Array(bits);
}

export async function createPinRecord(pin: string, autoLockMinutes: number = 5): Promise<PinSecurityRecord> {
  const err = validatePinFormat(pin);
  if (err) throw new Error(err);
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePinHash(pin.trim(), salt, PBKDF2_ITERATIONS);
  return {
    enabled: true,
    saltBase64: toBase64(salt),
    hashBase64: toBase64(hash),
    iterations: PBKDF2_ITERATIONS,
    autoLockMinutes: Math.max(1, Math.min(120, Math.round(autoLockMinutes))),
    failedAttempts: 0,
    lockoutCount: 0,
    lockedUntilMs: 0,
    updatedAt: Date.now(),
  };
}

export async function verifyPinAttempt(
  record: PinSecurityRecord,
  enteredPin: string,
  nowMs: number = Date.now(),
): Promise<{
  ok: boolean;
  reason?: string;
  updatedRecord: PinSecurityRecord;
  lockRemainingSec?: number;
}> {
  if (!record.enabled) {
    return { ok: true, updatedRecord: record };
  }

  if (record.lockedUntilMs > nowMs) {
    const remSec = Math.ceil((record.lockedUntilMs - nowMs) / 1000);
    return {
      ok: false,
      reason: `Too many wrong attempts. Try again in ${remSec}s.`,
      updatedRecord: record,
      lockRemainingSec: remSec,
    };
  }

  const salt = fromBase64(record.saltBase64);
  const expected = fromBase64(record.hashBase64);
  const actual = await derivePinHash(enteredPin.trim(), salt, record.iterations || PBKDF2_ITERATIONS);

  if (constantTimeEqual(actual, expected)) {
    return {
      ok: true,
      updatedRecord: { ...record, failedAttempts: 0, lockoutCount: 0, lockedUntilMs: 0 },
    };
  }

  const nextFailed = record.failedAttempts + 1;
  if (nextFailed >= MAX_FAILED_ATTEMPTS) {
    const nextLockouts = record.lockoutCount + 1;
    const penaltyMs = Math.min(15 * 60_000, BASE_LOCKOUT_MS * (2 ** (nextLockouts - 1)));
    const remSec = Math.ceil(penaltyMs / 1000);
    return {
      ok: false,
      reason: `Wrong PIN (${MAX_FAILED_ATTEMPTS}/${MAX_FAILED_ATTEMPTS}). Locked for ${remSec}s.`,
      updatedRecord: {
        ...record,
        failedAttempts: 0,
        lockoutCount: nextLockouts,
        lockedUntilMs: nowMs + penaltyMs,
      },
      lockRemainingSec: remSec,
    };
  }

  return {
    ok: false,
    reason: `Incorrect PIN (${MAX_FAILED_ATTEMPTS - nextFailed} attempts left).`,
    updatedRecord: { ...record, failedAttempts: nextFailed },
  };
}

export function isIdleLockDue(
  record: PinSecurityRecord | null,
  lastActivityMs: number,
  nowMs: number = Date.now(),
): boolean {
  if (!record || !record.enabled) return false;
  const timeoutMs = Math.max(1, record.autoLockMinutes) * 60_000;
  return nowMs - lastActivityMs >= timeoutMs;
}

export function loadPinRecord(): PinSecurityRecord | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PIN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PinSecurityRecord>;
    if (!parsed.enabled || !parsed.saltBase64 || !parsed.hashBase64) return null;
    return {
      enabled: true,
      saltBase64: parsed.saltBase64,
      hashBase64: parsed.hashBase64,
      iterations: parsed.iterations ?? PBKDF2_ITERATIONS,
      autoLockMinutes: parsed.autoLockMinutes ?? 5,
      failedAttempts: parsed.failedAttempts ?? 0,
      lockoutCount: parsed.lockoutCount ?? 0,
      lockedUntilMs: parsed.lockedUntilMs ?? 0,
      updatedAt: parsed.updatedAt ?? Date.now(),
    };
  } catch {
    return null;
  }
}

export function savePinRecord(record: PinSecurityRecord | null): void {
  if (typeof localStorage === 'undefined') return;
  if (!record || !record.enabled) {
    localStorage.removeItem(PIN_STORAGE_KEY);
  } else {
    localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(record));
  }
}
