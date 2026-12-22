import type { Stats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import type { PreparedArchive } from './archive.js';
import type { Gwscli } from '../google/gwscli.js';

export type BackupStoreKind = 'drive' | 'github';
export interface StoredBackup { fileId: string; folderId: string; owned: boolean }
export interface OwnedBackup extends StoredBackup { snapshotId: string }
export interface BackupCandidate { snapshotId: string; fileId: string }
export interface BackupRetention {
  /** Undefined means missing, changed, incomplete or otherwise ineligible for removal. */
  current(receipt: OwnedBackup): Promise<'live' | 'removed' | undefined>;
  /** Recheck ownership and location immediately before removal; false preserves the file. */
  remove(receipt: OwnedBackup): Promise<boolean>;
}

/** Remote operations only. Packing, verification, retry, quota and publication stay shared. */
export interface BackupStore {
  readonly kind: BackupStoreKind;
  /** Account for Drive; immutable repository identity for GitHub. Persisted with each job. */
  readonly identity: string;
  /** Validate selection without network access. */
  requireIdentity(): void;
  /** Validate or prepare backend-local state needed by queued work. */
  prepare(): Promise<void>;
  upload(snapshotId: string, bytes: Buffer, temporary: string, work?: Omit<PreparedArchive, 'bytes'>): Promise<StoredBackup>;
  list(): Promise<BackupCandidate[]>;
  download(snapshotId: string, destination: string): Promise<void>;
  retention(): Promise<BackupRetention | undefined>;
}
export interface BackupStoreOptions { home: string; gwscli?: Gwscli; store?: BackupStore }
export class BackupStoreError extends Error {
  constructor(readonly kind: string, message: string) { super(message); }
  get code(): string { return this.kind; }
}
export class RestoreError extends BackupStoreError {
  constructor(code: string, message: string) { super(code, message); this.name = 'RestoreError'; }
}

/** Bounded reads also refuse links and a path replaced between inspection and open. */
export async function readBackupInput(path: string, maximum: number): Promise<Buffer> {
  const before = await lstat(path);
  if (!before.isFile() || before.nlink !== 1 || before.size > maximum) {
    throw new RestoreError('unsafe-path', 'Restore input must be a regular, unlinked file within its size limit.');
  }
  const handle = await open(path, 'r');
  try {
    if (!sameNode(before, await handle.stat())) throw new RestoreError('changed', 'Restore input changed while opening.');
    const data = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (offset !== before.size || !sameBytes(before, after) || before.ctimeMs !== after.ctimeMs) {
      throw new RestoreError('changed', 'Restore input changed while reading.');
    }
    return data.subarray(0, offset);
  } finally { await handle.close(); }
}

function sameNode(a: Stats, b: Stats) { return a.dev === b.dev && a.ino === b.ino; }
function sameBytes(a: Stats, b: Stats) { return sameNode(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs; }
