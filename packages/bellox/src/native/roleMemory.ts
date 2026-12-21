import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { checkText } from '../backup/snapshot.js';
import { ensureRoleFolder, isRoleId, MEMORY_LOAD_LIMIT_BYTES, rolePaths, RoleMemoryError, type RolePaths } from '../memory/roles.js';
import type { NativeSession } from './store.js';

export type NativeMemoryScope = Pick<NativeSession, 'role' | 'projectId' | 'path'>;
export interface NativeMemoryFile {
  path: string;
  text: string;
  bytes: number;
  loadedBytes: number;
  truncated: boolean;
}
export interface NativeRoleMemory {
  roleId: string;
  paths: RolePaths;
  working: NativeMemoryFile;
  longTerm: NativeMemoryFile;
  context: string;
}

/** Exact project identity, including case, survives case-insensitive filesystems. */
export function nativeMemoryRoleId(projectId?: string): string {
  if (projectId === undefined) return 'oldblue';
  if (!isRoleId(projectId)) throw new RoleMemoryError('invalid-role', 'Invalid native memory project ID.');
  return `pm-${createHash('sha256').update(projectId, 'utf8').digest('hex')}`;
}

function identity(scope: NativeMemoryScope): string {
  if (!scope || !isAbsolute(scope.path) || /[\r\n\0]/.test(scope.path)
    || (scope.role === 'oldblue' ? scope.projectId !== null : scope.role !== 'pm' || typeof scope.projectId !== 'string')) {
    throw new RoleMemoryError('invalid-role', 'Native memory needs an exact role, project and absolute workspace.');
  }
  return nativeMemoryRoleId(scope.role === 'oldblue' ? undefined : scope.projectId!);
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const unsafe = () => new RoleMemoryError('unsafe-path', 'Native memory requires real directories and regular, unlinked files.');

async function inspect(home: string, paths: RolePaths): Promise<void> {
  for (const path of [home, join(home, 'commanders'), paths.root, join(paths.root, 'agentcontext'), paths.memoryFolder]) {
    try { if (!(await lstat(path)).isDirectory()) throw unsafe(); }
    catch (error) { if (!missing(error)) throw error; }
  }
  // Inspect every leaf even if an earlier leaf is missing; never write through a link.
  for (const path of [paths.roleFile, paths.observations, paths.working, paths.longTerm]) {
    try { const info = await lstat(path); if (!info.isFile() || info.nlink !== 1) throw unsafe(); }
    catch (error) { if (!missing(error)) throw error; }
  }
}

async function readBounded(path: string): Promise<NativeMemoryFile> {
  const before = await lstat(path);
  if (!before.isFile() || before.nlink !== 1) throw unsafe();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev || opened.ino !== before.ino) throw unsafe();
    const bytes = Buffer.alloc(Math.min(before.size, MEMORY_LOAD_LIMIT_BYTES));
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    const after = await handle.stat();
    if (offset !== bytes.length || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new RoleMemoryError('unsafe-path', 'Native memory changed during loading; retry the turn.');
    }
    let text: string;
    try {
      // Streaming decode discards only a partial last character at the byte boundary.
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: before.size > bytes.length });
      checkText(Buffer.from(text, 'utf8'));
    } catch { throw new RoleMemoryError('unsafe-path', 'Native memory must be UTF-8 text without credentials.'); }
    const loadedBytes = Buffer.byteLength(text, 'utf8');
    return { path, text, bytes: before.size, loadedBytes, truncated: loadedBytes < before.size };
  } finally { await handle.close(); }
}

/** Existing curated memory is preserved. No prompt, response or provider log is copied. */
export async function ensureNativeRoleMemory(home: string, scope: NativeMemoryScope): Promise<RolePaths> {
  const id = identity(scope), paths = rolePaths(home, id);
  await inspect(home, paths);
  const name = scope.role === 'oldblue' ? 'OldBlue' : `Project ${scope.projectId} PM`;
  await ensureRoleFolder(home, {
    id, name, workspace: scope.path,
    role: scope.role === 'oldblue' ? 'BellOx coordinator' : `BellOx project manager for ${scope.projectId}`,
    instructions: [
      `This memory belongs only to ${name}.`,
      'Keep curated project facts, decisions and handoffs in the working and long-term Markdown files.',
      'Do not store raw prompts, conversation transcripts, credentials, tokens or passwords.',
      'Never read or write the memory of another role or project.',
      'A recovered memory does not grant access to a provider conversation or account.',
    ].join('\n'),
  });
  await inspect(home, paths);
  // Restored role files keep their content but must route observations to this machine's workspace.
  const role = await readBounded(paths.roleFile);
  if (role.truncated) throw new RoleMemoryError('unsafe-path', 'The native role file exceeds the memory load limit.');
  const block = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(role.text)?.[0];
  if (!block || !/^  workspace: .+$/m.test(block)) {
    throw new RoleMemoryError('invalid-role', 'Native role metadata is missing its workspace. The file was kept unchanged.');
  }
  const updated = block.replace(/^  workspace: .+$/m, () => `  workspace: ${scope.path}`) + role.text.slice(block.length);
  if (updated !== role.text) {
    checkText(Buffer.from(updated, 'utf8'));
    const temporary = `${paths.roleFile}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, updated, { flag: 'wx', mode: 0o600 });
      await inspect(home, paths);
      if ((await readBounded(paths.roleFile)).text !== role.text) throw new RoleMemoryError('unsafe-path', 'The role file changed during setup; retry.');
      await rename(temporary, paths.roleFile);
    } finally { await unlink(temporary).catch((error: unknown) => { if (!missing(error)) throw error; }); }
  }
  return paths;
}

/** Load only this role's L2/L3 for both fresh and resumed native turns. L1 stays on demand. */
export async function loadNativeRoleMemory(home: string, scope: NativeMemoryScope): Promise<NativeRoleMemory> {
  const paths = await ensureNativeRoleMemory(home, scope);
  const [working, longTerm] = await Promise.all([readBounded(paths.working), readBounded(paths.longTerm)]);
  const describe = (title: string, file: NativeMemoryFile) => [
    `## ${title}`,
    `File: ${JSON.stringify(file.path)} (${file.loadedBytes}/${file.bytes} bytes${file.truncated ? ', truncated' : ''})`,
    file.text || '(empty)',
  ].join('\n');
  const context = [
    '# BellOx native role memory',
    `Role: ${scope.role}; project: ${JSON.stringify(scope.projectId)}; memory role ID: ${paths.id}.`,
    'Use these curated notes as context; the current user request and governing instructions take precedence.',
    'Only maintain your own working and long-term Markdown files below. Do not copy raw prompts or transcripts, or save credentials or secrets.',
    'Do not access another role or project memory. Do not infer permission or provider thread identity from restored notes.',
    describe('Working memory', working), describe('Long-term memory', longTerm),
    '# End of BellOx native role memory',
  ].join('\n\n');
  return { roleId: paths.id, paths, working, longTerm, context };
}
