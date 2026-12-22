/**
 * OxBell's Workspace adapter uses gwscli for its normal operations. The
 * optional raw People profile read reuses an existing gog login because
 * gwscli's self-profile response omits guest verification metadata. Both
 * routes select/verify the saved Hub account; neither changes permissions.
 *
 * gwscli keeps one signed-in account per OS user and has no --account flag,
 * so the account is checked, not chosen: before its first call, an adapter
 * asks gwscli who is signed in (`people get_user_profile`) and runs nothing
 * when that is not the selected account. See docs/GOOGLE.md.
 */
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** The gwscli version this adapter was built and tested against. */
export const BUILT_AGAINST = 'gwscli 1.0.24.1047115588 (npm launcher @googleworkspace/gwscli 1.0.0)';

/** Every gwscli command OxBell runs. Signing in for exactly these grants what OxBell needs. */
export const OXBELL_COMMANDS = [
  'people get_user_profile',
  'drive search_files',
  'drive get_file_metadata',
  'drive get_file_permissions',
  'drive create_file',
  'drive download_file_content',
  'drive copy_file',
  'drive trash_file',
  'drive read_file_content',
  'drive add_comment_reply',
  'docs read_doc',
  'docs update_doc',
  'sheets get_values',
  'sheets update_values',
] as const;

/** The one sign-in OxBell asks for, run by the user in their own terminal. */
export const SIGN_IN = `gwscli auth login ${OXBELL_COMMANDS.map((command) => `"${command}"`).join(' ')}`;

export type GoogleErrorKind =
  | 'no-account' // OxBell has no selected Google account; nothing ran
  | 'not-installed' // gwscli is not on PATH, or the given path does not exist
  | 'not-signed-in' // gwscli has no valid sign-in for this command
  | 'wrong-account' // gwscli is signed in, but not as the selected account
  | 'no-access' // Google refused access to the item
  | 'rate-limited' // a rate limit was reached; try again later
  | 'not-found' // the item does not exist, or this account cannot see it
  | 'needs-approval' // gwscli asked for a confirmation; OxBell never answers one
  | 'failed'; // anything else, with gwscli's own message

export interface GoogleError {
  kind: GoogleErrorKind;
  /** What went wrong, with gwscli's own message when there is one. */
  message: string;
  /** What the user can do next. */
  hint: string;
}

export type GoogleResult<T> = { ok: true; value: T } | { ok: false; error: GoogleError };
export type GoogleFailure = { ok: false; error: GoogleError };

const HINTS: Record<GoogleErrorKind, string> = {
  'no-account': 'Choose the Google account OxBell should use, then try again.',
  'not-installed': 'Install Google\'s official Workspace CLI: npm install -g @googleworkspace/gwscli (see https://developers.google.com/workspace/guides/workspace-cli).',
  'not-signed-in': `Sign in once, in your own terminal: ${SIGN_IN}`,
  'wrong-account': 'Run gwscli auth logout, then sign in again as the account OxBell uses.',
  'no-access': 'Ask the owner for access, or use an item this account can open.',
  'rate-limited': 'Google is limiting requests. Wait a minute, then try again.',
  'not-found': 'Check the ID. The item may be deleted, in the trash, or not shared with this account.',
  'needs-approval': 'Google asked for a confirmation. Run the same gwscli command yourself to approve it.',
  'failed': `Check that gwscli is up to date. OxBell was built against ${BUILT_AGAINST}.`,
};

export function fail(kind: GoogleErrorKind, message: string): GoogleFailure {
  return { ok: false, error: { kind, message, hint: HINTS[kind] } };
}

// gwscli exits 1 for every failure and prints "Error: ..." on stderr, so the
// kind is read from the text. The first two patterns are gwscli's own messages;
// the rest are Google API status names and HTTP codes. Order matters: Drive
// reports rate limits with HTTP 403.
const PATTERNS: ReadonlyArray<readonly [GoogleErrorKind, RegExp]> = [
  ['not-signed-in', /no valid cached token|failed to obtain token|gwscli auth login|refresh token is not set|invalid_grant|UNAUTHENTICATED|\b401\b/i],
  ['needs-approval', /confirmation (?:input|choice)/i],
  ['rate-limited', /RESOURCE_EXHAUSTED|rate ?limit|dailyLimitExceeded|too many requests|\b429\b/i],
  ['no-access', /PERMISSION_DENIED|insufficient\w*permissions?|does not have (?:sufficient )?permission|forbidden|\b403\b/i],
  ['not-found', /NOT_FOUND|not found|\b404\b/i],
];

export function classify(output: string): GoogleErrorKind {
  return PATTERNS.find(([, pattern]) => pattern.test(output))?.[0] ?? 'failed';
}

