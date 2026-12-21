/**
 * Run HappyHerd's memory jobs, shipped in this package's `memory/` folder with
 * a Claude Code harness added, for BellOx's roles:
 *
 *   bellox memory observe  →  python3 memory/memory-observer.py [DATE | --since D --until D]
 *                             (--days N becomes --since/--until for the last N days)
 *   bellox memory reflect  →  python3 memory/commander-memory-cleanup/scripts/memory-reflector.py weekly
 *
 * The scripts are given the folders and settings they already read: the
 * BellOx home as HAPPYHERD_HOME_DIR, and for the reflector's roster the
 * `bellox` command as HAPPYHERD_CLI_BIN. Their agents run on one harness,
 * chosen in one place below: the engine OldBlue was set up with, Codex or
 * Claude Code (`--harness claude`). See docs/MEMORY.md.
 */
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type MemoryJob = 'observe' | 'reflect';

export type MemoryJobErrorCode =
  | 'unsupported-platform'
  | 'python-missing'
  | 'python-too-old'
  | 'harness-unsupported'
  | 'harness-missing'
  | 'sandbox-missing'
  | 'bellox-missing'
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

/** The variables the memory scripts may see: system basics, the engines' own
 * locations and certificates, and the BellOx home for the reflector's roster. */
const JOB_ENVIRONMENT = new Set([
  'HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TMPDIR', 'TZ',
  'CODEX_HOME', 'CODEX_BIN', 'CODEX_CI', 'CODEX_MANAGED_BY_NPM', 'CODEX_MANAGED_PACKAGE_ROOT', 'CLAUDE_CONFIG_DIR', 'CLAUDE_BIN',
  'BELLOX_HOME_DIR', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
]);

/** The oldest Python the shipped scripts run on. */
export const MIN_PYTHON = [3, 9] as const;

/**
 * The harnesses the memory agents can run on: the two engines BellOx sets up.
 * The scripts start Codex with `codex exec`, and Claude Code with
 * `claude --print` when given `--harness claude`.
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

export function memoryScripts(root: string = packageRoot()): { observer: string; reflector: string } {
  return {
    observer: join(root, 'memory', 'memory-observer.py'),
    reflector: join(root, 'memory', 'commander-memory-cleanup', 'scripts', 'memory-reflector.py'),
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
  maxConcurrency?: number;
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

/** The reflector's weekly run over every role. */
export function reflectArguments(input: ReflectInput): string[] {
  const args = ['weekly'];
  if (input.maxConcurrency !== undefined) {
    if (![1, 2, 3].includes(input.maxConcurrency)) badArguments('--max-concurrency takes 1, 2 or 3.');
    args.push('--max-concurrency', String(input.maxConcurrency));
  }
  if (input.model !== undefined) {
    if (!MODEL.test(input.model)) badArguments(`"${input.model}" is not a model name.`);
    args.push('--model', input.model);
  }
  if (input.noTimeout) args.push('--no-timeout');
  return args;
}

export interface MemoryJobContext {
  /** The BellOx home, where the role folders are. */
  belloxHome: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** The home folder that holds the engines' stores, where each role's own
   * session transcripts are found by name. Nothing else there is read. */
  operatorHome?: string;
  /** The `bellox` executable; the reflector runs `bellox commander list --json` for its roster. */
  belloxCommand?: string;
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
}

/**
 * The two jobs need Linux or macOS. On Windows they refuse before reading
 * anything; sessions there still load their memory (docs/MEMORY.md).
 */
export function refuseUnsupportedPlatform(platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') {
    throw new MemoryJobError(
      'unsupported-platform',
      'The memory jobs, `bellox memory observe` and `reflect`, need Linux or macOS: the reflector stops its agents through POSIX process groups. Sessions on Windows still load their memory.',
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
  // Codex keeps the scripts' default command line; Claude Code is named.
  const args = [...(job === 'observe' ? observeArguments(input) : reflectArguments(input)), ...(harnessName === 'claude' ? ['--harness', 'claude'] : [])];
  const python = findPython(env);
  if (!findExecutable(env[harness.commandSetting] || harness.command, env)) {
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
  if (job === 'reflect') {
    jobEnv.HAPPYHERD_HOME_DIR = context.belloxHome;
    const bellox = context.belloxCommand ?? findExecutable('bellox', env);
    if (!bellox) {
      throw new MemoryJobError('bellox-missing', 'The reflector reads its roster through `bellox commander list --json`, but no `bellox` command was found on PATH.');
    }
    jobEnv.HAPPYHERD_CLI_BIN = bellox;
  }
  const scripts = memoryScripts(context.root);
  return { python, pythonOptions: ['-B'], script: job === 'observe' ? scripts.observer : scripts.reflector, args, env: jobEnv };
}

export type SpawnFunction = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

/** Run a planned job with the terminal attached; resolves with its exit code. */
export async function runMemoryJob(plan: MemoryJobPlan, spawnFunction: SpawnFunction = spawn): Promise<number> {
  const child = spawnFunction(plan.python, [...plan.pythonOptions, plan.script, ...plan.args], { env: plan.env, stdio: 'inherit' });
  return new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}
