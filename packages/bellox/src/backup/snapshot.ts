import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readdir } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { MEMORY_FILES, ROLE_FILE, ROLES_FOLDER, isRoleId } from '../memory/roles.js';

const compress = promisify(gzip);
const decompress = promisify(gunzip);
export const SNAPSHOT_LIMIT_BYTES = 64 * 1024 * 1024;
const ENVELOPE_LIMIT_BYTES = 96 * 1024 * 1024;
const MAX_FILES = 10_000;
export const BACKUP_RECORD_PATHS = ['artifacts/artifacts.json', 'google/drive-folder.json'] as const;
const roleFiles = [ROLE_FILE, ...Object.values(MEMORY_FILES).map((name) => `agentcontext/memory/${name}`)];

export interface SnapshotManifest {
  format: 'bellox-backup';
  version: 1;
  id: string;
  createdAt: string;
  machine: string;
  files: { path: string; size: number; sha256: string }[];
}
export interface SnapshotFile { path: string; data: Buffer }
export interface VerifiedSnapshot { manifest: SnapshotManifest; files: SnapshotFile[] }

/** The only state this format can carry. Paths use '/' on every platform. */
export function isBackupPath(path: string): boolean {
  if ((BACKUP_RECORD_PATHS as readonly string[]).includes(path)) return true;
  const [root, role, ...tail] = path.split('/');
  return root === ROLES_FOLDER && role !== undefined && isRoleId(role)
    && !role.endsWith('.') && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(role)
    && roleFiles.includes(tail.join('/'));
}

// Same public token formats refused by the shipped memory reflector. General
// credential assignments also fail closed; the error never includes the value.
const secretPatterns = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/,
  /\bsk-(?:ant-|proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bGOCSPX-[A-Za-z0-9_-]{28}\b/,
  /\bya29\.[0-9A-Za-z_-]{20,}/,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/,
  /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/,
  /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/,
  /\bnpm_[A-Za-z0-9]{36}\b/,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|authorization)["']?\s*[:=]\s*["']?[^\s"',}]+/i,
];

/** Shared with native memory loading: never feed credential-bearing state to a turn. */
export function checkText(data: Buffer): void {
  const text = data.toString('utf8');
  if (!Buffer.from(text).equals(data) || text.includes('\0')) throw new Error('Backup state must be UTF-8 text.');
  if (secretPatterns.some((pattern) => pattern.test(text))) throw new Error('Backup refused: possible secret in selected state.');
}
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
function exactKeys(value: unknown, keys: string[]): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/** Inspect every component below the supplied home, without following links. */
async function inspect(home: string, relative: string) {
  let current = home;
  const parts = relative ? relative.split('/') : [];
  for (let i = -1; i < parts.length; i++) {
    if (i >= 0) current = join(current, parts[i]!);
    let info;
    try { info = await lstat(current); } catch (error) { if (missing(error)) return undefined; throw error; }
    if (info.isSymbolicLink() || (i < parts.length - 1 && !info.isDirectory())) {
      throw new Error('Backup refuses linked or non-directory state paths.');
    }
    if (i === parts.length - 1) return info;
  }
  return undefined;
}