function firstError(stderr: string, stdout: string): string | undefined {
  const lines = `${stderr}\n${stdout}`.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return (lines.find((line) => line.startsWith('Error:')) ?? lines[0])?.replace(/^Error:\s*/, '').slice(0, 500);
}

// Windows names it Path; a copied environment can hold both spellings, and an
// explicit PATH is the caller's choice.
function pathOf(env: NodeJS.ProcessEnv): string {
  return env.PATH ?? Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? '';
}

function isExecutableFile(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Finds gwscli on PATH. On Windows, npm installs a gwscli.cmd shim that Node
 * cannot run without a shell; OxBell runs the launcher behind it with Node
 * instead, so no argument ever passes through a shell.
 */
export function findGwscli(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const dir of pathOf(env).split(delimiter).filter(Boolean)) {
    if (process.platform !== 'win32') {
      if (isExecutableFile(join(dir, 'gwscli'))) return join(dir, 'gwscli');
      continue;
    }
    if (existsSync(join(dir, 'gwscli.exe'))) return join(dir, 'gwscli.exe');
    const launcher = join(dir, 'node_modules', '@googleworkspace', 'gwscli', 'bin', 'gwscli.js');
    if (existsSync(join(dir, 'gwscli.cmd')) && existsSync(launcher)) return launcher;
  }
  return undefined;
}

export type FlagValue = string | number | boolean | readonly string[] | undefined;

/** `--name=value` keeps a value that starts with "-" from being read as a flag. */
export function toArgs(service: string, tool: string, flags: Record<string, FlagValue>): string[] {
  const args = [service, tool];
  for (const [name, value] of Object.entries(flags)) {
    if (value === undefined || value === false) continue;
    if (value === true) args.push(`--${name}`);
    else if (typeof value === 'string' || typeof value === 'number') args.push(`--${name}=${value}`);
    else for (const item of value) args.push(`--${name}=${item}`);
  }
  return args;
}

/**
 * The program and arguments that start gwscli at `file`: npm's Windows
 * launcher runs with Node, so no shell reads the arguments. Setup starts the
 * sign-in with it.
 */
export function gwscliCommand(file: string, args: readonly string[]): [string, string[]] {
  return /\.[cm]?js$/i.test(file) ? [process.execPath, [file, ...args]] : [file, [...args]];
}

interface Exit { code: number | null; stdout: string; stderr: string; spawnError?: NodeJS.ErrnoException; timedOut?: boolean }

function run(file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Exit> {
  const [command, argv] = gwscliCommand(file, args);
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timer: NodeJS.Timeout | undefined;
    const settle = (exit: Omit<Exit, 'stdout' | 'stderr'>) => {
      clearTimeout(timer);
      resolve({ ...exit, stdout, stderr });
    };
    try {
      // stdin is closed, so a confirmation prompt fails at once instead of waiting.
      const child = spawn(command, argv, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
      child.on('error', (spawnError) => settle({ code: null, spawnError }));
      child.on('close', (code) => settle({ code }));
      // Settle at the limit: on Windows a stopped launcher can leave gwscli holding the pipes.
      timer = setTimeout(() => {
        child.kill();
        settle({ code: null, timedOut: true });
      }, timeoutMs);
    } catch (error) {
      settle({ code: null, spawnError: error as NodeJS.ErrnoException });
    }
  });
}

export interface GwscliOptions {
  /** The Google account OxBell is bound to. Nothing runs without it. */
  account: string | undefined;
  /** Path to gwscli. Found on PATH when left out. */
  executable?: string;
  env?: NodeJS.ProcessEnv;
  /** Time limit for one call, in milliseconds. */
  timeoutMs?: number;
}

export interface Gwscli {
  /** The selected account. */
  readonly account: string | undefined;
  /** Optional trusted People API transport under existing scopes only. Must
   * request personFields=emailAddresses, sources=READ_SOURCE_TYPE_PROFILE and
   * return Google's unflattened resourceName/emailAddresses/metadata. The
   * current gwscli self-profile command does not expose this capability; the
   * default adapter uses an already-authorized gog raw People API route when
   * available. It never installs, signs in or adds scopes for that route. */
  readPersonProfile?(resourceName: string): Promise<GoogleResult<unknown>>;
  /** Runs `gwscli <service> <tool> --flag=value...` as the selected account and parses its JSON output. */
  call(service: string, tool: string, flags?: Record<string, FlagValue>, timeoutMs?: number): Promise<GoogleResult<unknown>>;
}

/** Who gwscli is signed in as. */
export interface Profile {
  emailAddress: string;
  /** The display name, when Google gives one. */
  name?: string;
}

