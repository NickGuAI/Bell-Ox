/**
 * The one BellOx folder in the user's Google Drive: a folder named "BellOx"
 * at the top of My Drive, owned by the selected account. The user does not
 * choose it. Its ID and account are kept in BellOx's local config, so later
 * runs reuse it by ID even after the user renames or moves it.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fail, type GoogleFailure, type Gwscli } from './gwscli.js';
import { createWorkspace, FOLDER_MIME_TYPE, quote, type DriveFile } from './workspace.js';

export const MANAGED_FOLDER_NAME = 'BellOx';

/** The link to a Drive folder, as `bellox drive show` prints it. */
export function folderLink(id: string): string {
  return `https://drive.google.com/drive/folders/${id}`;
}

/** What BellOx keeps about the folder in its local config. */
export interface SavedFolder {
  account: string;
  id: string;
  name: string;
}

export interface FolderStore {
  read(): Promise<SavedFolder | undefined>;
  write(folder: SavedFolder): Promise<void>;
}

export interface EnsuredFolder {
  folder: SavedFolder & { viewUrl?: string };
  created: boolean;
  /** The saved folder this one replaces, when that folder was deleted, trashed or is no longer a folder. */
  replaced?: string;
}

export interface DuplicateFolders {
  ok: false;
  error: { kind: 'duplicate-folders'; message: string; hint: string };
  matches: DriveFile[];
}

export type FolderResult = { ok: true; value: EnsuredFolder } | GoogleFailure | DuplicateFolders;

/** A folder named BellOx, directly in My Drive, owned by the signed-in account. */
export const MANAGED_FOLDER_QUERY = [
  `title = ${quote(MANAGED_FOLDER_NAME)}`,
  `mimeType = ${quote(FOLDER_MIME_TYPE)}`,
  "parentId = 'root'",
  "owner = 'me'",
  'trashed = false',
].join(' and ');

const isFolder = (file: DriveFile) => file.mimeType === FOLDER_MIME_TYPE && !file.trashed;

/** Finds or creates the BellOx folder and saves it. Running it again changes nothing. */
export async function ensureManagedFolder(gwscli: Gwscli, store: FolderStore): Promise<FolderResult> {
  const account = gwscli.account;
  if (!account) return fail('no-account', 'No Google account is selected for BellOx, so nothing was run.');
  const google = createWorkspace(gwscli);
  let saved: SavedFolder | undefined;
  try {
    saved = await store.read();
  } catch (error) {
    return fail('failed', `BellOx could not read its saved Drive folder: ${(error as Error).message}`);
  }

  let replaced: string | undefined;
  if (saved && saved.account.toLowerCase() === account.toLowerCase()) {
    const current = await google.drive.get(saved.id);
    if (current.ok && isFolder(current.value)) {
      return { ok: true, value: { folder: { ...saved, viewUrl: current.value.viewUrl }, created: false } };
    }
    // Keep the saved folder on any error but "not found": access or sign-in may come back.
    if (!current.ok && current.error.kind !== 'not-found') return current;
    replaced = saved.id;
  }

  const found = await google.drive.find(MANAGED_FOLDER_QUERY);
  if (!found.ok) return found;
  if (found.value.length > 1) {
    return {
      ok: false,
      error: {
        kind: 'duplicate-folders',
        message: `There are ${found.value.length} folders named ${MANAGED_FOLDER_NAME} at the top of your My Drive (${found.value.map((file) => file.id).join(', ')}). BellOx uses exactly one and will not pick one for you.`,
        hint: 'Rename, move or delete all but one of them, then try again.',
      },
      matches: found.value,
    };
  }
  let folder = found.value[0];
  const created = !folder;
  if (!folder) {
    const made = await google.drive.createFolder(MANAGED_FOLDER_NAME, 'root');
    if (!made.ok) return made;
    folder = made.value;
  }
  const record: SavedFolder = { account, id: folder.id, name: folder.title || MANAGED_FOLDER_NAME };
  try {
    await store.write(record);
  } catch (error) {
    return fail('failed', `BellOx found the Drive folder ${folder.id} but could not save it: ${(error as Error).message}`);
  }
  return { ok: true, value: { folder: { ...record, viewUrl: folder.viewUrl }, created, ...(replaced ? { replaced } : {}) } };
}

/** Keeps the saved folder in a small JSON file, readable only by its owner. */
export function fileStore(path: string): FolderStore {
  return {
    async read() {
      let text: string;
      try {
        text = await readFile(path, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
      const value = JSON.parse(text) as Partial<SavedFolder>;
      if (typeof value.account !== 'string' || typeof value.id !== 'string' || typeof value.name !== 'string') {
        throw new Error(`${path} does not hold an account, id and name.`);
      }
      return { account: value.account, id: value.id, name: value.name };
    },
    async write(folder) {
      await mkdir(dirname(path), { recursive: true });
      const temporary = `${path}.${process.pid}.tmp`;
      await writeFile(temporary, `${JSON.stringify(folder, null, 2)}\n`, { mode: 0o600 });
      await rename(temporary, path);
    },
  };
}

/**
 * The record of this BellOx home's Google selection: the account and the
 * managed folder, in google/drive-folder.json. `bellox drive ensure` writes it
 * through ensureManagedFolder; commands read it with readGoogleSelection
 * instead of opening the file.
 */
export function managedFolderStore(home: string): FolderStore {
  return fileStore(join(home, 'google', 'drive-folder.json'));
}

/** The Google account and BellOx folder selected for a BellOx home. */
export interface GoogleSelection {
  /** The account BellOx uses. Pass it to createGwscli, which checks that gwscli is signed in as it. */
  account: string;
  /** The managed BellOx folder, as last saved. */
  folder: { id: string; name: string };
  /** The record itself, for ensureManagedFolder, which re-checks the folder in Drive and saves any replacement. */
  store: FolderStore;
}

export type GoogleSelectionResult =
  | { ok: true; value: GoogleSelection }
  | { ok: false; error: { kind: 'not-set-up' | 'failed'; message: string; hint: string } };

/**
 * Reads the Google selection of a BellOx home without contacting Google: the
 * account and the managed folder that `bellox drive ensure --account EMAIL`
 * saved. `not-set-up` until that has succeeded once; `failed` when the record
 * is damaged (it is reported, never replaced).
 */
export async function readGoogleSelection(home: string): Promise<GoogleSelectionResult> {
  const store = managedFolderStore(home);
  let saved: SavedFolder | undefined;
  try {
    saved = await store.read();
  } catch (error) {
    return {
      ok: false,
      error: {
        kind: 'failed',
        message: `BellOx could not read its Google selection: ${(error as Error).message}`,
        hint: `Fix or delete ${join(home, 'google', 'drive-folder.json')}, then run: bellox drive ensure --account EMAIL`,
      },
    };
  }
  if (!saved) {
    return {
      ok: false,
      error: {
        kind: 'not-set-up',
        message: 'No Google account and BellOx folder are selected for BellOx yet.',
        hint: 'Run bellox setup google-workspace, then: bellox drive ensure --account EMAIL',
      },
    };
  }
  return { ok: true, value: { account: saved.account, folder: { id: saved.id, name: saved.name }, store } };
}
