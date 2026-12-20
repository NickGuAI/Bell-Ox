import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';
import { belloxHome } from '../artifacts/record.js';
import { createGwscli, type Gwscli } from '../google/gwscli.js';
import { readGoogleSelection, type FolderStore, type GoogleSelection } from '../google/managedFolder.js';
import { CredentialError, createCredentialStore, validateCredentialName } from './store.js';

export const CREDENTIALS_HELP = `bellox credentials - encrypted values in your private Google Sheet

Usage:
  bellox credentials add <name> [--json]
  bellox credentials remove <name> [--json]
  bellox credentials list [--json]
  bellox credentials run [--json] --env VAR=<name> [--env VAR=<name> ...] -- <command> [args...]

add reads standard input, or a hidden prompt in a terminal. Never put a value
in an argument. run supplies values only in the child's environment, inherits
child input/output, and returns its exit status. Child output passes through
unchanged; --json prints one status object after the child finishes.
Names are public metadata; do not use a secret as a name. See docs/CREDENTIALS.md.`;

class CommandError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const usage = () => new CommandError('usage', 'Invalid credentials arguments. Run: bellox credentials --help');
const inputError = () => new CommandError('input', 'Cannot read a credential value. Supply at most 8192 bytes through standard input or the hidden prompt.');
type Input = Readable & { isTTY?: boolean; isRaw?: boolean; setRawMode?: (mode: boolean) => unknown };
const MAX_INPUT = 8192;

/** No echo in a terminal; one trailing line ending is removed from piped input. */
export async function readCredentialInput(input: Input = process.stdin, prompt: (text: string) => void = (text) => { process.stderr.write(text); }): Promise<string> {
  if (!input.isTTY) {
    try {
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of input) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        length += bytes.length;
        if (length > MAX_INPUT + 2) throw inputError();
        chunks.push(bytes);
      }
      const value = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
      if (Buffer.byteLength(value) > MAX_INPUT) throw inputError();
      return value;
    } catch { throw inputError(); }
  }
  if (!input.setRawMode) throw inputError();
  return new Promise((resolve, reject) => {
    const previousRaw = input.isRaw === true;
    const wasFlowing = input.readableFlowing === true;
    const decoder = new StringDecoder('utf8');
    let value = '';
    let done = false;
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      input.off('data', data);
      input.off('error', failed);
      input.off('end', failed);
      try { input.setRawMode?.(previousRaw); } catch { error = inputError(); }
      if (!wasFlowing) input.pause();
      if (error) reject(error); else resolve(value);
    };
    const failed = () => finish(inputError());
    const data = (chunk: Buffer | string) => {
      for (const char of typeof chunk === 'string' ? chunk : decoder.write(chunk)) {
        if (char === '\r' || char === '\n') { finish(); return; }
        if (char === '\u0003' || char === '\u0004' || char === '\u001b') { failed(); return; }
        if (char === '\b' || char === '\u007f') value = [...value].slice(0, -1).join('');
        else if (char >= ' ') value += char;
        else { failed(); return; }
        if (Buffer.byteLength(value) > MAX_INPUT) { failed(); return; }
      }
    };
    try {
      input.setRawMode?.(true);
      prompt('Credential value (hidden): ');
      input.on('data', data).once('error', failed).once('end', failed);
      input.resume();
    } catch { failed(); }
  });
}

export interface CredentialsCommandIO {
  /** Explicit dependencies for embedded callers; the CLI reads the shared Google selection. */
  gwscli?: Gwscli;
  folderStore?: FolderStore;
  createGwscli?: typeof createGwscli;
  home?: string;
  env?: NodeJS.ProcessEnv;
  print?: (text: string) => void;
  error?: (text: string) => void;
  stdin?: () => Promise<string>;
}

// Adapted from HappyHerd's credentials command: explicit separator, mappings and signal forwarding.
function parseRun(args: readonly string[]) {
  const separator = args.indexOf('--');
  const command = args[separator + 1];
  if (separator < 0 || !command) throw usage();
  const mappings = new Map<string, string>();
  const variables = new Set<string>();
  let json = false;
  for (let index = 0; index < separator; index += 1) {
    if (args[index] === '--json' && !json) { json = true; continue; }
    if (args[index] !== '--env') throw usage();
    const pair = args[++index];
    if (!pair || index >= separator) throw usage();
    const equals = pair.indexOf('=');
    const variable = pair.slice(0, equals);
    const reference = pair.slice(equals + 1);
    if (equals < 1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable) || !reference) throw usage();
    const key = process.platform === 'win32' ? variable.toUpperCase() : variable;
    if (variables.has(key)) throw usage();
    variables.add(key);
    mappings.set(variable, reference);
  }
  if (!mappings.size) throw usage();
  return { mappings, command, args: args.slice(separator + 2) };
}

