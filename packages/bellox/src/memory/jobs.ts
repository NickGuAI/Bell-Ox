/** The observer uses its Python script; reflection is one agent following the
 * cleanup and distill skills, followed by their mechanical checks. */
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import { lstat, mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { listRoleMemory } from './roles.js';
import { fileURLToPath } from 'node:url';

export type MemoryJob = 'observe' | 'reflect';

export type MemoryJobErrorCode =
  | 'unsupported-platform'
  | 'node-too-old'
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

/** Archive API plus the Google credential store's profile, Drive, Sheets and OAuth hosts. */
export const REFLECTION_NETWORK_HOSTS = [
  'api.github.com', 'people.googleapis.com', 'drivemcp.googleapis.com',
  'sheetsmcp.googleapis.com', 'oauth2.googleapis.com',
] as const;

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
  /** Runtime version override for prerequisite tests. */
  nodeVersion?: string;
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
    archiveCommand: string[];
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

/** Node's fetch must honor the sandbox proxy for UWA writes and readbacks. */
export function supportsReflectionNode(version: string = process.versions.node): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major >= 24 || (major === 22 && minor >= 21);
}

/** Check everything a job needs and return the exact command to run. */
export function planMemoryJob(job: MemoryJob, input: ObserveInput & ReflectInput, context: MemoryJobContext): MemoryJobPlan {
  const env = context.env ?? process.env;
  const platform = context.platform ?? process.platform;
  refuseUnsupportedPlatform(platform);
  if (job === 'reflect' && !supportsReflectionNode(context.nodeVersion)) {
    throw new MemoryJobError('node-too-old',
      'Memory reflection needs Node.js 24 or later, or 22.21 or later in the 22.x series, so UWA requests use the sandbox proxy. No memory was changed and no agent was started.');
  }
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
      archiveCommand: [process.execPath, join(context.root ?? packageRoot(), 'bin', 'bellox.mjs'), 'archive'] } } : {}),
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


/** One provider process; all cleanup and distillation decisions stay in its skills. */
async function runReflection(plan: MemoryJobPlan, spawnFunction: SpawnFunction): Promise<number> {
  const reflection = plan.reflection!;
  const home = await realpath(reflection.home);
  const run = await mkdtemp(join(await realpath(tmpdir()), 'bellox-memory-reflect-'));
  const inside = relative(home, run);
  if (!inside.startsWith('..') && !isAbsolute(inside)) throw new Error('Reflection backups must be outside the BellOx home.');
  await mkdir(join(run, 'cleanup'), { mode: 0o700 });
  const seats = (await listRoleMemory(home)).map(role => ({
    id: role.id,
    directory: dirname(role.roleFile),
    before: join(run, 'cleanup', `${role.id}.json`),
    backup: join(run, 'cleanup', `${role.id}-backup`),
  }));
  const paths = { home, run, python: plan.python, archiveCommand: reflection.archiveCommand, ...reflection.scripts, seats,
    distillBefore: join(run, 'distill-before'), mapping: join(run, 'distill-mapping.json') };
  const prompt = [
    'Maintain BellOx memory in one session. Read and follow commander-memory-cleanup, then commander-memory-distill, at the skill paths below.',
    'Handle every listed seat in order yourself; do not start child agents. Memory holds rules, not task items.',
    'Before editing each seat, run cleanupCheck with its directory, before and backup paths and --before. After cleanup, run it without --before.',
    'Once all seats pass, run distillCheck with home, distillBefore, mapping and --before. Distill repeated rules and knowledge into UWA pages labelled global through archiveCommand, then read each page back.',
    'After verified readback, replace copies with one local UWA index entry per source seat. Keep raw show --json readbacks beside the mapping outside the home; write the mapping, then check without --before.',
    'If a required archive write or readback fails, keep source lines, stop and leave the completed mapping absent. An empty mapping is valid only when no repeated points require transfer.',
    'Hub Global Rules candidates are report-only. Never write to the Hub. Never create or change local shared-rule files. Call archiveCommand directly; do not route archive work through a manager or another agent.',
    'Back up before each pass. Preserve the skills’ approval and no-loss rules. Stop and report any failed check. Do not modify backups or checker code.',
    'Use the named Python with -B. Keep backups for recovery. Report briefly as the skills require.',
    JSON.stringify(paths),
  ].join('\n');
  // The installed Google CLI may refresh its own cache. Never inspect its contents.
  const writable = [run];
  if (plan.env.HOME) {
    const cache = join(plan.env.HOME, '.gwscli');
    try {
      if ((await lstat(cache)).isDirectory()) writable.push(await realpath(cache));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const addDirs = writable.flatMap(directory => ['--add-dir', directory]);
  const domains = `{${REFLECTION_NETWORK_HOSTS.map(host => `${JSON.stringify(host)} = "allow"`).join(', ')}}`;
  const args = reflection.harness === 'codex'
    ? ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--strict-config',
      '--sandbox', 'workspace-write', '-c', 'approval_policy="never"',
      '-c', 'features.network_proxy.enabled=true', '-c', `features.network_proxy.domains=${domains}`,
      '-c', 'sandbox_workspace_write.network_access=true', ...addDirs, '-C', home, ...plan.args, '-']
    : ['--print', '--no-session-persistence', '--permission-mode', 'dontAsk',
      '--tools', 'Read,Glob,Grep,Edit,Write,Bash', '--allowedTools', 'Read,Glob,Grep,Edit,Write,Bash',
      ...addDirs, '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '',
      '--settings', JSON.stringify({ autoMemoryEnabled: false, disableAllHooks: true,
        permissions: { blockWritesOutsideWorkingDirectories: true },
        sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: true,
          filesystem: { allowWrite: [home, ...writable] }, network: { allowedDomains: REFLECTION_NETWORK_HOSTS, strictAllowlist: true } } }),
      '--disable-slash-commands', '--no-chrome', ...plan.args];
  console.log(`Reflection backups: ${run}`);
  const env = { ...plan.env, BELLOX_HOME_DIR: home, NODE_USE_ENV_PROXY: '1' };
  const agentCode = await new Promise<number>(resolve => {
    const child = spawnFunction(reflection.command, args, { cwd: home, env, stdio: ['pipe', 'inherit', 'inherit'] });
    child.once('error', error => { console.error(`Memory agent failed: ${error.message}`); resolve(1); });
    child.once('close', (code, signal) => {
      if (code !== 0) console.error(`Memory agent failed: ${signal ? `signal ${signal}` : `exit ${code ?? 'unknown'}`}.`);
      resolve(code ?? 1);
    });
    child.stdin?.on('error', () => { /* A failed provider may close stdin before reading the prompt. */ });
    child.stdin?.end(prompt);
  });
  let checkFailed = false;
  const checks = [
    ...seats.map(seat => ({ label: seat.id, args: [reflection.scripts.cleanupCheck, seat.directory, seat.before, seat.backup] })),
    { label: 'distill', args: [reflection.scripts.distillCheck, home, paths.distillBefore, paths.mapping] },
  ];
  for (const check of checks) {
    const code = await new Promise<number>(resolve => {
      const child = spawnFunction(plan.python, ['-B', ...check.args], { env, stdio: 'inherit' });
      child.once('error', error => { console.error(`Memory check failed (${check.label}): ${error.message}`); resolve(1); });
      child.once('close', code => resolve(code ?? 1));
    });
    if (code !== 0) { console.error(`Memory check failed (${check.label}): exit ${code}.`); checkFailed = true; }
  }
  return agentCode || (checkFailed ? 1 : 0);
}
