import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, unlink, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Gwscli } from '../google/gwscli.js';
import { ensureManagedFolder, type FolderStore, type GoogleSelection } from '../google/managedFolder.js';
import { createWorkspace, FOLDER_MIME_TYPE, quote } from '../google/workspace.js';

const SHEET_TYPE = 'application/vnd.google-apps.spreadsheet';
const HEADER = '__bellox_credentials_v1__';
const MESSAGES = {
  'invalid-name': 'Use a credential name of 1–128 letters, numbers, dots, underscores or hyphens, starting with a letter.',
  'invalid-value': 'A credential must be nonempty UTF-8 text, at most 8192 bytes, without a NUL character.',
  'invalid-env': 'Use distinct environment variable names and existing credential names.',
  'google-failed': 'The credential Sheet could not be accessed. Check the selected Google account and gwscli sign-in.',
  'not-private': 'The BellOx folder and credential Sheet must be owned by this account and shared with nobody else.',
  'duplicate-sheet': 'More than one credentials Sheet exists in the BellOx folder. Keep exactly one before retrying.',
  'invalid-store': 'The credential Sheet has an unsupported or damaged format. Restore the original Sheet.',
  'missing-key': 'The local credential key is missing. Restore credentials.key from this machine; no replacement key was created.',
  'invalid-key': 'The local credential key is invalid or has unsafe file permissions. Restore the original private credentials.key.',
  'decrypt-failed': 'The credential key does not match or the encrypted Sheet is damaged. Restore the original key and Sheet.',
  'key-io': 'The local credential key could not be read or saved.',
  'busy': 'Another credential operation is running, or credentials.key.lock remains after an interrupted operation.',
  'exists': 'That credential name already exists. Remove it before adding a replacement.',
  'not-found': 'The credential name was not found.',
  'failed': 'The credential operation failed.',
} as const;

export class CredentialError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) { super(MESSAGES[code]); }
}

export function validateCredentialName(name: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(name)) throw new CredentialError('invalid-name');
}

function result<T>(value: { ok: true; value: T } | { ok: false }): T {
  if (!value.ok) throw new CredentialError('google-failed');
  return value.value;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CredentialError('invalid-store');
  return value as Record<string, unknown>;
}

async function localKey(path: string, mayCreate: boolean): Promise<Buffer> {
  try {
    let info;
    try { info = await lstat(path); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (!mayCreate) throw new CredentialError('missing-key');
      const key = randomBytes(32);
      const file = await open(path, 'wx', 0o600);
      try { await file.writeFile(key); await file.sync(); } finally { await file.close(); key.fill(0); }
      info = await lstat(path);
    }
    if (!info.isFile() || info.isSymbolicLink() || (process.platform !== 'win32' &&
      ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))) throw new CredentialError('invalid-key');
    const file = await open(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW));
    try {
      const key = await file.readFile();
      if (key.length !== 32) { key.fill(0); throw new CredentialError('invalid-key'); }
      return key;
    } finally { await file.close(); }
  } catch (error) { throw error instanceof CredentialError ? error : new CredentialError('key-io'); }
}

function seal(value: string, key: Buffer, context: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return ['v1', nonce.toString('base64'), cipher.getAuthTag().toString('base64'), encrypted.toString('base64')].join(':');
}

