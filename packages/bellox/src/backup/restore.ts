import type { Stats } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { resolveBackupStore } from './driveStore.js';
import { RestoreError, readBackupInput, type BackupStoreOptions } from './store.js';
export { RestoreError } from './store.js';
import { verifySnapshot, type SnapshotFile } from './snapshot.js';
export { findBackupFolder } from './driveStore.js';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ARCHIVE_LIMIT = 96 * 1024 * 1024;
export interface RestoreOptions extends BackupStoreOptions { destination: string; overwrite?: boolean }
export interface RestoreReceipt { snapshotId: string; destination: string; files: number }
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const sameNode = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;
const sameBytes = (a: Stats, b: Stats) => sameNode(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs;
async function info(path: string): Promise<Stats | undefined> {
  try { return await lstat(path); } catch (error) { if (missing(error)) return undefined; throw error; }
}
/** Names are candidates; restore verifies every byte before publication. */
export async function listSnapshots(options: BackupStoreOptions) {
  return resolveBackupStore(options).list();
}

interface PlannedFile { file: SnapshotFile; target: string; before?: Stats }
async function preflight(destination: string, files: SnapshotFile[], overwrite: boolean) {
  const directories = new Map<string, Stats>();
  const root = await info(destination);
  if (root) {
    if (!root.isDirectory()) throw new RestoreError('unsafe-path', 'Restore destination must be a real directory.');
    if (!overwrite && (await readdir(destination)).length) throw new RestoreError('not-empty', 'Restore destination is not empty; use the explicit overwrite option.');
    directories.set(destination, root);
  }
  const plan: PlannedFile[] = [];
  for (const file of files) {
    let path = destination, absent = !root;
    const parts = file.path.split('/');
    for (const part of parts.slice(0, -1)) {
      path = join(path, part);
      if (absent) continue;
      const current = await info(path);
      if (!current) { absent = true; continue; }
      if (!current.isDirectory()) throw new RestoreError('unsafe-path', 'Restore refuses linked or non-directory target paths.');
      directories.set(path, current);
    }
    const target = join(destination, ...parts), before = absent ? undefined : await info(target);
    if (before && (!before.isFile() || before.nlink !== 1)) throw new RestoreError('unsafe-path', 'Restore refuses links and non-file target leaves.');
    if (before && !overwrite) throw new RestoreError('not-empty', 'Restore would overwrite existing local state.');
    plan.push({ file, target, before });
  }
  return { plan, directories };
}

/** Overlay only snapshot paths. The runtime and other restore writers must be stopped. */
async function publish(destination: string, files: SnapshotFile[], overwrite: boolean) {
  const { plan, directories } = await preflight(destination, files, overwrite);
  const stage = await mkdtemp(join(dirname(destination), '.bellox-restore-'));
  const made: string[] = [];
  const actions: { target: string; prior?: string; installed: boolean; staged: Stats }[] = [];
  let keepRecovery = false;
  async function directory(path: string) {
    const expected = directories.get(path), current = await info(path);
    if (expected) {
      if (!current?.isDirectory() || !sameNode(expected, current)) throw new RestoreError('changed', 'Restore destination changed during publication.');
    } else {
      if (current) throw new RestoreError('changed', 'A restore destination path appeared during publication.');
      await mkdir(path, { mode: 0o700 });
      made.push(path); directories.set(path, await lstat(path));
    }
  }
  async function unchangedDirectories(last: string) {
    let path = destination;
    const chain = [path];
    for (const part of relative(destination, last).split(sep).filter(Boolean)) {
      path = join(path, part); chain.push(path);
    }
    for (const path of chain) {
      const expected = directories.get(path), current = await info(path);
      if (!expected || !current?.isDirectory() || !sameNode(expected, current)) {
        throw new RestoreError('changed', 'Restore rollback refuses a changed directory path.');
      }
    }
  }
  try {
    for (const [index, item] of plan.entries()) await writeFile(join(stage, `new-${index}`), item.file.data, { flag: 'wx', mode: 0o600 });
    // Refuse unsupported filesystems before moving any existing file into recovery.
    if (plan.length) {
      const probe = join(stage, 'link-check');
      try { await link(join(stage, 'new-0'), probe); }
      catch { throw new RestoreError('hard-link-unavailable', 'Restore needs same-filesystem hard links; the destination was not changed.'); }
      await unlink(probe);
    }
    if (!overwrite && directories.has(destination) && (await readdir(destination)).length) throw new RestoreError('changed', 'Restore destination is no longer empty.');
    await directory(destination);
    for (const [index, item] of plan.entries()) {
      await directory(destination);
      let parent = destination;
      for (const part of item.file.path.split('/').slice(0, -1)) { parent = join(parent, part); await directory(parent); }
      const current = await info(item.target);
      if (item.before ? !current || !sameBytes(item.before, current) || item.before.ctimeMs !== current.ctimeMs : current) {
        throw new RestoreError('changed', 'An existing restore file changed during publication.');
      }
      const newPath = join(stage, `new-${index}`);
      const action = { target: item.target, prior: undefined as string | undefined, installed: false, staged: await lstat(newPath) };
      actions.push(action);
      if (item.before) {
        const prior = join(stage, `old-${index}`);
        await rename(item.target, prior); action.prior = prior;
      }
      await link(newPath, item.target); // Exclusive publication: never replaces an unexpected leaf.
      action.installed = true;
    }
  } catch (error) {
    for (const action of actions.reverse()) {
      try {
        await unchangedDirectories(dirname(action.target));
        const current = await info(action.target);
        if (action.installed && current) {
          if (!sameBytes(current, action.staged)) throw new RestoreError('changed', 'A restored file was changed by another writer.');
          await unchangedDirectories(dirname(action.target));
          await unlink(action.target);
        }
        if (action.prior) {
          await unchangedDirectories(dirname(action.target));
          await link(action.prior, action.target); // Exclusive rollback preserves foreign writes.
        }
      } catch { keepRecovery = true; }
    }
    for (const path of made.reverse()) {
      try { await unchangedDirectories(path); await rmdir(path); } catch { keepRecovery = true; }
    }
    if (keepRecovery) throw new RestoreError('rollback-incomplete', `Restore failed and concurrent changes prevented full rollback. Recovery files remain in ${stage}.`);
    throw error;
  } finally {
    if (!keepRecovery) await rm(stage, { recursive: true, force: true });
  }
}

/**
 * Restore a named snapshot without remote mutations or a new sign-in. The destination's
 * parent must exist. Stop the local runtime first; overwrite affects only snapshot files.
 * Verification finishes before any destination write. Ordinary publication failures roll
 * back; if another writer prevents rollback, its files and the recovery copies are kept.
 * Filesystems without hard-link support are refused before destination changes.
 */
export async function restoreSnapshot(snapshotId: string, options: RestoreOptions): Promise<RestoreReceipt> {
  if (!ID.test(snapshotId)) throw new RestoreError('invalid-id', 'Choose a snapshot ID from the backup list.');
  const store = resolveBackupStore(options);
  store.requireIdentity();
  const requested = resolve(options.destination);
  if (dirname(requested) === requested) throw new RestoreError('unsafe-path', 'A filesystem root cannot be a restore destination.');
  const destination = join(await realpath(dirname(requested)), basename(requested));
  const scratch = await mkdtemp(join(tmpdir(), 'bellox-download-'));
  try {
    const path = join(scratch, 'snapshot.gz');
    await writeFile(path, '', { flag: 'wx', mode: 0o600 });
    await store.download(snapshotId, path);
    const verified = await verifySnapshot(await readBackupInput(path, ARCHIVE_LIMIT));
    if (verified.manifest.id !== snapshotId) throw new RestoreError('wrong-snapshot', 'The downloaded manifest has a different snapshot ID.');
    await publish(destination, verified.files, options.overwrite === true);
    return { snapshotId, destination, files: verified.files.length };
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
