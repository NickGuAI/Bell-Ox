/** The observer uses its Python script; reflection is one agent following the
 * cleanup and distill skills, followed by their mechanical checks. */
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { listRoleMemory } from './roles.js';
import { withNativeLock } from '../native/lock.js';
import { fileURLToPath } from 'node:url';

export type MemoryJob = 'observe' | 'reflect';

export type MemoryJobErrorCode =
  | 'unsupported-platform'
  | 'reflect-busy'
  | 'reflect-storage'
  | 'python-missing'
  | 'python-too-old'
  | 'harness-unsupported'
  | 'harness-missing'
  | 'sandbox-missing'
  | 'bad-arguments';

/** A reason a memory job cannot start, with a message to show as is. */
export class MemoryJobError extends Error {
  readonly code: MemoryJobErrorCode;

  constructor(code: MemoryJobErrorCode, message: string) {
    super(message);
    this.name = 'MemoryJobError';
    this.code = code;
  }
}

/** What Claude Code's sandbox, which runs the memory agents' shell, needs on Linux. */
export const CLAUDE_SANDBOX_TOOLS_LINUX = ['bwrap', 'socat'] as const;

/** Five hours, matching the weekly job's previous default. */
export const REFLECT_TIMEOUT_MS = 18_000_000;
export const REFLECT_RUNS_TO_KEEP = 5;

/** System basics, provider locations and certificates allowed in memory jobs. */
const JOB_ENVIRONMENT = new Set([
  'HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TMPDIR', 'TZ',
  'CODEX_HOME', 'CODEX_BIN', 'CODEX_CI', 'CODEX_MANAGED_BY_NPM', 'CODEX_MANAGED_PACKAGE_ROOT', 'CLAUDE_CONFIG_DIR', 'CLAUDE_BIN',
  'BELLOX_HOME_DIR', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
]);

/** The oldest Python the shipped scripts run on. */
export const MIN_PYTHON = [3, 9] as const;

/**
 * The harnesses the memory agents can run on: the two engines BellOx sets up.
 * Reflection starts one Codex exec or Claude Code print session directly.
 */
export const MEMORY_HARNESSES = {
  codex: { label: 'Codex', command: 'codex', commandSetting: 'CODEX_BIN' },
  claude: { label: 'Claude Code', command: 'claude', commandSetting: 'CLAUDE_BIN' },
} as const;
export type MemoryHarness = keyof typeof MEMORY_HARNESSES;
export const DEFAULT_MEMORY_HARNESS: MemoryHarness = 'codex';

/**
 * The one place the harness is chosen: BELLOX_MEMORY_HARNESS when set, else
 * the engine OldBlue was set up with, else Codex.
 */
export function memoryHarness(env: NodeJS.ProcessEnv, engine?: MemoryHarness): MemoryHarness {
  const chosen = env.BELLOX_MEMORY_HARNESS || engine || DEFAULT_MEMORY_HARNESS;
  if (!Object.prototype.hasOwnProperty.call(MEMORY_HARNESSES, chosen)) {
    throw new MemoryJobError(
      'harness-unsupported',
      `The memory jobs do not run on "${chosen}". Supported: ${Object.keys(MEMORY_HARNESSES).join(', ')}.`,
    );
  }
  return chosen as MemoryHarness;
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

/** The installed `bellox` package folder: the nearest parent with its package.json. */
export function packageRoot(from: string = fileURLToPath(import.meta.url)): string {
  for (let folder = dirname(from); ; folder = dirname(folder)) {
    try {
      const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { name?: unknown };
      if (manifest.name === 'bellox') return folder;
    } catch {
      // No package.json here; keep climbing.
    }
    if (dirname(folder) === folder) throw new Error('The bellox package folder was not found.');
  }
}

export function memoryScripts(root: string = packageRoot()) {
  return {
    observer: join(root, 'memory', 'memory-observer.py'),
    cleanupSkill: join(root, 'memory', 'commander-memory-cleanup', 'SKILL.md'),
    cleanupCheck: join(root, 'memory', 'commander-memory-cleanup', 'scripts', 'check_memory.py'),
    distillSkill: join(root, 'memory', 'commander-memory-distill', 'SKILL.md'),
    distillCheck: join(root, 'memory', 'commander-memory-distill', 'scripts', 'check_distill.py'),
  };
}

/** An executable on PATH, or the given absolute path when it is executable. */
export function findExecutable(name: string, env: NodeJS.ProcessEnv): string | null {
  const candidates = isAbsolute(name) ? [name] : (env.PATH ?? '').split(delimiter).filter(Boolean).map((folder) => join(folder, name));
  for (const candidate of candidates) {
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here; keep looking.
    }
  }
  return null;
}

