/**
 * A BellOx role's memory folder: OldBlue's, or the manager of one Project.
 *
 * The folder has the shape that HappyHerd's memory observer, memory reflector
 * and session loader already read, so none of them changes:
 *
 *   <home>/commanders/<role-id>/COMMANDER.md                 role file
 *   <home>/commanders/<role-id>/agentcontext/memory/0-observations.jsonl   L1
 *                                                   1-working-memory.md     L2
 *                                                   2-long-term-memory.md   L3
 *
 * The role file is a short file BellOx writes: the block the loader reads
 * (name, workspace folder, role) and the role's duties. It is not a persona;
 * the role's ID is its folder name. The folder and file names are kept from
 * HappyHerd so that the scripts and the loader run unchanged. See
 * docs/MEMORY.md.
 */
import { lstat, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export const OLDBLUE_ROLE_ID = 'oldblue';
export const ROLES_FOLDER = 'commanders';
export const ROLE_FILE = 'COMMANDER.md';
export const MEMORY_FILES = {
  observations: '0-observations.jsonl',
  working: '1-working-memory.md',
  longTerm: '2-long-term-memory.md',
} as const;
/** The session loader includes at most this many bytes of each of L2 and L3. */
export const MEMORY_LOAD_LIMIT_BYTES = 64 * 1024;

/** The roster ID rule of the memory reflector: one safe path segment. */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_ID_LENGTH = 128;

export type RoleMemoryErrorCode = 'invalid-role' | 'not-found' | 'unsafe-path';

/** A problem with a role folder, with a message to show as is. */
export class RoleMemoryError extends Error {
  readonly code: RoleMemoryErrorCode;

  constructor(code: RoleMemoryErrorCode, message: string) {
    super(message);
    this.name = 'RoleMemoryError';
    this.code = code;
  }
}

export interface RoleSpec {
  /** `oldblue`, or the Project ID of a project manager. */
  id: string;
  /** Shown in the session's context and in `bellox memory list`. */
  name: string;
  /** Absolute folder whose sessions belong to this role. */
  workspace: string;
  /** One line: what the role is. */
  role: string;
  /** The role's instructions, written below the block. */
  instructions?: string;
}

export interface RolePaths {
  id: string;
  root: string;
  roleFile: string;
  memoryFolder: string;
  observations: string;
  working: string;
  longTerm: string;
}

export function isRoleId(value: string): boolean {
  return value.length <= MAX_ID_LENGTH && SAFE_ID.test(value);
}

export function rolePaths(home: string, id: string): RolePaths {
  if (!isRoleId(id)) {
    throw new RoleMemoryError('invalid-role', `"${id}" is not a role ID: use oldblue or a Project ID (letters, digits, dot, dash, underscore).`);
  }
  const root = join(home, ROLES_FOLDER, id);
  const memoryFolder = join(root, 'agentcontext', 'memory');
  return {
    id,
    root,
    roleFile: join(root, ROLE_FILE),
    memoryFolder,
    observations: join(memoryFolder, MEMORY_FILES.observations),
    working: join(memoryFolder, MEMORY_FILES.working),
    longTerm: join(memoryFolder, MEMORY_FILES.longTerm),
  };
}

function oneLine(field: string, value: string): string {
  if (!value.trim() || /[\r\n]/.test(value)) {
    throw new RoleMemoryError('invalid-role', `The role's ${field} must be one non-empty line.`);
  }
  return value.trim();
}

/** The role file: the block the session loader reads, then the instructions. */
export function renderRoleFile(spec: RoleSpec): string {
  rolePaths('', spec.id);
  if (!isAbsolute(spec.workspace)) {
    throw new RoleMemoryError('invalid-role', `The role's workspace must be an absolute folder, not "${spec.workspace}".`);
  }
  const name = oneLine('name', spec.name);
  const lines = [
    '---',
    'identity_and_scope:',
    `  name: ${name}`,
    `  workspace: ${oneLine('workspace', spec.workspace)}`,
    `  role: ${oneLine('role', spec.role)}`,
    '---',
    `# ${name}`,
    '',
  ];
  const instructions = spec.instructions?.trim();
  return `${lines.join('\n')}${instructions ? `\n${instructions}\n` : ''}`;
}

async function refuseLinks(paths: string[]): Promise<void> {
  for (const path of paths) {
    try {
      if ((await lstat(path)).isSymbolicLink()) {
        throw new RoleMemoryError('unsafe-path', `${path} is a link. Memory folders must be real folders; the memory jobs refuse links.`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }
}

async function writeIfMissing(path: string, content: string): Promise<void> {
  await writeFile(path, content, { flag: 'wx', mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
}

/**
 * Create a role's folder, its role file and its three empty memory files.
 * Whatever already exists is kept byte for byte. Never writes through a link.
 */
export async function ensureRoleFolder(home: string, spec: RoleSpec): Promise<RolePaths> {
  const paths = rolePaths(home, spec.id);
  const roleFile = renderRoleFile(spec);
  await refuseLinks([join(home, ROLES_FOLDER), paths.root, join(paths.root, 'agentcontext'), paths.memoryFolder]);
  await mkdir(paths.memoryFolder, { recursive: true, mode: 0o700 });
  await refuseLinks([paths.roleFile, paths.observations, paths.working, paths.longTerm]);
  await writeIfMissing(paths.roleFile, roleFile);
  for (const file of [paths.observations, paths.working, paths.longTerm]) await writeIfMissing(file, '');
  return paths;
}

/** The `name:` in the role file's block, read the way the session loader reads it. */
export function roleName(roleFileText: string): string | undefined {
  const block = /^---\s*\n([\s\S]*?)\n---(?:\s*\n|$)/.exec(roleFileText)?.[1];
  if (block === undefined) return undefined;
  let inIdentity = false;
  for (const line of block.split(/\r?\n/)) {
    if (/^identity_and_scope:\s*$/.test(line)) {
      inIdentity = true;
      continue;
    }
    if (inIdentity && /^\S/.test(line) && !line.startsWith('#')) break;
    const field = inIdentity ? /^\s{2,}name:\s*(.*?)\s*$/.exec(line) : null;
    const value = field?.[1]?.replace(/^(["'])(.*)\1$/, '$2').trim();
    if (value) return value;
  }
  return undefined;
}

export interface MemoryFileSummary {
  path: string;
  /** null when the file does not exist. */
  bytes: number | null;
}

export interface RoleMemorySummary {
  id: string;
  name: string;
  roleFile: string;
  observations: MemoryFileSummary;
  working: MemoryFileSummary & { overLoadLimit: boolean };
  longTerm: MemoryFileSummary & { overLoadLimit: boolean };
}

async function size(path: string): Promise<number | null> {
  try {
    const stats = await stat(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

async function summary(home: string, id: string): Promise<RoleMemorySummary | null> {
  const paths = rolePaths(home, id);
  let text: string;
  try {
    text = await readFile(paths.roleFile, 'utf8');
  } catch {
    return null;
  }
  const [observations, working, longTerm] = await Promise.all([size(paths.observations), size(paths.working), size(paths.longTerm)]);
  return {
    id,
    name: roleName(text) ?? id,
    roleFile: paths.roleFile,
    observations: { path: paths.observations, bytes: observations },
    working: { path: paths.working, bytes: working, overLoadLimit: (working ?? 0) > MEMORY_LOAD_LIMIT_BYTES },
    longTerm: { path: paths.longTerm, bytes: longTerm, overLoadLimit: (longTerm ?? 0) > MEMORY_LOAD_LIMIT_BYTES },
  };
}

/** Every role with a role file: OldBlue first, then the Projects in ID order. */
export async function listRoleMemory(home: string): Promise<RoleMemorySummary[]> {
  let entries: string[];
  try {
    entries = (await readdir(join(home, ROLES_FOLDER), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && isRoleId(entry.name))
      .map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  entries.sort((left, right) => {
    if (left === OLDBLUE_ROLE_ID || right === OLDBLUE_ROLE_ID) return left === OLDBLUE_ROLE_ID ? -1 : 1;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const roles = await Promise.all(entries.map((id) => summary(home, id)));
  return roles.filter((role): role is RoleMemorySummary => role !== null);
}

export interface RoleMemoryText {
  id: string;
  name: string;
  working: { path: string; text: string };
  longTerm: { path: string; text: string };
}

/** One role's working and long-term memory, for `bellox memory show`. */
export async function readRoleMemory(home: string, id: string): Promise<RoleMemoryText> {
  const role = await summary(home, id);
  if (role === null) {
    throw new RoleMemoryError('not-found', `There is no memory for "${id}". \`bellox memory list\` shows the roles that have one.`);
  }
  const read = async (path: string) => readFile(path, 'utf8').catch(() => '');
  return {
    id,
    name: role.name,
    working: { path: role.working.path, text: await read(role.working.path) },
    longTerm: { path: role.longTerm.path, text: await read(role.longTerm.path) },
  };
}
