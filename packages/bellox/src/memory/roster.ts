/**
 * The roster of BellOx roles that HappyHerd's memory reflector reads through
 * `bellox commander list --json` (memory-reflector.py, discover_commanders):
 *
 *   { "commanders": [{ "id", "name", "role"?, "workspace", "commanderPath",
 *                      "agentContextPath" }], "globalAgentsPath": string | null }
 *
 * One entry per role folder `<home>/commanders/<id>/` with a COMMANDER.md
 * (roles.ts), in the shape of HappyHerd's own commander list, so the reflector
 * runs unchanged. It reads files only: no provider, Google call or service.
 * A malformed role folder is left out, and the rest are still listed.
 */
import { constants } from 'node:fs';
import { access, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { ROLE_FILE, ROLES_FOLDER } from './roles.js';

export interface RosterEntry {
  id: string;
  name: string;
  role?: string;
  workspace: string;
  commanderPath: string;
  agentContextPath: string;
}

export interface Roster {
  commanders: RosterEntry[];
  globalAgentsPath: string | null;
}

/** A scalar of the role file's block: JSON-quoted, single-quoted or plain. */
function scalar(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      // Not JSON: keep the literal inside the quotes, as below.
    }
  }
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** The identity_and_scope block of a role file, read the way the session loader reads it. */
export function roleIdentity(markdown: string): { name?: string; commanderId?: string; workspace?: string; role?: string } {
  const block = /^---\s*\n([\s\S]*?)\n---(?:\s*\n|$)/.exec(markdown)?.[1];
  const result: { name?: string; commanderId?: string; workspace?: string; role?: string } = {};
  if (block === undefined) return result;
  let inIdentity = false;
  for (const line of block.split(/\r?\n/)) {
    if (/^identity_and_scope:\s*$/.test(line)) {
      inIdentity = true;
      continue;
    }
    if (inIdentity && /^\S/.test(line) && !line.startsWith('#')) break;
    if (!inIdentity) continue;
    const field = /^\s{2,}(name|commander_id|workspace|role):\s*(.*?)\s*$/.exec(line);
    const value = field ? scalar(field[2] ?? '') : '';
    if (!field || !value) continue;
    if (field[1] === 'name') result.name = value;
    if (field[1] === 'commander_id') result.commanderId = value;
    if (field[1] === 'workspace') result.workspace = value;
    if (field[1] === 'role') result.role = value;
  }
  return result;
}

/** The real path of candidate, which must stay inside root after links are followed. */
async function inside(root: string, candidate: string): Promise<string> {
  const realRoot = await realpath(root);
  const real = await realpath(candidate);
  const path = relative(realRoot, real);
  if (path.startsWith('..') || isAbsolute(path)) throw new Error('A role path leaves the roles folder.');
  return real;
}

async function entry(rolesRoot: string, id: string): Promise<RosterEntry> {
  const folder = await inside(rolesRoot, join(rolesRoot, id));
  const roleFile = await inside(rolesRoot, join(folder, ROLE_FILE));
  const identity = roleIdentity(await readFile(roleFile, 'utf8'));
  if ((identity.commanderId ?? id) !== id) throw new Error(`Role folder ${id} names another role.`);
  const workspace = identity.workspace?.trim();
  if (!workspace || !isAbsolute(workspace)) throw new Error(`Role ${id} has no absolute workspace.`);
  let agentContextPath = folder;
  try {
    const nested = await inside(rolesRoot, join(folder, 'agentcontext'));
    if ((await stat(nested)).isDirectory()) agentContextPath = nested;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return {
    id,
    name: identity.name || id,
    ...(identity.role ? { role: identity.role } : {}),
    workspace,
    commanderPath: roleFile,
    agentContextPath,
  };
}

/** Every listable role of this BellOx home, sorted by name, then ID. */
export async function listRoster(home: string): Promise<Roster> {
  const rolesRoot = join(home, ROLES_FOLDER);
  let ids: string[] = [];
  try {
    ids = (await readdir(rolesRoot, { withFileTypes: true }))
      .filter((item) => item.isDirectory())
      .map((item) => item.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const commanders: RosterEntry[] = [];
  for (const id of ids) {
    try {
      commanders.push(await entry(rolesRoot, id));
    } catch {
      // A malformed role folder must not hide the others.
    }
  }
  commanders.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  const agents = join(home, 'AGENTS.md');
  const readable = await access(agents, constants.R_OK).then(() => true, () => false);
  return { commanders, globalAgentsPath: readable ? agents : null };
}