function findPython(env: NodeJS.ProcessEnv): string {
  const name = env.BELLOX_PYTHON || 'python3';
  const python = findExecutable(name, env);
  if (!python) {
    throw new MemoryJobError('python-missing', `The memory jobs need Python ${MIN_PYTHON.join('.')} or later as \`python3\` on PATH (or set BELLOX_PYTHON). It was not found.`);
  }
  const probe = spawnSync(python, ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { encoding: 'utf8', env });
  const [major, minor] = (probe.stdout ?? '').trim().split('.').map(Number);
  if (probe.status !== 0 || major === undefined || minor === undefined || Number.isNaN(major) || Number.isNaN(minor)) {
    throw new MemoryJobError('python-missing', `${python} did not run. The memory jobs need Python ${MIN_PYTHON.join('.')} or later.`);
  }
  if (major < MIN_PYTHON[0] || (major === MIN_PYTHON[0] && minor < MIN_PYTHON[1])) {
    throw new MemoryJobError('python-too-old', `The memory jobs need Python ${MIN_PYTHON.join('.')} or later; ${python} is ${major}.${minor}.`);
  }
  return python;
}

export interface ObserveInput {
  date?: string;
  since?: string;
  until?: string;
  /** The last N complete days, 1 to 14, ending yesterday in New York time. */
  days?: number;
}

/** The observer's longest window, and its time zone for days. */
export const MAX_OBSERVE_DAYS = 14;
const OBSERVER_TIME_ZONE = 'America/New_York';

/** The calendar date `offset` days from today in the observer's time zone. */
export function observerDate(now: Date, offset: number): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: OBSERVER_TIME_ZONE, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  return new Date(Date.UTC(part('year'), part('month') - 1, part('day') + offset)).toISOString().slice(0, 10);
}

export interface ReflectInput {
  model?: string;
  noTimeout?: boolean;
}

function badArguments(message: string): never {
  throw new MemoryJobError('bad-arguments', message);
}

/** The window's first day, in the observer's time zone: what `observeArguments` covers. */
export function observeWindowStart(input: ObserveInput, now: Date = new Date()): string {
  if (input.days !== undefined) return observerDate(now, -input.days);
  return input.date ?? input.since ?? observerDate(now, -1);
}

/** The observer's own arguments. The script itself checks the window (at most 14 days). */
export function observeArguments(input: ObserveInput, now: Date = new Date()): string[] {
  for (const value of [input.date, input.since, input.until]) {
    if (value !== undefined && !DATE.test(value)) badArguments(`"${value}" is not a date; use YYYY-MM-DD.`);
  }
  if (input.days !== undefined) {
    if (input.date !== undefined || input.since !== undefined || input.until !== undefined) {
      badArguments('Give one DATE, --since with --until, or --days, not more than one.');
    }
    if (!Number.isInteger(input.days) || input.days < 1 || input.days > MAX_OBSERVE_DAYS) {
      badArguments(`--days takes a whole number from 1 to ${MAX_OBSERVE_DAYS}.`);
    }
    // Complete days only, counted like the observer counts them; a day already
    // observed adds nothing, so a repeated window is safe.
    return ['--since', observerDate(now, -input.days), '--until', observerDate(now, -1)];
  }
  if (input.date !== undefined && (input.since !== undefined || input.until !== undefined)) {
    badArguments('Give one DATE, or --since with --until, not both.');
  }
  if ((input.since === undefined) !== (input.until === undefined)) badArguments('--since and --until go together.');
  if (input.date !== undefined) return [input.date];
  if (input.since !== undefined && input.until !== undefined) return ['--since', input.since, '--until', input.until];
  return [];
}

