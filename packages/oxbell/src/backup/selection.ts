import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

export type BackupSelection = { version: 1; store: 'drive' } | {
  version: 1; store: 'github'; repository: string; repositoryId: string;
  credentialName: string; googleAccount: string; branch?: string;
};
export const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const DEFAULT: BackupSelection = { version: 1, store: 'drive' };
export class BackupSelectionError extends Error {
  constructor() { super('Backup store settings are invalid or unsafe. Fix backup/store.json in the OxBell home.'); }
  readonly code = 'selection-damaged';
}
class BackupSelectionBusyError extends Error {
  readonly code = 'selection-busy';
  constructor() { super('Another backup selector holds backup/store.json.lock. Retry when it finishes. After an interrupted write, stop selectors before removing that lock.'); }
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
function validate(value: unknown): BackupSelection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BackupSelectionError();
  const item = value as Record<string, unknown>;
  const fields = item.store === 'drive' ? ['version', 'store'] : ['version', 'store', 'repository', 'repositoryId', 'credentialName', 'googleAccount', ...(item.branch === undefined ? [] : ['branch'])];
  if (item.version !== 1 || Object.keys(item).length !== fields.length || !fields.every((key) => Object.hasOwn(item, key))) throw new BackupSelectionError();
  if (item.store === 'drive') return { ...DEFAULT };
  if (item.store !== 'github' || (item.branch !== undefined && (typeof item.branch !== 'string' || !item.branch || item.branch.length > 255 || /[\p{C}]/u.test(item.branch))) || typeof item.repository !== 'string' || !REPOSITORY.test(item.repository)
    || ['.', '..'].includes(item.repository.split('/')[1]!)
    || typeof item.repositoryId !== 'string' || !/^[A-Za-z0-9_=-]{1,256}$/.test(item.repositoryId)
    || typeof item.credentialName !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(item.credentialName)
    || typeof item.googleAccount !== 'string' || !/^[^\s@\p{C}]{1,128}@[^\s@\p{C}]{1,125}$/u.test(item.googleAccount)) throw new BackupSelectionError();
  return item as BackupSelection;
}
async function directories(home: string, create: boolean) {
  for (const path of [resolve(home), join(resolve(home), 'backup')]) {
    if (create) await mkdir(path, { recursive: path === resolve(home), mode: 0o700 }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    if (!(await lstat(path)).isDirectory()) throw new BackupSelectionError();
  }
}
async function regular(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > 4096) throw new BackupSelectionError();
  return info;
}
/** Missing settings retain Drive; malformed or linked settings never silently select it. */
export async function readBackupSelection(home: string): Promise<BackupSelection> {
  let handle;
  try {
    await directories(home, false);
    const path = join(home, 'backup', 'store.json'), before = await regular(path);
    handle = await open(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
    const current = await handle.stat();
    if (current.ino !== before.ino || current.dev !== before.dev || !current.isFile()) throw new BackupSelectionError();
    const bytes = Buffer.alloc(4097);
    let size = 0;
    while (size < bytes.length) {
      const result = await handle.read(bytes, size, bytes.length - size, null);
      if (!result.bytesRead) break;
      size += result.bytesRead;
    }
    if (size > 4096) throw new BackupSelectionError();
    return validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))));
  } catch (error) {
    if (missing(error)) return { ...DEFAULT };
    throw new BackupSelectionError();
  } finally { await handle?.close(); }
}
/** Serialize CLI/worker writes; migrations commit only if their original selection is still current. */
export async function writeBackupSelection(home: string, selection: BackupSelection, expected?: BackupSelection): Promise<boolean> {
  const value = validate(selection);
  const path = join(home, 'backup', 'store.json'), temporary = `${path}.${randomUUID()}.tmp`;
  let lock;
  try {
    await directories(home, true);
    for (let attempt = 0; !lock; attempt++) {
      try { lock = await open(`${path}.lock`, 'wx', 0o600); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (attempt === 100) throw new BackupSelectionBusyError();
        await delay(25);
      }
    }
    // Network discovery happens outside this short lock. Never replace a later user choice.
    if (expected && !isDeepStrictEqual(await readBackupSelection(home), expected)) return false;
    try { await regular(path); } catch (error) { if (!missing(error)) throw error; }
    const handle = await open(temporary, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, path);
    return true;
  } catch (error) { throw error instanceof BackupSelectionBusyError ? error : new BackupSelectionError(); }
  finally {
    await rm(temporary, { force: true }).catch(() => {});
    if (lock) { await lock.close(); await rm(`${path}.lock`, { force: true }); }
  }
}
