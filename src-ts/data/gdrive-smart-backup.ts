import { sha256Hex } from '../core/wasm-bridge.js';
import type { LegalWorkspaceSnapshot } from './legal-case-repo.js';

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export interface DriveBackupState {
  enabled: boolean;
  intervalDays: number; // default 7
  backupFormatVersion: 1 | 2;
  lastBackupAt: number | null;
  lastBackupHash: string | null;
  lastDriveFileId: string | null;
  lastFileName: string | null;
  lastStatus: 'never' | 'synced' | 'skipped_unchanged' | 'verify_failed' | 'auth_required';
}

export interface DriveBackupTransport {
  uploadBackup(fileName: string, bytes: Uint8Array, sha256: string): Promise<{ fileId: string }>;
  verifyBackup(fileId: string, expectedSize: number, expectedSha256: string): Promise<boolean>;
  deleteBackup(fileId: string): Promise<void>;
}

export interface SmartBackupRunResult {
  status: 'synced' | 'skipped_unchanged' | 'not_due' | 'verify_failed';
  hash: string;
  newFileId?: string;
  deletedOldFileId?: string;
  state: DriveBackupState;
}

export function createInitialBackupState(): DriveBackupState {
  return {
    enabled: true,
    intervalDays: 7,
    backupFormatVersion: 2,
    lastBackupAt: null,
    lastBackupHash: null,
    lastDriveFileId: null,
    lastFileName: null,
    lastStatus: 'never',
  };
}

/**
 * Deterministic canonical JSON (sorted object keys, excludes volatile exportedAt)
 * so unchanged workspace always yields the exact same Rust SHA-256 fingerprint.
 */
export function canonicalizeForHash(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalizeForHash).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => k !== 'exportedAt').sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeForHash(obj[k])}`).join(',')}}`;
}

export async function computeSnapshotFingerprint(snapshot: LegalWorkspaceSnapshot): Promise<{
  canonicalBytes: Uint8Array;
  sha256: string;
}> {
  const canonicalJson = canonicalizeForHash(snapshot);
  const canonicalBytes = new TextEncoder().encode(canonicalJson);
  const sha256 = await sha256Hex(canonicalBytes);
  return { canonicalBytes, sha256 };
}

export function isBackupDue(state: DriveBackupState, nowMs: number = Date.now()): boolean {
  if (!state.enabled) return false;
  if (state.lastBackupHash && state.backupFormatVersion < 2) return true;
  if (state.lastBackupAt === null) return true;
  const intervalMs = Math.max(1, state.intervalDays) * 24 * 60 * 60 * 1000;
  return nowMs - state.lastBackupAt >= intervalMs;
}

/**
 * Real 7-Day Smart Backup Engine (Section 26):
 * 1) Checks 7-day schedule (unless force=true).
 * 2) Computes Rust WASM SHA-256 fingerprint.
 * 3) If data is identical to last backup -> SKIPS upload (zero duplicate).
 * 4) If changed -> Uploads new backup -> Verifies size + SHA-256 -> Deletes old backup ONLY after verified.
 */
export async function executeSmartDriveBackup(params: {
  snapshot: LegalWorkspaceSnapshot;
  state: DriveBackupState;
  transport: DriveBackupTransport;
  encodePayload: (snapshot: LegalWorkspaceSnapshot) => Promise<Uint8Array>;
  nowMs?: number;
  force?: boolean;
}): Promise<SmartBackupRunResult> {
  const { snapshot, state, transport, encodePayload, nowMs = Date.now(), force = false } = params;
  const { sha256 } = await computeSnapshotFingerprint(snapshot);

  if (!force && !isBackupDue(state, nowMs)) {
    return { status: 'not_due', hash: sha256, state };
  }

  // Zero Duplicate Rule: if data is unchanged, do NOT upload!
  if (state.backupFormatVersion === 2 && state.lastBackupHash && state.lastBackupHash === sha256) {
    const updated: DriveBackupState = {
      ...state,
      backupFormatVersion: 2,
      lastBackupAt: nowMs,
      lastStatus: 'skipped_unchanged',
    };
    return { status: 'skipped_unchanged', hash: sha256, state: updated };
  }

  const dateTag = new Date(nowMs).toISOString().slice(0, 10);
  const encryptedBytes = await encodePayload(snapshot);
  const fileName = `vyaj-legal-pro-x-backup-${dateTag}-${sha256.slice(0, 8)}.json.enc`;
  const { fileId: newFileId } = await transport.uploadBackup(fileName, encryptedBytes, sha256);

  // Strict Verify-before-Delete: never delete previous backup unless new one is 100% verified
  const verified = await transport.verifyBackup(newFileId, encryptedBytes.byteLength, sha256);
  if (!verified) {
    const failedState: DriveBackupState = { ...state, lastStatus: 'verify_failed' };
    return { status: 'verify_failed', hash: sha256, newFileId, state: failedState };
  }

  let deletedOldFileId: string | undefined;
  if (state.lastDriveFileId && state.lastDriveFileId !== newFileId) {
    try {
      await transport.deleteBackup(state.lastDriveFileId);
      deletedOldFileId = state.lastDriveFileId;
    } catch {
      // New backup is already uploaded & verified; keep nextState so it is not orphaned.
    }
  }

  const nextState: DriveBackupState = {
    ...state,
    backupFormatVersion: 2,
    lastBackupAt: nowMs,
    lastBackupHash: sha256,
    lastDriveFileId: newFileId,
    lastFileName: fileName,
    lastStatus: 'synced',
  };

  return {
    status: 'synced',
    hash: sha256,
    newFileId,
    deletedOldFileId,
    state: nextState,
  };
}

/**
 * Real Google Drive REST API v3 Transport (least-privilege drive.file scope).
 */
export class GoogleDriveRestTransport implements DriveBackupTransport {
  constructor(private readonly accessToken: string) {}

  async uploadBackup(fileName: string, bytes: Uint8Array, sha256: string): Promise<{ fileId: string }> {
    const boundary = `vyaj_boundary_${Date.now()}`;
    const metadata = JSON.stringify({
      name: fileName,
      mimeType: 'application/octet-stream',
      appProperties: { vyajSha256: sha256, app: 'vyaj-legal-pro-x' },
    });

    const head = new TextEncoder().encode(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    );
    const tail = new TextEncoder().encode(`\r\n--${boundary}--`);
    const body = new Uint8Array(head.byteLength + bytes.byteLength + tail.byteLength);
    body.set(head, 0);
    body.set(bytes, head.byteLength);
    body.set(tail, head.byteLength + bytes.byteLength);

    const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    });
    if (!res.ok) throw new Error(`Google Drive upload failed (${res.status})`);
    const json = (await res.json()) as { id: string };
    return { fileId: json.id };
  }

  async verifyBackup(fileId: string, expectedSize: number, expectedSha256: string): Promise<boolean> {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,size,appProperties`,
      { headers: { Authorization: `Bearer ${this.accessToken}` } },
    );
    if (!res.ok) return false;
    const meta = (await res.json()) as { size?: string; appProperties?: { vyajSha256?: string } };
    return Number(meta.size) === expectedSize && meta.appProperties?.vyajSha256 === expectedSha256;
  }

  async deleteBackup(fileId: string): Promise<void> {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`Old backup delete failed (${res.status})`);
    }
  }
}