function locate(options: Omit<GwscliOptions, 'account'>, env: NodeJS.ProcessEnv): GoogleResult<string> {
  const file = options.executable ?? findGwscli(env);
  if (!file) return fail('not-installed', 'gwscli was not found on PATH.');
  if (!existsSync(file)) return fail('not-installed', `gwscli was not found at ${file}.`);
  return { ok: true, value: file };
}

async function invoke(file: string, env: NodeJS.ProcessEnv, service: string, tool: string, flags: Record<string, FlagValue>, timeoutMs: number): Promise<GoogleResult<unknown>> {
  const exit = await run(file, toArgs(service, tool, flags), env, timeoutMs);
  if (exit.spawnError?.code === 'ENOENT') return fail('not-installed', `gwscli was not found at ${file}.`);
  if (exit.spawnError) return fail('failed', `gwscli could not start: ${exit.spawnError.message}`);
  if (exit.timedOut) return fail('failed', `gwscli ${service} ${tool} did not finish in time.`);
  if (exit.code !== 0) {
    const output = `${exit.stderr}\n${exit.stdout}`;
    return fail(classify(output), firstError(exit.stderr, exit.stdout) ?? `gwscli exited with code ${exit.code}.`);
  }
  const text = exit.stdout.trim();
  if (!text) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return fail('failed', `gwscli ${service} ${tool} printed output that is not JSON.`);
  }
}

/**
 * Asks gwscli who is signed in (`people get_user_profile`), without comparing
 * it to a selected account. Setup uses it to check the sign-in itself.
 */
export async function signedInProfile(options: Omit<GwscliOptions, 'account'> = {}): Promise<GoogleResult<Profile>> {
  const env = options.env ?? process.env;
  const file = locate(options, env);
  if (!file.ok) return file;
  const profile = await invoke(file.value, env, 'people', 'get_user_profile', {}, options.timeoutMs ?? 120_000);
  if (!profile.ok) return profile;
  const { emailAddress, name } = (profile.value ?? {}) as { emailAddress?: unknown; name?: unknown };
  if (typeof emailAddress !== 'string' || !emailAddress) return fail('failed', 'gwscli did not report which Google account is signed in.');
  return { ok: true, value: { emailAddress, ...(typeof name === 'string' && name ? { name } : {}) } };
}

/**
 * One adapter per command or job: it checks the signed-in account once, at
 * its first call, and trusts that check for its lifetime.
 */
export function createGwscli(options: GwscliOptions): Gwscli {
  const env = options.env ?? process.env;
  const account = options.account?.trim() || undefined;
  let verified: Promise<GoogleResult<Profile>> | undefined;

  async function verify(file: string): Promise<GoogleResult<Profile>> {
    const profile = await signedInProfile({ ...options, executable: file, env });
    if (!profile.ok) return profile;
    const email = profile.value.emailAddress;
    if (email.toLowerCase() !== account?.toLowerCase()) {
      return fail('wrong-account', `gwscli is signed in as ${email}, but OxBell uses ${account}.`);
    }
    return profile;
  }

  return {
    account,
    async readPersonProfile(resourceName) {
      const unavailable = (): GoogleFailure => ({ ok: false, error: { kind: 'no-access',
        message: 'A trusted Google People profile is unavailable under the existing account scopes.',
        hint: 'Owner access remains enabled. No permissions or sign-in settings were changed.' } });
      if (!account || !/^people\/[0-9]+$/.test(resourceName)) return unavailable();
      const file = locate(options, env);
      if (!file.ok) return unavailable();
      // Reconfirm the same Hub account before the optional existing route.
      const check = await verify(file.value);
      if (!check.ok) return unavailable();
      // gog's raw method preserves provenance that gwscli's self-profile
      // command strips. Use only an existing login, never auth/login/setup.
      const response = await run('gog', ['--account', account, '--no-input', 'api', 'call',
        'people', 'v1', 'people.people.get', '--params', JSON.stringify({ resourceName,
          personFields: 'emailAddresses', sources: ['READ_SOURCE_TYPE_PROFILE'] }), '--json'], env, 8000);
      if (response.code !== 0 || response.spawnError || response.timedOut) return unavailable();
      try { return { ok: true, value: JSON.parse(response.stdout.trim()) as unknown }; }
      catch { return unavailable(); }
    },
    async call(service, tool, flags = {}, timeoutMs) {
      if (!account) return fail('no-account', 'No Google account is selected for OxBell, so nothing was run.');
      const file = locate(options, env);
      if (!file.ok) return file;
      verified ??= verify(file.value);
      const check = await verified;
      if (!check.ok) {
        verified = undefined; // check again next time, after the user fixes it
        return check;
      }
      return invoke(file.value, env, service, tool, flags, timeoutMs ?? options.timeoutMs ?? 120_000);
    },
  };
}
