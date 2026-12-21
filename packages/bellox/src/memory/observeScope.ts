/**
 * Role-scoped observation (docs/MEMORY.md, "The observer").
 *
 * The observer never sees the user's other sessions. For each BellOx role with
 * a saved session (OldBlue, each native project manager), BellOx finds that
 * session's transcript files by file name, before anything is read, copies
 * them and the role's L1 into a private folder, and runs the observer there,
 * one role at a time. Of what the observer leaves, only new, well-formed lines
 * about that session are appended to that role's L1. A role without a saved
 * session is not observed.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { missingNativeFile, readNativeFile, writeNativeFile } from '../native/nativeMemoryFiles.js';
import { listNativeProjectManagers, readNativeRole } from '../native/roleCommands.js';
import { nativeMemoryRoleId } from '../native/roleMemory.js';
import { rolePaths } from './roles.js';
import type { MemoryJobPlan, SpawnFunction } from './jobs.js';

export interface BoundRole {
  /** The role's memory folder name: `oldblue`, or `pm-` and a hash of the Project ID. */
  id: string;
  provider: 'codex' | 'claude';
  threadId: string;
}

interface Transcript {
  store: 'claude' | 'codex';
  /** Path under the store's root, kept in the private copy. */
  relative: string;
  path: string;
}

const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,127}$/;
const MAX_L1_BYTES = 16 * 1024 * 1024;
const MAX_TEXT = 4000;
const DAY_MS = 86_400_000;

/** BellOx's own roles that have a saved session. Others have nothing to observe. */
export async function boundRoles(home: string): Promise<BoundRole[]> {
  const oldblue = await readNativeRole(home);
  return [...(oldblue ? [oldblue] : []), ...await listNativeProjectManagers(home)].map((session) => ({
    id: nativeMemoryRoleId(session.role === 'pm' ? session.projectId! : undefined),
    provider: session.provider ?? 'codex',
    threadId: session.threadId,
  }));
}

async function entries(folder: string, directories: boolean): Promise<string[]> {
  try {
    return (await readdir(folder, { withFileTypes: true }))
      .filter((entry) => (directories ? entry.isDirectory() : entry.isFile()))
      .map((entry) => entry.name).sort();
  } catch (error) {
    if (missingNativeFile(error)) return [];
    throw error;
  }
}

/**
 * One saved session's transcript files, found by name: Claude Code keeps
 * `projects/<folder>/<session id>.jsonl`, Codex keeps
 * `sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`. No file is opened.
 */
export async function sessionTranscripts(role: BoundRole, env: NodeJS.ProcessEnv, operatorHome: string): Promise<Transcript[]> {
  if (!THREAD_ID.test(role.threadId)) return [];
  const found: Transcript[] = [];
  if (role.provider === 'claude') {
    const root = join(env.CLAUDE_CONFIG_DIR || join(operatorHome, '.claude'), 'projects');
    for (const folder of await entries(root, true)) {
      const relative = join(folder, `${role.threadId}.jsonl`);
      const stats = await lstat(join(root, relative)).catch(() => undefined);
      if (stats?.isFile()) found.push({ store: 'claude', relative, path: join(root, relative) });
    }
    return found;
  }
  const root = join(env.CODEX_HOME || join(operatorHome, '.codex'), 'sessions');
  for (const year of await entries(root, true)) {
    for (const month of await entries(join(root, year), true)) {
      for (const day of await entries(join(root, year, month), true)) {
        for (const name of await entries(join(root, year, month, day), false)) {
          if (name.startsWith('rollout-') && name.endsWith(`-${role.threadId}.jsonl`)) {
            found.push({ store: 'codex', relative: join(year, month, day, name), path: join(root, year, month, day, name) });
          }
        }
      }
    }
  }
  return found;
}

async function readL1(path: string): Promise<Buffer> {
  try {
    return await readNativeFile(path, MAX_L1_BYTES);
  } catch (error) {
    if (missingNativeFile(error)) return Buffer.alloc(0);
    throw error;
  }
}

function pairsOf(l1: Buffer): Set<string> {
  const pairs = new Set<string>();
  for (const line of l1.toString('utf8').split('\n')) {
    try {
      const record = JSON.parse(line) as { source?: unknown; refs?: unknown };
      if (typeof record.source === 'string' && Array.isArray(record.refs)) {
        for (const ref of record.refs) if (typeof ref === 'string') pairs.add(`${record.source}\n${ref}`);
      }
    } catch {
      // Not a record; the observer's own lines are checked strictly below.
    }
  }
  return pairs;
}

/**
 * The lines the observer added for this role's session, or undefined when it
 * did anything else: L1 must only grow, and every new line must be exactly
 * one observation of this session. Pairs already in L1 are dropped.
 */