/** Optional model for the single reflection session. */
export function reflectArguments(input: ReflectInput): string[] {
  if (input.model === undefined) return [];
  if (!MODEL.test(input.model)) badArguments(`"${input.model}" is not a model name.`);
  return ['--model', input.model];
}

export interface MemoryJobContext {
  /** The BellOx home, where the role folders are. */
  belloxHome: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** The home folder that holds the engines' stores, where each role's own
   * session transcripts are found by name. Nothing else there is read. */
  operatorHome?: string;
  /** The installed package folder that holds `memory/`. */
  root?: string;
  /** The engine OldBlue was set up with; the jobs' agents run on it. */
  engine?: MemoryHarness;
}

export interface MemoryJobPlan {
  python: string;
  /** -B: Python writes no caches into the installed package. */
  pythonOptions: string[];
  script: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  reflection?: {
    command: string;
    harness: MemoryHarness;
    home: string;
    scripts: ReturnType<typeof memoryScripts>;
    timeoutMs: number | null;
  };
}

/**
 * The two jobs need Linux or macOS. On Windows they refuse before reading
 * anything; sessions there still load their memory (docs/MEMORY.md).
 */
export function refuseUnsupportedPlatform(platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') {
    throw new MemoryJobError(
      'unsupported-platform',
      'The memory jobs, `bellox memory observe` and `reflect`, need Linux or macOS: the memory agents use POSIX execution and sandbox tools. Sessions on Windows still load their memory.',
    );
  }
}

