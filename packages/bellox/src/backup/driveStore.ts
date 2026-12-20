import { lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { PreparedArchive } from './archive.js';
import type { Gwscli } from '../google/gwscli.js';
import { MANAGED_FOLDER_NAME, MANAGED_FOLDER_QUERY, ensureManagedFolder, fileStore, type SavedFolder } from '../google/managedFolder.js';
import { createWorkspace, FOLDER_MIME_TYPE, quote, type DriveFile } from '../google/workspace.js';
import { BackupStoreError, RestoreError, readBackupInput, type BackupStore, type BackupStoreOptions, type OwnedBackup } from './store.js';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MIME = 'application/gzip';
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
async function info(path: string) {
  try { return await lstat(path); } catch (error) { if (missing(error)) return undefined; throw error; }
}
function result<T>(value: { ok: true; value: T } | { ok: false; error: { kind: string; message: string } }): T {
  if (!value.ok) throw new RestoreError(value.error.kind, value.error.message);
  return value.value;
}
function uploaded<T>(value: { ok: true; value: T } | { ok: false; error: { kind: string; message?: string } }): T {
  if (!value.ok) throw new BackupStoreError(value.error.kind, `Google backup operation failed (${value.error.kind}): ${(value.error.message ?? 'No details returned.').slice(0, 500)}`);
  return value.value;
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
  try { value = JSON.parse((await readBackupInput(path, 16_384)).toString('utf8')) as Partial<SavedFolder>; }
  catch (error) { if (error instanceof SyntaxError) throw new RestoreError('invalid-state', 'Saved Drive folder is not valid JSON.'); throw error; }
  if (!value || typeof value.account !== 'string' || typeof value.id !== 'string' || !value.id || typeof value.name !== 'string') {
    throw new RestoreError('invalid-state', 'Saved Drive folder record is invalid.');
  }
  return value as SavedFolder;
}

interface LookupOptions { home: string; gwscli: Gwscli }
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
async function listDriveSnapshots(options: LookupOptions): Promise<{ snapshotId: string; fileId: string }[]> {
  const folder = await findBackupFolder(options);
  if (!folder) return [];
  const found = result(await createWorkspace(options.gwscli).drive.find(`parentId = ${quote(folder.id)} and owner = 'me' and trashed = false`));
  return found.flatMap((file) => {
    const id = snapshotId(file, folder.id, options.gwscli.account!.trim().toLowerCase());
    return id ? [{ snapshotId: id, fileId: file.id }] : [];
  }).sort((a, b) => a.snapshotId.localeCompare(b.snapshotId) || a.fileId.localeCompare(b.fileId));
}

async function findSnapshot(id: string, options: LookupOptions): Promise<DriveFile> {
  const folder = await findBackupFolder(options);
  if (!folder) throw new RestoreError('not-found', 'The managed backup folder was not found.');
  const found = result(await createWorkspace(options.gwscli).drive.find(`title = ${quote(`bellox-${id}.json.gz`)} and parentId = ${quote(folder.id)} and owner = 'me' and trashed = false`));
  if (found.length !== 1) throw new RestoreError(found.length ? 'ambiguous' : 'not-found', 'Expected exactly one matching snapshot.');
  if (snapshotId(found[0]!, folder.id, options.gwscli.account!.trim().toLowerCase()) !== id) {
    throw new RestoreError('invalid-remote', 'The remote file metadata does not match the requested snapshot location.');
  }
  return found[0]!;
}

/** Preserve Drive's remote behavior behind the backup store boundary. */
export function createDriveBackupStore(options: LookupOptions): BackupStore {
  const home = resolve(options.home), google = createWorkspace(options.gwscli);
  const account = () => options.gwscli.account?.trim().toLowerCase() ?? '';
  function matches(file: DriveFile, parentId: string, title: string, mimeType: string) {
    return file.id && file.title === title && file.mimeType === mimeType && !file.trashed
      && (file.parentId === undefined || file.parentId === parentId)
      && (file.owner === undefined || file.owner.toLowerCase() === account());
  }
  async function childFolder(title: string, parentId: string) {
    const query = `title = ${quote(title)} and parentId = ${quote(parentId)} and mimeType = ${quote(FOLDER_MIME_TYPE)} and owner = 'me' and trashed = false`;
    const found = uploaded(await google.drive.find(query));
    if (found.length > 1) throw new BackupStoreError('duplicate-folders', 'More than one matching folder exists inside the managed BellOx folder.');
    const file = found[0] ?? uploaded(await google.drive.createFolder(title, parentId));
    if (!matches(file, parentId, title, FOLDER_MIME_TYPE)) throw new BackupStoreError('invalid-remote', 'Google returned an unexpected backup folder.');
    return file.id;
  }
  async function uploadFolder(work?: Omit<PreparedArchive, 'bytes'>) {
    const managed = uploaded(await ensureManagedFolder(options.gwscli, fileStore(join(home, 'google', 'drive-folder.json'))));
    const area = await childFolder(work ? 'archive' : 'backups', managed.folder.id);
    return work?.project ? childFolder(work.project, area) : area;
  }
  async function upload(snapshotId: string, bytes: Buffer, temporary: string, work?: Omit<PreparedArchive, 'bytes'>) {
    const folderId = await uploadFolder(work), title = work?.title ?? `bellox-${snapshotId}.json.gz`, mimeType = work?.mimeType ?? MIME;
    const found = uploaded(await google.drive.find(`title = ${quote(title)} and parentId = ${quote(folderId)} and owner = 'me' and trashed = false`));
    if (found.length > 1) throw new BackupStoreError('duplicate-snapshots', 'More than one remote file matches this snapshot.');
    try {
      let file = found[0];
      const owned = !file;
      if (file) {
        if (!matches(file, folderId, title, mimeType)) throw new BackupStoreError('invalid-remote', 'Remote snapshot metadata does not match.');
        await writeFile(temporary, '', { flag: 'wx', mode: 0o600 });
        uploaded(await google.drive.download(file.id, temporary));
        if (!(await readBackupInput(temporary, 128 * 1024 * 1024)).equals(bytes)) throw new BackupStoreError('invalid-remote', 'Remote snapshot bytes do not match the queued snapshot.');
      } else {
        await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
        file = uploaded(await google.drive.upload(temporary, { title, parentId: folderId, contentMimeType: mimeType }));
        if (!matches(file, folderId, title, mimeType)) throw new BackupStoreError('invalid-remote', 'Uploaded snapshot metadata does not match.');
      }
      return { fileId: file.id, folderId, owned };
    } finally { await rm(temporary, { force: true }).catch(() => {}); }
  }
  async function retention() {
    const folder = await findBackupFolder(options);
    if (!folder) return undefined;
    async function current(receipt: OwnedBackup): Promise<'live' | 'removed' | undefined> {
      if (!receipt.owned || receipt.folderId !== folder!.id) return undefined;
      const found = await google.drive.get(receipt.fileId);
      if (!found.ok && found.error.kind === 'not-found') return undefined;
      const file = uploaded(found);
      // Deletion needs complete metadata; a matching name alone never grants ownership.
      if (file.id !== receipt.fileId || file.title !== `bellox-${receipt.snapshotId}.json.gz` || file.mimeType !== MIME
        || file.parentId !== receipt.folderId || file.owner?.toLowerCase() !== account()) return undefined;
      return file.trashed ? 'removed' : 'live';
    }
    return { current, async remove(receipt: OwnedBackup) {
      const state = await current(receipt);
      if (!state) return false;
      if (state === 'live') uploaded(await google.drive.trash(receipt.fileId));
      return true;
    } };
  }
  return {
    kind: 'drive', get identity() { return account(); },
    requireIdentity() {
      if (!account()) throw new BackupStoreError('no-account', 'Select the Google account that owns the backup.');
    },
    async prepare() {
      const directory = join(home, 'google');
      try { await mkdir(directory, { mode: 0o700 }); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      if (!(await lstat(directory)).isDirectory()) throw new BackupStoreError('unsafe-path', 'Backup state folders must be real directories.');
      try {
        const stat = await lstat(join(directory, 'drive-folder.json'));
        if (!stat.isFile() || stat.nlink !== 1) throw new BackupStoreError('unsafe-path', 'The saved Drive folder must be a regular, unlinked file.');
      } catch (error) { if (!missing(error)) throw error; }
    },
    upload, retention,
    list: () => listDriveSnapshots(options),
    async download(snapshotId, destination) {
      const remote = await findSnapshot(snapshotId, options);
      result(await google.drive.download(remote.id, destination));
    },
  };
}

export function resolveBackupStore(options: BackupStoreOptions): BackupStore {
  if (options.store && options.gwscli) throw new BackupStoreError('invalid-store', 'Choose one backup store.');
  if (options.store) return options.store;
  if (!options.gwscli) throw new BackupStoreError('no-account', 'Select a backup store before backing up.');
  return createDriveBackupStore({ home: options.home, gwscli: options.gwscli });
}