/** Pack durable state without changing any local file. No Drive calls occur here. */
export async function packSnapshot(home: string, options: { now?: Date; machine?: string } = {}): Promise<{ manifest: SnapshotManifest; archive: Buffer }> {
  const root = resolve(home);
  if (!(await inspect(root, ''))?.isDirectory()) throw new Error('Backup home must be an existing directory.');
  const paths: string[] = [...BACKUP_RECORD_PATHS];
  if (await inspect(root, ROLES_FOLDER)) {
    for (const role of await readdir(join(root, ROLES_FOLDER))) {
      if (!isBackupPath(`${ROLES_FOLDER}/${role}/${ROLE_FILE}`)) throw new Error('Backup found an unsupported role path.');
      checkText(Buffer.from(role));
      const base = `${ROLES_FOLDER}/${role}`;
      if (!(await inspect(root, base))?.isDirectory()) throw new Error('Backup role must be a directory.');
      for (const file of roleFiles) {
        if (!(await inspect(root, `${base}/${file}`))?.isFile()) throw new Error('Backup role state is incomplete.');
        paths.push(`${base}/${file}`);
      }
    }
  }
  const files: SnapshotFile[] = [];
  let total = 0;
  for (const path of paths.sort()) {
    const before = await inspect(root, path);
    if (!before) continue;
    if (!before.isFile() || before.nlink !== 1) throw new Error('Backup refuses non-files and hard-linked state.');
    if (before.size > SNAPSHOT_LIMIT_BYTES - total) throw new Error('Backup exceeds its size limit.');
    const handle = await open(join(root, path), 'r');
    try {
      const opened = await handle.stat();
      if (opened.ino !== before.ino || opened.dev !== before.dev || !opened.isFile()) throw new Error('Backup state changed while reading.');
      const data = Buffer.alloc(before.size + 1);
      let read = 0;
      while (read < data.length) {
        const result = await handle.read(data, read, data.length - read, read);
        if (result.bytesRead === 0) break;
        read += result.bytesRead;
      }
      const after = await handle.stat();
      if (read !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('Backup state changed while reading.');
      const content = data.subarray(0, read);
      checkText(content);
      files.push({ path, data: content });
      total += read;
      if (files.length > MAX_FILES) throw new Error('Backup exceeds its file limit.');
    } finally { await handle.close(); }
  }
  const manifest: SnapshotManifest = {
    format: 'bellox-backup', version: 1, id: randomUUID(),
    createdAt: (options.now ?? new Date()).toISOString(), machine: options.machine ?? hostname(),
    files: files.map(({ path, data }) => ({ path, size: data.length, sha256: digest(data) })),
  };
  const archive = await compress(JSON.stringify({ manifest, contents: files.map(({ data }) => data.toString('base64')) }));
  await verifySnapshot(archive);
  return { manifest, archive };
}

/** Validate the whole archive before a restore is allowed to touch its target. */
export async function verifySnapshot(archive: Buffer): Promise<VerifiedSnapshot> {
  if (archive.length > ENVELOPE_LIMIT_BYTES) throw new Error('Snapshot exceeds its size limit.');
  let value;
  try { value = JSON.parse((await decompress(archive, { maxOutputLength: ENVELOPE_LIMIT_BYTES })).toString('utf8')); }
  catch { throw new Error('Snapshot is incomplete or is not a valid archive.'); }
  const manifest = value?.manifest as SnapshotManifest | undefined;
  if (!exactKeys(value, ['manifest', 'contents'])
    || !exactKeys(manifest, ['format', 'version', 'id', 'createdAt', 'machine', 'files'])
    || !manifest || manifest.format !== 'bellox-backup' || manifest.version !== 1
    || typeof manifest.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(manifest.id)
    || typeof manifest.createdAt !== 'string' || !Number.isFinite(Date.parse(manifest.createdAt))
    || new Date(manifest.createdAt).toISOString() !== manifest.createdAt
    || typeof manifest.machine !== 'string' || !manifest.machine || manifest.machine.length > 255
    || !Array.isArray(manifest.files) || manifest.files.length > MAX_FILES
    || !Array.isArray(value.contents) || value.contents.length !== manifest.files.length) throw new Error('Snapshot manifest is invalid or incomplete.');
  checkText(Buffer.from(manifest.machine));
  const seen = new Set<string>();
  const files: SnapshotFile[] = [];
  let total = 0;
  for (const [index, entry] of manifest.files.entries()) {
    if (!exactKeys(entry, ['path', 'size', 'sha256']) || !entry || typeof entry.path !== 'string' || !isBackupPath(entry.path)
      || seen.has(entry.path.toLowerCase()) || !Number.isSafeInteger(entry.size) || entry.size < 0
      || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)
      || typeof value.contents[index] !== 'string') throw new Error('Snapshot file entry is invalid.');
    seen.add(entry.path.toLowerCase());
    checkText(Buffer.from(entry.path));
    total += entry.size;
    if (total > SNAPSHOT_LIMIT_BYTES) throw new Error('Snapshot exceeds its size limit.');
    const data = Buffer.from(value.contents[index], 'base64');
    if (data.toString('base64') !== value.contents[index] || data.length !== entry.size || digest(data) !== entry.sha256) {
      throw new Error('Snapshot file size or hash does not match its manifest.');
    }
    checkText(data);
    files.push({ path: entry.path, data });
  }
  for (const { path } of files) {
    if (path.startsWith(`${ROLES_FOLDER}/`)) {
      const base = path.split('/').slice(0, 2).join('/');
      if (roleFiles.some((file) => !seen.has(`${base}/${file}`.toLowerCase()))) throw new Error('Snapshot role state is incomplete.');
    }
  }
  return { manifest, files };
}