function run(command: string, args: readonly string[], base: NodeJS.ProcessEnv, values: Record<string, string>): Promise<number> {
  const env = { ...base };
  if (process.platform === 'win32') {
    const injected = new Set(Object.keys(values).map((key) => key.toUpperCase()));
    for (const key of Object.keys(env)) if (injected.has(key.toUpperCase())) delete env[key];
  }
  const childEnv = { ...env, ...values };
  return new Promise((resolve, reject) => {
    const failed = () => reject(new CommandError('run', 'Could not start the credential command.'));
    try {
      const child = spawn(command, [...args], { env: childEnv, stdio: 'inherit', shell: false, windowsHide: true });
      const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
      const forwards = signals.map((signal) => {
        const listener = () => { child.kill(signal); };
        process.on(signal, listener);
        return { signal, listener };
      });
      const cleanup = () => forwards.forEach(({ signal, listener }) => process.removeListener(signal, listener));
      child.once('error', () => { cleanup(); failed(); });
      child.once('close', (code, signal) => {
        cleanup();
        resolve(code ?? (signal ? 128 + constants.signals[signal] : 1));
      });
    } catch { failed(); }
  });
}

/** BellOx never prints values; child output is inherited. */
export async function handleCredentialsCommand(args: readonly string[], io: CredentialsCommandIO = {}): Promise<number> {
  const print = io.print ?? ((text: string) => console.log(text));
  const error = io.error ?? ((text: string) => console.error(text));
  const separator = args.indexOf('--');
  const json = (separator < 0 ? args : args.slice(0, separator)).includes('--json');
  try {
    const [action, ...rest] = args;
    if (action === undefined || ['help', '--help', '-h'].includes(action)) {
      if (rest.length) throw usage();
      print(CREDENTIALS_HELP);
      return 0;
    }
    if (!['add', 'remove', 'list', 'run'].includes(action)) throw usage();
    const execution = action === 'run' ? parseRun(rest) : undefined;
    const positionals = rest.filter((item) => item !== '--json');
    const [name = ''] = positionals;
    if (!execution && (rest.filter((item) => item === '--json').length > 1
      || positionals.length !== (action === 'list' ? 0 : 1)
      || positionals.some((item) => item.startsWith('-')))) throw usage();
    const env = io.env ?? process.env;
    const home = io.home ?? belloxHome(env);
    const setupMessage = 'Google account and managed-folder setup are required. Run bellox setup google-workspace, then: bellox context-folder ensure --account EMAIL';
    const damagedSelection = () => new CommandError('failed', 'The saved Google selection could not be read or is damaged. Repair the Google selection record in the BellOx home, then run: bellox context-folder ensure --account EMAIL');
    let { gwscli, folderStore } = io;
    let selectedFolder: GoogleSelection['folder'] | undefined;
    if (!gwscli && !folderStore) {
      const selection = await readGoogleSelection(home);
      if (!selection.ok) {
        if (selection.error.kind === 'not-set-up') throw new CommandError('setup-required', setupMessage);
        // The reader's raw error can include record contents or local paths.
        throw damagedSelection();
      }
      if (!selection.value.account.trim() || !selection.value.folder.id.trim()) throw damagedSelection();
      gwscli = (io.createGwscli ?? createGwscli)({ account: selection.value.account, env });
      folderStore = selection.value.store;
      selectedFolder = selection.value.folder;
    }
    if (!gwscli?.account?.trim() || !folderStore) throw new CommandError('setup-required', setupMessage);
    const store = createCredentialStore({ gwscli, folderStore, selectedFolder, keyPath: join(home, 'credentials.key') });
    if (execution) {
      const exitCode = await store.withValues(execution.mappings, (values) => run(execution.command, execution.args, env, values));
      if (json) print(JSON.stringify({ exitCode }));
      return exitCode;
    }
    if (action === 'list') {
      const names = await store.list();
      print(json ? JSON.stringify({ names }) : names.join('\n') || 'No saved credentials.');
    } else if (action === 'add') {
      validateCredentialName(name);
      const value = io.stdin ? await io.stdin() : await readCredentialInput();
      if (Buffer.byteLength(value) > MAX_INPUT) throw inputError();
      await store.add(name, value);
      print(json ? JSON.stringify({ added: true }) : 'Credential added.');
    } else {
      await store.remove(name);
      print(json ? JSON.stringify({ removed: true }) : 'Credential removed.');
    }
    return 0;
  } catch (caught) {
    const safe = caught instanceof CredentialError || caught instanceof CommandError;
    const code = safe ? caught.code : 'failed';
    const message = safe ? caught.message : 'The credentials operation failed.';
    if (json) print(JSON.stringify({ error: message, code }));
    else error(`Error: ${message}`);
    return code === 'usage' ? 2 : 1;
  }
}
