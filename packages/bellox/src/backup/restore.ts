import type { Stats } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { Gwscli } from '../google/gwscli.js';
import { MANAGED_FOLDER_NAME, MANAGED_FOLDER_QUERY, type SavedFolder } from '../google/managedFolder.js';
import { createWorkspace, FOLDER_MIME_TYPE, quote, type DriveFile } from '../google/workspace.js';
import { verifySnapshot, type SnapshotFile } from './snapshot.js';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ARCHIVE_LIMIT = 96 * 1024 * 1024;
export interface RestoreOptions { gwscli: Gwscli; home: string; destination: string; overwrite?: boolean }
export interface RestoreReceipt { snapshotId: string; destination: string; files: number }
export class RestoreError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'RestoreError'; }
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const sameNode = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;
const sameBytes = (a: Stats, b: Stats) => sameNode(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs;
async function info(path: string): Promise<Stats | undefined> {
  try { return await lstat(path); } catch (error) { if (missing(error)) return undefined; throw error; }
}
function result<T>(value: { ok: true; value: T } | { ok: false; error: { kind: string; message: string } }): T {
  if (!value.ok) throw new RestoreError(value.error.kind, value.error.message);
  return value.value;
}

/** Bounded reads also refuse links and a path replaced between inspection and open. */
async function readSafe(path: string, maximum: number): Promise<Buffer> {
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

async function savedFolder(home: string): Promise<SavedFolder | undefined> {
  for (const path of [resolve(home), join(resolve(home), 'google')]) {
    const current = await info(path);
    if (!current) return undefined;
    if (!current.isDirectory()) throw new RestoreError('unsafe-path', 'The saved Drive folder path contains a link or non-directory.');
  }
  const path = join(resolve(home), 'google', 'drive-folder.json');
  if (!await info(path)) return undefined;
  let value: Partial<SavedFolder>;
  try { value = JSON.parse((await readSafe(path, 16_384)).toString('utf8')) as Partial<SavedFolder>; }
  catch (error) { if (error instanceof SyntaxError) throw new RestoreError('invalid-state', 'Saved Drive folder is not valid JSON.'); throw error; }
  if (!value || typeof value.account !== 'string' || typeof value.id !== 'string' || !value.id || typeof value.name !== 'string') {
    throw new RestoreError('invalid-state', 'Saved Drive folder record is invalid.');
  }
  return value as SavedFolder;
}

type LookupOptions = Pick<RestoreOptions, 'home' | 'gwscli'>;
/** Read-only lookup shared by restore, listing and retention; never creates a folder. */
export async function findBackupFolder(options: LookupOptions): Promise<DriveFile | undefined> {
  const google = createWorkspace(options.gwscli), account = options.gwscli.account?.trim().toLowerCase();
  if (!account) throw new RestoreError('no-account', 'Select the Google account that owns the backup.');
  const matches = (file: DriveFile, mime: string, parent?: string, title?: string) => file.id && !file.trashed && file.mimeType === mime
    && (file.owner === undefined || file.owner.toLowerCase() === account)
    && (parent === undefined || file.parentId === undefined || file.parentId === parent)
    && (title === undefined || file.title === title);
  async function one(query: string, mime: string, parent: string, title: string) {
    const found = result(await google.drive.find(query));
    if (!found.length) return undefined;
    if (found.length !== 1) throw new RestoreError('ambiguous', `Expected exactly one ${title} in the managed Drive folder.`);
    if (!matches(found[0]!, mime, parent, title)) throw new RestoreError('invalid-remote', 'The remote file metadata does not match the requested snapshot location.');
    return found[0]!;
  }
  const saved = await savedFolder(options.home);
  let managed: DriveFile | undefined;
  if (saved?.account.trim().toLowerCase() === account) {
    const current = await google.drive.get(saved.id);
    if (current.ok && matches(current.value, FOLDER_MIME_TYPE)) managed = current.value;
    else if (!current.ok && current.error.kind !== 'not-found') result(current);
    else if (current.ok && current.value.owner && current.value.owner.toLowerCase() !== account) {
      throw new RestoreError('wrong-account', 'The saved Drive folder belongs to another account.');
    }
  }
  managed ??= await one(MANAGED_FOLDER_QUERY, FOLDER_MIME_TYPE, 'root', MANAGED_FOLDER_NAME);
  if (!managed) return undefined;
  return one(`title = 'backups' and parentId = ${quote(managed.id)} and mimeType = ${quote(FOLDER_MIME_TYPE)} and owner = 'me' and trashed = false`, FOLDER_MIME_TYPE, managed.id, 'backups');
}

function snapshotId(file: DriveFile, folderId: string, account: string): string | undefined {
  const id = /^bellox-(.+)\.json\.gz$/.exec(file.title)?.[1];
  return id && ID.test(id) && !file.trashed && file.mimeType === 'application/gzip'
    && (file.parentId === undefined || file.parentId === folderId)
    && (file.owner === undefined || file.owner.toLowerCase() === account) ? id : undefined;
}

/** Names are candidates, not verified archives. Restore checks every byte before use. */
export async function listSnapshots(options: LookupOptions): Promise<{ snapshotId: string; fileId: string }[]> {
  const folder = await findBackupFolder(options);
  if (!folder) return [];
  const found = result(await createWorkspace(options.gwscli).drive.find(`parentId = ${quote(folder.id)} and owner = 'me' and trashed = false`));
  return found.flatMap((file) => {
    const id = snapshotId(file, folder.id, options.gwscli.account!.trim().toLowerCase());
    return id ? [{ snapshotId: id, fileId: file.id }] : [];
  }).sort((a, b) => a.snapshotId.localeCompare(b.snapshotId) || a.fileId.localeCompare(b.fileId));
}

async function findSnapshot(id: string, options: RestoreOptions): Promise<DriveFile> {
  const folder = await findBackupFolder(options);
  if (!folder) throw new RestoreError('not-found', 'The managed backup folder was not found.');
  const found = result(await createWorkspace(options.gwscli).drive.find(`title = ${quote(`bellox-${id}.json.gz`)} and parentId = ${quote(folder.id)} and owner = 'me' and trashed = false`));
  if (found.length !== 1) throw new RestoreError(found.length ? 'ambiguous' : 'not-found', 'Expected exactly one matching snapshot.');
  if (snapshotId(found[0]!, folder.id, options.gwscli.account!.trim().toLowerCase()) !== id) {
    throw new RestoreError('invalid-remote', 'The remote file metadata does not match the requested snapshot location.');
  }
  return found[0]!;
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
 * Restore a named snapshot without Google mutations or a new sign-in. The destination's
 * parent must exist. Stop the local runtime first; overwrite affects only snapshot files.
 * Verification finishes before any destination write. Ordinary publication failures roll
 * back; if another writer prevents rollback, its files and the recovery copies are kept.
 * Filesystems without hard-link support are refused before destination changes.
 */
export async function restoreSnapshot(snapshotId: string, options: RestoreOptions): Promise<RestoreReceipt> {
  if (!ID.test(snapshotId)) throw new RestoreError('invalid-id', 'Choose a snapshot ID from the backup list.');
  if (!options.gwscli.account?.trim()) throw new RestoreError('no-account', 'Select the Google account that owns the backup.');
  const requested = resolve(options.destination);
  if (dirname(requested) === requested) throw new RestoreError('unsafe-path', 'A filesystem root cannot be a restore destination.');
  const destination = join(await realpath(dirname(requested)), basename(requested));
  const remote = await findSnapshot(snapshotId, options);
  const scratch = await mkdtemp(join(tmpdir(), 'bellox-download-'));
  try {
    const path = join(scratch, 'snapshot.gz');
    await writeFile(path, '', { flag: 'wx', mode: 0o600 });
    result(await createWorkspace(options.gwscli).drive.download(remote.id, path));
    const verified = await verifySnapshot(await readSafe(path, ARCHIVE_LIMIT));
    if (verified.manifest.id !== snapshotId) throw new RestoreError('wrong-snapshot', 'The downloaded manifest has a different snapshot ID.');
    await publish(destination, verified.files, options.overwrite === true);
    return { snapshotId, destination, files: verified.files.length };
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