function unseal(value: string, key: Buffer, context: string): string {
  try {
    const fields = value.split(':');
    if (fields.length !== 4 || fields[0] !== 'v1') throw new Error();
    const [nonce, tag, encrypted] = fields.slice(1).map((part) => {
      const decoded = Buffer.from(part, 'base64');
      if (decoded.toString('base64') !== part) throw new Error();
      return decoded;
    });
    if (!nonce || !tag || !encrypted || nonce.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch { throw new CredentialError('decrypt-failed'); }
}

export interface CredentialStoreOptions {
  gwscli: Gwscli;
  folderStore: FolderStore;
  keyPath: string;
  /** The CLI's shared selection; never discover or replace this folder. */
  selectedFolder?: GoogleSelection['folder'];
  /** Integration reads must never discover/create a folder, Sheet or key. */
  readOnly?: boolean;
}

async function releaseLock(lock: FileHandle, path: string, alreadyFailed: boolean) {
  try { await lock.close(); await unlink(path); }
  catch { if (!alreadyFailed) throw new CredentialError('key-io'); }
}

/** Only withValues exposes decrypted values to callers; this is not an OS security boundary. */
export function createCredentialStore({ gwscli, folderStore, keyPath, selectedFolder, readOnly = false }: CredentialStoreOptions) {
  const google = createWorkspace(gwscli);
  const account = gwscli.account?.toLowerCase();

  async function privateFile(id: string) {
    // Verified against gwscli 1.0.24: all permissions, including inherited grants.
    const data = object(result(await gwscli.call('drive', 'get_file_permissions', { fileId: id })));
    const permissions = data.permissions;
    if (!Array.isArray(permissions) || permissions.length !== 1) throw new CredentialError('not-private');
    const permission = object(permissions[0]);
    if (permission.type !== 'user' || permission.role !== 'owner' ||
      typeof permission.emailAddress !== 'string' || permission.emailAddress.toLowerCase() !== account) {
      throw new CredentialError('not-private');
    }
  }

  async function operation<T>(use: (sheet: string, rows: [string, string][], key: Buffer) => Promise<T>): Promise<T> {
    let lock;
    let key: Buffer | undefined;
    let failed = false;
    try {
      if (!account) throw new CredentialError('google-failed');
      if (readOnly && !selectedFolder) throw new CredentialError('google-failed');
      await mkdir(dirname(keyPath), { recursive: true, mode: 0o700 });
      const parent = await lstat(dirname(keyPath));
      if (!parent.isDirectory() || parent.isSymbolicLink() ||
        (process.platform !== 'win32' && (parent.mode & 0o022) !== 0)) throw new CredentialError('invalid-key');
      try { lock = await open(`${keyPath}.lock`, 'wx', 0o600); }
      catch (error) { throw new CredentialError((error as NodeJS.ErrnoException).code === 'EEXIST' ? 'busy' : 'key-io'); }
      const folder = selectedFolder ?? result(await ensureManagedFolder(gwscli, folderStore)).folder;
      if (selectedFolder) {
        const current = result(await google.drive.get(folder.id));
        if (current.mimeType !== FOLDER_MIME_TYPE || current.trashed) throw new CredentialError('google-failed');
      }
      await privateFile(folder.id);
      const files = result(await google.drive.find(`parentId = ${quote(folder.id)} and title = 'credentials' and mimeType = ${quote(SHEET_TYPE)} and trashed = false`));
      if (files.length > 1) throw new CredentialError('duplicate-sheet');
      if (readOnly && files.length === 0) throw new CredentialError('not-found');
      key = await localKey(keyPath, !readOnly && files.length === 0);
      let id = files[0]?.id;
      if (!id) {
        const file = object(result(await gwscli.call('drive', 'create_file', {
          title: 'credentials', parentId: folder.id, contentMimeType: SHEET_TYPE,
        })));
        if (typeof file.id !== 'string' || !file.id || file.mimeType !== SHEET_TYPE) throw new CredentialError('invalid-store');
        id = file.id;
        await privateFile(id);
        result(await google.sheets.write(id, 'A1:B1', [[HEADER, seal(HEADER, key, context(id, HEADER))]]));
      } else await privateFile(id);
      const raw = result(await google.sheets.read(id, 'A:B')).values;
      if (raw.length === 0 || raw.length > 1001) throw new CredentialError('invalid-store');
      const rows: [string, string][] = [];
      const names = new Set<string>();
      for (const row of raw) {
        if (row.length === 0 || row.every((cell) => cell === '')) { rows.push(['', '']); continue; }
        if (row.length !== 2 || row.some((cell) => typeof cell !== 'string') || names.has(row[0] as string)) throw new CredentialError('invalid-store');
        const [name, encrypted] = row as [string, string];
        if (rows.length === 0 ? name !== HEADER : !/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(name)) throw new CredentialError('invalid-store');
        names.add(name);
        const value = unseal(encrypted, key, context(id, name));
        if (name === HEADER && value !== HEADER) throw new CredentialError('invalid-store');
        rows.push([name, encrypted]);
      }
      if (rows[0]?.[0] !== HEADER) throw new CredentialError('invalid-store');
      return await use(id, rows, key);
    } catch (error) { failed = true; throw error instanceof CredentialError ? error : new CredentialError('failed'); }
    finally {
      key?.fill(0);
      if (lock) await releaseLock(lock, `${keyPath}.lock`, failed);
    }
  }

  function context(id: string, name: string) { return JSON.stringify(['bellox-credentials-v1', account, id, name]); }

  return {
    async add(name: string, value: string): Promise<void> {
      if (readOnly) throw new CredentialError('failed');
      validateCredentialName(name);
      if (!value || value.includes('\0') || Buffer.byteLength(value) > 8192) throw new CredentialError('invalid-value');
      await operation(async (id, rows, key) => {
        if (rows.some((row) => row[0] === name)) throw new CredentialError('exists');
        let index = rows.findIndex((row) => row[0] === '');
        if (index === -1) index = rows.length;
        if (index > 1000) throw new CredentialError('invalid-store');
        result(await google.sheets.write(id, `A${index + 1}:B${index + 1}`, [[name, seal(value, key, context(id, name))]]));
      });
    },
    async remove(name: string): Promise<void> {
      if (readOnly) throw new CredentialError('failed');
      validateCredentialName(name);
      await operation(async (id, rows) => {
        const index = rows.findIndex((row) => row[0] === name);
        if (index < 0) throw new CredentialError('not-found');
        result(await google.sheets.write(id, `A${index + 1}:B${index + 1}`, [['', '']]));
      });
    },
    async list(): Promise<string[]> {
      return operation(async (_id, rows) => rows.slice(1).map((row) => row[0]).filter(Boolean).sort());
    },
    async withValues<T>(mappings: ReadonlyMap<string, string>, use: (env: Record<string, string>) => Promise<T>): Promise<T> {
      if (mappings.size === 0) throw new CredentialError('invalid-env');
      const variables = new Set<string>();
      for (const [variable, name] of mappings) {
        const normalized = process.platform === 'win32' ? variable.toUpperCase() : variable;
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable) || variables.has(normalized)) throw new CredentialError('invalid-env');
        variables.add(normalized);
        validateCredentialName(name);
      }
      return operation(async (id, rows, key) => {
        const env = Object.create(null) as Record<string, string>;
        try {
          for (const [variable, name] of mappings) {
            const row = rows.find((row) => row[0] === name);
            if (!row) throw new CredentialError('not-found');
            env[variable] = unseal(row[1], key, context(id, name));
          }
          return await use(env);
        } finally { for (const variable of Object.keys(env)) delete env[variable]; }
      });
    },
  };
}
