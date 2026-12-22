import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/**
 * Oldest `vercel` release OxBell accepts. `vercel comments` exists from 56.5.0,
 * `--json` is the JSON switch of every command from 64.2.0, and `comments list`
 * returns `pagination.next` from 64.7.0.
 */
export const MIN_VERCEL_VERSION = '64.7.0';

export type VercelErrorCode = 'missing' | 'too-old' | 'not-signed-in' | 'failed';

/** A problem with the user's `vercel` command, with a message to show as is. */
export class VercelError extends Error {
  readonly code: VercelErrorCode;
  /** The end of what `vercel` printed, when it ran. */
  readonly detail: string | undefined;

  constructor(code: VercelErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'VercelError';
    this.code = code;
    this.detail = detail;
  }
}

/** The user's `vercel`, checked by `ensureVercel`. */
export interface Vercel {
  readonly path: string;
  readonly version: string;
  /** Environment of every run: the caller's, without a project chosen by variables. */
  readonly env: NodeJS.ProcessEnv;
  /** Working directory for checks and commands, when the caller provides an isolated context. */
  readonly cwd?: string;
}

export interface VercelRun {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

const RUN_TIMEOUT_MS = 10 * 60 * 1000;
// How `vercel whoami` says that it has no sign-in, as opposed to a network or API failure.
const SIGNED_OUT = /credentials|log ?in|token|not authori[sz]ed|unauthori[sz]ed|authenticat/i;
// What may pass through cmd.exe to a vercel.cmd shim: no quotes, spaces or metacharacters.
const CMD_SAFE_ARGUMENT = /^[A-Za-z0-9_.:=/+@-]+$/;

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (process.platform !== 'win32') return env[name];
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (process.platform !== 'win32') accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Finds `vercel` on the PATH of `env`, as a shell would; relative PATH entries are skipped. */
export function findVercel(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const extensions = process.platform === 'win32'
    ? (envValue(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : [''];
  for (const entry of (envValue(env, 'PATH') ?? '').split(delimiter)) {
    const directory = entry.replace(/^"(.*)"$/, '$1');
    if (!directory || !isAbsolute(directory)) continue;
    for (const extension of extensions) {
      const candidate = join(directory, `vercel${extension}`);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Copies `env` for `vercel`: OxBell names the project itself, so project variables are dropped. */
function vercelEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    const upper = key.toUpperCase();
    if (upper === 'VERCEL_PROJECT_ID' || upper === 'VERCEL_ORG_ID') continue;
    copy[key] = value;
  }
  copy.NO_COLOR = '1';
  return copy;
}

/** The last lines `vercel` printed, for error details. */
export function outputTail(run: VercelRun): string {
  const text = (run.stderr.trim() || run.stdout.trim()).split(/\r?\n/);
  return text.slice(-12).join('\n');
}

/** Runs `vercel` without a shell. On Windows a `.cmd` shim needs cmd.exe, so only plain arguments pass. */
export function runVercel(
  vercel: Pick<Vercel, 'path' | 'env' | 'cwd'>,
  args: readonly string[],
  options: { cwd?: string; input?: string } = {},
): Promise<VercelRun> {
  let command = vercel.path;
  let argv = [...args];
  let verbatim = false;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)) {
    const unsafe = args.find((arg) => !CMD_SAFE_ARGUMENT.test(arg));
    if (unsafe !== undefined || /["%]/.test(command)) {
      return Promise.reject(new VercelError('failed', `OxBell does not pass ${JSON.stringify(unsafe ?? command)} through cmd.exe.`));
    }
    argv = ['/d', '/s', '/c', `""${command}" ${args.join(' ')}"`];
    command = envValue(vercel.env, 'COMSPEC') ?? 'cmd.exe';
    verbatim = true;
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, {
      cwd: options.cwd ?? vercel.cwd,
      env: vercel.env,
      stdio: 'pipe',
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, RUN_TIMEOUT_MS);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.stdin.on('error', () => { /* vercel may exit before it reads its input */ });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new VercelError('failed', `Could not run ${vercel.path}: ${error.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new VercelError('failed', `vercel ${args[0] ?? ''} did not finish within ${RUN_TIMEOUT_MS / 60000} minutes.`));
      } else {
        resolve({ stdout, stderr, exitCode: code ?? 1 });
      }
    });
    child.stdin.end(options.input ?? '');
  });
}

/** Compares dotted version numbers: negative when `a` is older than `b`. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Turns a failed run into an error: the JSON error of `--json` commands, else the last line printed. */
export function runFailure(run: VercelRun, what: string): VercelError {
  const tail = outputTail(run);
  let reason: string | undefined;
  try {
    const parsed: unknown = JSON.parse(run.stdout.trim() || run.stderr.trim());
    const error = (parsed as { error?: { message?: unknown } }).error;
    if (typeof error?.message === 'string') reason = error.message;
  } catch {
    reason = tail.split('\n').at(-1)?.replace(/^Error:\s*/, '');
  }
  return new VercelError('failed', reason ? `${what} failed: ${reason}` : `${what} failed.`, tail);
}

/**
 * Finds the user's `vercel` and checks that it is recent enough and signed in.
 * Each failure has its own code and a message that says what to do.
 */
export async function ensureVercel(env: NodeJS.ProcessEnv = process.env, options: { cwd?: string } = {}): Promise<Vercel> {
  const path = findVercel(env);
  if (path === undefined) {
    throw new VercelError(
      'missing',
      'The Vercel CLI (`vercel`) is not installed or not on PATH. Install it with `npm install -g vercel@latest`, then sign in with `vercel login`.',
    );
  }
  const checked = { path, env: vercelEnv(env), cwd: options.cwd };
  const versionRun = await runVercel(checked, ['--version']);
  const version = /\d+\.\d+\.\d+/.exec(`${versionRun.stdout}\n${versionRun.stderr}`)?.[0];
  if (versionRun.exitCode !== 0 || version === undefined) {
    throw new VercelError('failed', `Could not read the version of ${path}.`, outputTail(versionRun));
  }
  if (compareVersions(version, MIN_VERCEL_VERSION) < 0) {
    throw new VercelError(
      'too-old',
      `Vercel CLI ${version} is too old: OxBell needs ${MIN_VERCEL_VERSION} or later for \`vercel comments\`. Update it with \`npm install -g vercel@latest\`.`,
    );
  }
  const whoami = await runVercel(checked, ['whoami']);
  if (whoami.exitCode !== 0) {
    if (!SIGNED_OUT.test(`${whoami.stdout}\n${whoami.stderr}`)) throw runFailure(whoami, '`vercel whoami`');
    throw new VercelError(
      'not-signed-in',
      'The Vercel CLI is not signed in. Run `vercel login`, then try again.',
      outputTail(whoami),
    );
  }
  return { ...checked, version };
}