/** Check everything a job needs and return the exact command to run. */
export function planMemoryJob(job: MemoryJob, input: ObserveInput & ReflectInput, context: MemoryJobContext): MemoryJobPlan {
  const env = context.env ?? process.env;
  const platform = context.platform ?? process.platform;
  refuseUnsupportedPlatform(platform);
  const harnessName = memoryHarness(env, context.engine);
  const harness = MEMORY_HARNESSES[harnessName];
  // Only the observer needs the Python script's harness option.
  const args = [...(job === 'observe' ? observeArguments(input) : reflectArguments(input)), ...(job === 'observe' && harnessName === 'claude' ? ['--harness', 'claude'] : [])];
  const python = findPython(env);
  const command = findExecutable(env[harness.commandSetting] || harness.command, env);
  if (!command) {
    const why = env.BELLOX_MEMORY_HARNESS ? ', as BELLOX_MEMORY_HARNESS asks' : context.engine ? ', the engine OldBlue was set up with' : '';
    throw new MemoryJobError(
      'harness-missing',
      `The memory jobs run their agents on ${harness.label}${why}: install \`${harness.command}\` and sign in. It was not found on PATH. No job was started.`,
    );
  }
  // Claude Code refuses to start without its sandbox; say why before it does.
  const sandboxMissing = harnessName === 'claude' && platform === 'linux'
    ? CLAUDE_SANDBOX_TOOLS_LINUX.filter((tool) => !findExecutable(tool, env)) : [];
  if (sandboxMissing.length) {
    throw new MemoryJobError(
      'sandbox-missing',
      `Claude Code runs the memory agents' shell in its sandbox, which on Linux needs ${sandboxMissing.map((tool) => `\`${tool}\``).join(' and ')} on PATH: install the bubblewrap and socat packages (for example, sudo apt-get install bubblewrap socat). No job was started.`,
    );
  }
  // The scripts and their agents get a short list of variables. The observer's
  // folders are set for each role's private copy (src/memory/observeScope.ts),
  // never the home folder.
  const jobEnv: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(env).filter(([key]) => JOB_ENVIRONMENT.has(key)));
  const scripts = memoryScripts(context.root);
  if (job === 'reflect') jobEnv.BELLOX_HOME_DIR = context.belloxHome;
  return { python, pythonOptions: ['-B'], script: scripts.observer, args, env: jobEnv,
    ...(job === 'reflect' ? { reflection: { command, harness: harnessName, home: context.belloxHome, scripts,
      timeoutMs: input.noTimeout ? null : REFLECT_TIMEOUT_MS } } : {}),
  };
}

export type SpawnFunction = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

/** Run a planned job with the terminal attached; resolves with its exit code. */
export async function runMemoryJob(plan: MemoryJobPlan, spawnFunction: SpawnFunction = spawn): Promise<number> {
  if (plan.reflection) return runReflection(plan, spawnFunction);
  const child = spawnFunction(plan.python, [...plan.pythonOptions, plan.script, ...plan.args], { env: plan.env, stdio: 'inherit' });
  return new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}


/** Runs and its lock live beside the home, outside the agent's writable roots. */
async function reflectionStorage(home: string): Promise<string> {
  const root = `${home}.memory-reflect`;
  const inside = relative(home, root);
  if (!inside.startsWith('..') && !isAbsolute(inside)) {
    throw new MemoryJobError('reflect-storage', 'Reflection backups need a durable directory outside the BellOx home; the filesystem root cannot be a BellOx home.');
  }
  try {
    await mkdir(root, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new MemoryJobError('reflect-storage', 'The reflection backup directory could not be created.');
  }
  let info;
  try { info = await lstat(root); }
  catch { throw new MemoryJobError('reflect-storage', 'The reflection backup directory could not be inspected.'); }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new MemoryJobError('reflect-storage', 'The reflection backup path must be a real directory, not a link or file.');
  return root;
}

async function pruneReflectionRuns(root: string): Promise<void> {
  const runs = (await readdir(root, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && /^run-\d{8}T\d{9}Z-/.test(entry.name))
    .map(entry => entry.name).sort().reverse();
  const completed: string[] = [];
  for (const name of runs) {
    try {
      const outcome = JSON.parse(await readFile(join(root, name, 'outcome.json'), 'utf8'));
      const provider = JSON.parse(await readFile(join(root, name, 'private', 'provider.json'), 'utf8'));
      if (outcome.providerStarted === true && outcome.checksPassed === true && provider.state === 'finished') completed.push(name);
    } catch { /* Missing or unreadable outcomes retain interrupted runs. */ }
  }
  for (const name of completed.slice(REFLECT_RUNS_TO_KEEP)) await rm(join(root, name), { recursive: true });
}

type ProviderRecord = { version: 1; state: 'starting' | 'running' | 'finished'; startedAt: string; pid?: number };

async function saveProviderRecord(path: string, record: ProviderRecord): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }); }
}

/** Absence is the only proof accepted here; live, reused and unknown groups are
 * never killed during takeover. The owner may inspect an uncertain record. */
function providerGroupGone(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(-pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}

async function refuseUnfinishedProviders(storage: string): Promise<void> {
  for (const entry of await readdir(storage, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^run-\d{8}T\d{9}Z-/.test(entry.name)) continue;
    const file = join(storage, entry.name, 'private', 'provider.json');
    let value: Partial<ProviderRecord>;
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) throw new Error('Invalid record.');
      value = JSON.parse(await readFile(file, 'utf8'));
      if (!value || value.version !== 1 || typeof value.startedAt !== 'string'
        || !['starting', 'running', 'finished'].includes(value.state ?? '')
        || (value.pid !== undefined && (!Number.isSafeInteger(value.pid) || value.pid <= 1))) throw new Error('Invalid record.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw new MemoryJobError('reflect-busy', `A previous reflection has an unreadable provider record. Verify that its provider stopped before retrying. Backups: ${join(storage, entry.name)}`);
    }
    if (value.state === 'finished') continue;
    if (value.state === 'running' && value.pid !== undefined && providerGroupGone(value.pid)) {
      await saveProviderRecord(file, { ...value, state: 'finished' } as ProviderRecord);
      continue;
    }
    throw new MemoryJobError('reflect-busy', `A previous reflection ${value.pid ? `may still own process group ${value.pid}` : 'has an uncertain provider start'}. Its record and backups were kept. Verify that its provider stopped before retrying. Backups: ${join(storage, entry.name)}`);
  }
}

type RunInterruption = { code?: number; stopAgent?: () => void };

/** Checkers finish even after a signal. Only the provider is interrupted; trusted
 * checks and any required restoration complete before the run lock is released. */
function watchReflectionSignals(): { state: RunInterruption; dispose: () => void } {
  const state: RunInterruption = {};
  const handlers = (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map(signal => {
    const handler = () => {
      if (state.code !== undefined) return;
      state.code = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal];
      console.error(`Memory reflection interrupted by ${signal}; finishing checks and required restoration.`);
      state.stopAgent?.();
    };
    process.on(signal, handler);
    return { signal, handler };
  });
  return { state, dispose: () => { for (const { signal, handler } of handlers) process.off(signal, handler); } };
}

const RESTORABLE_MEMORY = ['0-observations.jsonl', '1-working-memory.md', '2-long-term-memory.md', 'RULE_CANDIDATES.md'] as const;
type MemoryParents = { path: string; dev: number; ino: number }[];

async function memoryParents(home: string, seat: string): Promise<MemoryParents> {
  return Promise.all([home, join(home, 'commanders'), seat, join(seat, 'agentcontext'), join(seat, 'agentcontext', 'memory')].map(async path => {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('A memory parent directory is not a real directory; restoration refused.');
    return { path, dev: info.dev, ino: info.ino };
  }));
}

/** Restore only verified private copies, never through an agent-created link. */
async function restoreSeatMemory(parents: MemoryParents, baseline: string, backup: string, failedDir: string, candidatesOnly = false): Promise<void> {
  const names = candidatesOnly ? [RESTORABLE_MEMORY[3]] : RESTORABLE_MEMORY;
  const hashes: Record<string, string> = JSON.parse(await readFile(baseline, 'utf8'));
  const copies = new Map<string, Buffer | null>();
  for (const name of names) {
    const expected = hashes[`agentcontext/memory/${name}`];
    if (expected === undefined && name === RESTORABLE_MEMORY[3]) { copies.set(name, null); continue; }
    const source = await open(join(backup, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await source.stat()).isFile()) throw new Error(`Private backup is not a regular file: ${name}.`);
      const data = await source.readFile();
      if (typeof expected !== 'string' || createHash('sha256').update(data).digest('hex') !== expected) {
        throw new Error(`Private backup failed its recorded hash: ${name}.`);
      }
      copies.set(name, data);
    } finally { await source.close(); }
  }
  const checkParents = async () => {
    for (const parent of parents) {
      const info = await lstat(parent.path);
      if (!info.isDirectory() || info.isSymbolicLink() || info.dev !== parent.dev || info.ino !== parent.ino) {
        throw new Error('A memory parent directory changed; restoration refused.');
      }
    }
  };
  const memory = parents.at(-1)!.path;
  await checkParents();
  await mkdir(failedDir, { recursive: true, mode: 0o700 });
  // Keep the readable failed state too: recovery must not erase new text from
  // an interrupted rewrite or a concurrent delivery while restoring the baseline.
  for (const name of names) {
    let current;
    try { current = await open(join(memory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    try {
      if (!(await current.stat()).isFile()) throw new Error(`Current memory is not a regular file: ${name}.`);
      const data = await current.readFile();
      await writeFile(join(failedDir, name), data, { flag: 'wx', mode: 0o600 })
        .catch(error => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; });
    } finally { await current.close(); }
  }
  for (const [name, data] of copies) {
    await checkParents();
    const target = join(memory, name);
    if (data === null) {
      await unlink(target).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
      continue;
    }
    const temporary = join(memory, `.reflect-restore-${randomUUID()}`);
    try {
      await writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
      await checkParents();
      await rename(temporary, target);
    } finally { await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }); }
  }
}

/** Stop the entire detached process group, including subprocesses of the provider. */
function stopGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return;
  try { process.kill(-child.pid, signal); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') console.error(`Memory agent stop failed: ${(error as Error).message}`); }
}

function runReflectionAgent(plan: MemoryJobPlan, args: string[], home: string, prompt: string, spawnFunction: SpawnFunction, interruption: RunInterruption, onStarted: (pid: number) => Promise<void>): Promise<number> {
  return new Promise(resolve => {
    let child: ChildProcess;
    try {
      child = spawnFunction(plan.reflection!.command, args, {
        cwd: home, env: { ...plan.env, BELLOX_HOME_DIR: home }, detached: true, stdio: ['pipe', 'inherit', 'inherit'],
      });
    } catch (error) {
      console.error(`Memory agent failed to start: ${(error as Error).message}`);
      resolve(1);
      return;
    }
    let stopped: number | undefined;
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;
    let force: NodeJS.Timeout | undefined;
    let started = Promise.resolve();
    let recordFailed = false;
    const stop = (reason: string, code: number) => {
      if (stopped !== undefined) return;
      stopped = code;
      console.error(`Memory agent failed: ${reason}. Stopping its process group.`);
      stopGroup(child, 'SIGTERM');
      force = setTimeout(() => stopGroup(child, 'SIGKILL'), 2000);
    };
    interruption.stopAgent = () => stop('interrupted', interruption.code ?? 1);
    if (interruption.code !== undefined) interruption.stopAgent();
    if (plan.reflection!.timeoutMs !== null) timeout = setTimeout(() => stop('time limit reached', 124), plan.reflection!.timeoutMs);
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(force);
      interruption.stopAgent = undefined;
      if (stopped !== undefined) stopGroup(child, 'SIGKILL');
      void started.then(() => resolve(recordFailed ? 1 : (stopped ?? code)));
    };
    child.once('error', error => { console.error(`Memory agent failed: ${error.message}`); finish(1); });
    child.once('spawn', () => {
      started = onStarted(child.pid!).catch(error => {
        recordFailed = true;
        console.error(`Memory provider record failed: ${(error as Error).message}`);
        if (!settled) stop('provider ownership could not be saved', 1);
      });
    });
    child.once('close', (code, signal) => {
      if (stopped === undefined && code !== 0) console.error(`Memory agent failed: ${signal ? `signal ${signal}` : `exit ${code ?? 'unknown'}`}.`);
      finish(code ?? 1);
    });
    child.stdin?.on('error', () => { /* A failed provider may close stdin before reading. */ });
    child.stdin?.end(prompt);
  });
}

/** One provider process; cleanup and candidate decisions stay in its skills. */
async function runReflection(plan: MemoryJobPlan, spawnFunction: SpawnFunction): Promise<number> {
  const signals = watchReflectionSignals();
  try {
    const result = await runLockedReflection(plan, spawnFunction, signals.state);
    return signals.state.code ?? result;
  } finally { signals.dispose(); }
}

async function runLockedReflection(plan: MemoryJobPlan, spawnFunction: SpawnFunction, interruption: RunInterruption): Promise<number> {
  const reflection = plan.reflection!;
  let home: string;
  try { home = await realpath(reflection.home); }
  catch { throw new MemoryJobError('reflect-storage', 'The BellOx home could not be opened for reflection.'); }
  const storage = await reflectionStorage(home);
  const lockPath = join(storage, 'lock');
  try {
    return await withNativeLock(lockPath, { busyCode: 'reflect-busy',
      busyMessage: 'Another reflection holds this home’s run lock, or the previous owner cannot be identified safely. The lock was kept unchanged.' }, async () => {
      await refuseUnfinishedProviders(storage);
      let run: string | undefined;
      let result = 1;
      let providerStarted = false;
      let checksPassed = false;
      const checkFailures: string[] = [];
      const restored: string[] = [];
      const restorationFailures: string[] = [];
      let providerRecord: ProviderRecord | undefined;
      let providerRecordPath: string | undefined;
      try {
        const stamp = new Date().toISOString().replace(/[-:.]/g, '');
        try { run = await mkdtemp(join(storage, `run-${stamp}-`)); }
        catch { throw new MemoryJobError('reflect-storage', 'The reflection run directory could not be created.'); }
        console.log(`Reflection started. Backups: ${run}`);
        const privateDir = join(run, 'private');
        const privateCleanup = join(privateDir, 'cleanup');
        const agentDir = join(run, 'agent');
        try {
          await mkdir(privateCleanup, { recursive: true, mode: 0o700 });
          await mkdir(join(agentDir, 'cleanup'), { recursive: true, mode: 0o700 });
        } catch { throw new MemoryJobError('reflect-storage', 'The reflection backup and agent directories could not be created.'); }
        const seats = (await listRoleMemory(home)).map(role => ({
          id: role.id, directory: dirname(role.roleFile),
          before: join(agentDir, 'cleanup', `${role.id}.json`), backup: join(agentDir, 'cleanup', `${role.id}-backup`),
        }));
        const check = async (label: string, args: string[], before = false): Promise<number> => {
          const code = await new Promise<number>(resolve => {
            let child: ChildProcess;
            try {
              child = spawnFunction(plan.python, ['-B', ...args, ...(before ? ['--before'] : [])], {
                env: { ...plan.env, BELLOX_HOME_DIR: home }, detached: true, stdio: ['ignore', before ? 'ignore' : 'inherit', 'inherit'],
              });
            } catch (error) { console.error(`Memory check failed (${label}): ${(error as Error).message}`); resolve(1); return; }
            child.once('error', error => { console.error(`Memory check failed (${label}): ${error.message}`); resolve(1); });
            child.once('close', code => resolve(code ?? 1));
          });
          if (code !== 0) console.error(`Memory ${before ? 'backup' : 'check'} failed (${label}): exit ${code}.`);
          return code;
        };
        const cleanupChecks = await Promise.all(seats.map(async seat => ({ label: seat.id, parents: await memoryParents(home, seat.directory),
          args: [reflection.scripts.cleanupCheck, seat.directory, join(privateCleanup, `${seat.id}.json`), join(privateCleanup, `${seat.id}-backup`)] })));
        const distill = [reflection.scripts.distillCheck, home, join(privateDir, 'distill-before')];
        for (const item of cleanupChecks) {
          if (interruption.code !== undefined) return result = interruption.code;
          if (await check(item.label, item.args, true)) { checkFailures.push(item.label); return 1; }
        }
        if (interruption.code !== undefined) return result = interruption.code;
        if (await check('distill', distill, true)) { checkFailures.push('distill'); return 1; }
        if (interruption.code !== undefined) return result = interruption.code;
        const paths = { home, run: agentDir, python: plan.python, ...reflection.scripts, seats, distillBefore: join(agentDir, 'distill-before') };
        const prompt = [
          'Maintain BellOx memory in one session. Read and follow commander-memory-cleanup, then commander-memory-distill, at the skill paths below.',
          'Handle every listed seat in order yourself; do not start child agents. Memory holds rules, not task items. Follow the cleanup skill for the retired activity block; damaged or unmatched markers are ordinary text, never a reason to discard their contents.',
          'Before editing each seat, run cleanupCheck with its directory, before and backup paths and --before. After cleanup, check without --before.',
          'After all seats pass, run distillCheck with home and distillBefore and --before. Distill repeated rules with the same condition and limit into candidates for owner review only, then check without --before. Do not delete the source rules.',
          'Never write to the Hub, UWA, archive, shared rules or another external service. Follow the skills’ approval and no-loss rules. Stop and report any failed check.',
          'Use the named Python with -B. Keep your backups. Report briefly as the skills require.',
          JSON.stringify(paths),
        ].join('\n');
        const args = reflection.harness === 'codex'
          ? ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
            '--sandbox', 'workspace-write', '-c', 'approval_policy="never"',
            '-c', 'sandbox_workspace_write.network_access=false',
            '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true', '-c', 'sandbox_workspace_write.exclude_slash_tmp=true',
            '--add-dir', agentDir, '-C', home, ...plan.args, '-']
          : ['--print', '--no-session-persistence', '--permission-mode', 'dontAsk',
            '--tools', 'Read,Glob,Grep,Edit,Write,Bash', '--allowedTools', 'Read,Glob,Grep,Edit,Write,Bash',
            '--add-dir', agentDir, '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '',
            '--settings', JSON.stringify({ autoMemoryEnabled: false, disableAllHooks: true,
              permissions: { blockWritesOutsideWorkingDirectories: true },
              sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: true,
                filesystem: { allowWrite: [home, agentDir] }, network: { allowedDomains: [], strictAllowlist: true } } }),
            '--disable-slash-commands', '--no-chrome', ...plan.args];
        providerRecordPath = join(privateDir, 'provider.json');
        providerRecord = { version: 1, state: 'starting', startedAt: new Date().toISOString() };
        await saveProviderRecord(providerRecordPath, providerRecord);
        if (interruption.code !== undefined) return result = interruption.code;
        const agentCode = await runReflectionAgent(plan, args, home, prompt, spawnFunction, interruption, async pid => {
          providerStarted = true;
          providerRecord = { ...providerRecord!, state: 'running', pid };
          await saveProviderRecord(providerRecordPath!, providerRecord);
        });
        let failed = false;
        const restore = async (item: typeof cleanupChecks[number], candidatesOnly = false) => {
          try {
            await restoreSeatMemory(item.parents, item.args[2]!, item.args[3]!, join(privateDir, 'failed', item.label), candidatesOnly);
            const label = candidatesOnly ? `${item.label} candidates` : item.label;
            restored.push(label);
            console.error(`Memory restored (${label}) from the command’s private backup.`);
          } catch (error) {
            restorationFailures.push(item.label);
            console.error(`Memory restoration failed (${item.label}): ${(error as Error).message} Private backups were retained.`);
          }
        };
        for (const item of cleanupChecks) {
          if (await check(item.label, item.args)) {
            failed = true;
            checkFailures.push(item.label);
            await restore(item);
          }
        }
        if (await check('distill', [...distill, '--cleanup-baselines', privateCleanup])) {
          failed = true;
          checkFailures.push('distill');
          const oldblue = cleanupChecks.find(item => item.label === 'oldblue');
          if (oldblue) await restore(oldblue, true);
        }
        checksPassed = !failed;
        result = interruption.code ?? (agentCode || (failed ? 1 : 0));
        return result;
      } finally {
        result = interruption.code ?? result;
        if (providerRecordPath && providerRecord) {
          if (!providerStarted || (providerRecord.pid !== undefined && providerGroupGone(providerRecord.pid))) providerRecord.state = 'finished';
          try { await saveProviderRecord(providerRecordPath, providerRecord); }
          catch (error) { console.error(`Reflection provider ownership could not be saved: ${(error as Error).message}. Its earlier record was retained.`); }
        }
        if (run) {
          try { await writeFile(join(run, 'outcome.json'), JSON.stringify({ providerStarted, checksPassed, checkFailures, restored, restorationFailures, exitCode: result }) + '\n', { flag: 'wx', mode: 0o600 }); }
          catch (error) { console.error(`Reflection outcome could not be saved: ${(error as Error).message}. Backups were retained.`); }
          console.log(`Reflection finished (exit ${result}). Backups: ${run}`);
        }
        try { await pruneReflectionRuns(storage); }
        catch (error) { console.error(`Older reflection backups were retained: ${(error as Error).message}`); }
      }
    });
  } catch (error) {
    if (error instanceof MemoryJobError) throw error;
    if ((error as { code?: string }).code === 'reflect-busy') throw new MemoryJobError('reflect-busy', (error as Error).message);
    throw new MemoryJobError('reflect-storage', `Reflection could not complete: ${(error as Error).message}`);
  }
}