export function addedObservations(before: Buffer, after: Buffer, role: BoundRole): string[] | undefined {
  if (after.length < before.length || !after.subarray(0, before.length).equals(before)) return undefined;
  let added = after.subarray(before.length).toString('utf8');
  if (before.length > 0 && before[before.length - 1] !== 0x0a && added.length > 0) {
    if (!added.startsWith('\n')) return undefined;
    added = added.slice(1);
  }
  if (added.length === 0) return [];
  if (!added.endsWith('\n')) added += '\n';
  const consumed = pairsOf(before);
  const ref = `${role.provider}:${role.threadId}`;
  const source = new RegExp(`^session-observer:${role.provider}:\\d{4}-\\d{2}-\\d{2}$`);
  const kept: string[] = [];
  for (const line of added.slice(0, -1).split('\n')) {
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return undefined;
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)
      || Object.keys(record).sort().join(',') !== 'refs,source,text,tier,ts'
      || typeof record.ts !== 'string' || !Number.isFinite(Date.parse(record.ts))
      || !['low', 'medium', 'high'].includes(record.tier as string)
      || typeof record.text !== 'string' || !record.text.trim() || record.text.length > MAX_TEXT
      || typeof record.source !== 'string' || !source.test(record.source)
      || !Array.isArray(record.refs) || record.refs.length !== 1 || record.refs[0] !== ref) {
      return undefined;
    }
    if (consumed.has(`${record.source}\n${ref}`)) continue;
    kept.push(line);
  }
  return kept;
}

function runObserver(plan: MemoryJobPlan, scope: NodeJS.ProcessEnv, spawnFunction: SpawnFunction): Promise<number> {
  const child = spawnFunction(plan.python, [...plan.pythonOptions, plan.script, ...plan.args], { env: { ...plan.env, ...scope }, stdio: 'inherit' });
  return new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

async function observeRole(home: string, role: BoundRole, plan: MemoryJobPlan, earliest: number, operatorHome: string, spawnFunction: SpawnFunction): Promise<{ ok: boolean; text: string }> {
  // A file last changed before the window holds nothing in it.
  const transcripts: Transcript[] = [];
  for (const transcript of await sessionTranscripts(role, plan.env, operatorHome)) {
    if ((await stat(transcript.path)).mtimeMs >= earliest) transcripts.push(transcript);
  }
  if (transcripts.length === 0) return { ok: true, text: 'no activity of its session in the window' };
  const live = rolePaths(home, role.id);
  const before = await readL1(live.observations);
  const root = await mkdtemp(join(await realpath(tmpdir()), 'bellox-observe-'));
  try {
    // The private copy: this session's transcripts as the only stores, and a
    // BellOx home with this role alone. The observer works in `root`.
    const operator = join(root, 'home');
    for (const transcript of transcripts) {
      const target = transcript.store === 'claude'
        ? join(operator, '.claude', 'projects', transcript.relative)
        : join(operator, '.codex', 'sessions', transcript.relative);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await copyFile(transcript.path, target);
      await chmod(target, 0o400);
    }
    const staged = rolePaths(join(root, 'bellox'), role.id);
    await mkdir(staged.memoryFolder, { recursive: true, mode: 0o700 });
    await copyFile(live.roleFile, staged.roleFile);
    await writeFile(staged.observations, before, { mode: 0o600 });
    const code = await runObserver(plan, {
      HAPPYHERD_HOME_DIR: join(root, 'bellox'), HAPPYHERD_OPERATOR_HOME: operator, HAPPYHERD_WORKSPACE_ROOT: root,
    }, spawnFunction);
    if (code !== 0) return { ok: false, text: `the observer stopped with exit code ${code}; L1 unchanged` };
    const added = addedObservations(before, await readFile(staged.observations), role);
    if (added === undefined) return { ok: false, text: 'the observer changed L1 other than by adding observations of this session; L1 unchanged' };
    if (added.length === 0) return { ok: true, text: 'nothing new' };
    if (!(await readL1(live.observations)).equals(before)) return { ok: false, text: 'L1 changed during the run; nothing was added' };
    const separator = before.length > 0 && before[before.length - 1] !== 0x0a ? '\n' : '';
    await writeNativeFile(live.observations, `${before.toString('utf8')}${separator}${added.join('\n')}\n`);
    return { ok: true, text: `${added.length} observation${added.length === 1 ? '' : 's'} added` };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Observe each bound role in turn. `since` is the window's first day; files
 * changed more than a day before it are left out, whatever the time zone.
 * Prints one line per role, with counts and no memory text.
 */
export async function observeRoles(home: string, plan: MemoryJobPlan, since: string, options: {
  operatorHome?: string; spawnFunction?: SpawnFunction; print?: (line: string) => void;
} = {}): Promise<number> {
  const print = options.print ?? console.log;
  const roles = await boundRoles(home);
  if (roles.length === 0) {
    print('No BellOx role has a saved session, so nothing is observed. Run bellox setup first.');
    return 0;
  }
  const earliest = Date.parse(`${since}T00:00:00Z`) - DAY_MS;
  let failed = false;
  for (const role of roles) {
    let outcome: { ok: boolean; text: string };
    try {
      outcome = await observeRole(home, role, plan, earliest, options.operatorHome ?? homedir(), options.spawnFunction ?? nodeSpawn);
    } catch {
      outcome = { ok: false, text: 'could not prepare or check the run; L1 unchanged' };
    }
    failed ||= !outcome.ok;
    print(`${role.id}: ${outcome.text}`);
  }
  return failed ? 1 : 0;
}
