import { parseArgs } from 'node:util';
import { belloxHome } from '../artifacts/record.js';
import { NativeError } from './store.js';
import { sendIndependent, setupIndependent, type TurnRunner } from './sessions.js';

export const INDEPENDENT_HELP = `BellOx independent mode (Codex)

  bellox setup --independent [--project ID --path ABSOLUTE_PATH] [--json]
  bellox pm send --independent --project ID [--json] < message.txt

Setup creates or reuses OldBlue and, when requested, one PM per project.
Without a project it prepares OldBlue in its own BellOx workspace.
Send reads a message from stdin and resumes the project's saved native thread.
Records live under BELLOX_HOME_DIR (default ~/.bellox). Codex must be available.
No BellOx sign-in, server, daemon or Hub setup is needed. Concurrent commands
for the same session return busy; retry once the running command finishes.`;

export interface IndependentIO {
  home?: string;
  run?: TurnRunner;
  readStdin?: () => Promise<string>;
  print?: (text: string) => void;
  error?: (text: string) => void;
}

export const MAX_STDIN_BYTES = 1024 * 1024;

export async function readStdin(input: AsyncIterable<string | Buffer> = process.stdin): Promise<string> {
  if (input === process.stdin && process.stdin.isTTY) throw new NativeError('usage', 'Pipe a message to bellox pm send through stdin.');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of input) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_STDIN_BYTES) throw new NativeError('usage', 'The stdin message exceeds the 1 MiB limit.');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Called before argv logging, auth, shared guidance, or legacy command dispatch. */
export async function handleIndependentCommand(args: readonly string[], io: IndependentIO = {}): Promise<number> {
  const print = io.print ?? console.log;
  const error = io.error ?? console.error;
  const json = args.includes('--json');
  try {
    let parsed;
    try {
      parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
        independent: { type: 'boolean' }, project: { type: 'string' }, path: { type: 'string' },
        json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      } });
    } catch { throw new NativeError('usage', 'Invalid independent arguments. Run bellox setup --independent --help.'); }
    const { values, positionals, tokens } = parsed;
    const options = tokens.filter(token => token.kind === 'option').map(token => token.name);
    const setup = positionals.length === 1 && positionals[0] === 'setup';
    const send = positionals.length === 2 && positionals[0] === 'pm' && positionals[1] === 'send';
    if (!values.independent || new Set(options).size !== options.length || (!setup && !send)) {
      throw new NativeError('usage', 'Use bellox setup --independent or bellox pm send --independent.');
    }
    if (values.help) {
      print(json ? JSON.stringify({ help: INDEPENDENT_HELP }) : INDEPENDENT_HELP);
      return 0;
    }
    const home = io.home ?? belloxHome();
    if (setup) {
      const result = await setupIndependent({ home, projectId: values.project, path: values.path }, io.run);
      print(json ? JSON.stringify({ schemaVersion: 1, type: 'independent-setup', ...result })
        : [`${result.oldblue.created ? 'Created' : 'Reused'} OldBlue: ${result.oldblue.session.threadId}`,
          ...(result.pm ? [`${result.pm.created ? 'Created' : 'Reused'} PM ${result.pm.session.projectId}: ${result.pm.session.threadId}`] : [])].join('\n'));
    } else {
      if (!values.project || values.path !== undefined) throw new NativeError('usage', 'Use bellox pm send --independent --project ID [--json] with a message on stdin.');
      const prompt = await (io.readStdin ?? readStdin)();
      if (Buffer.byteLength(prompt, 'utf8') > MAX_STDIN_BYTES) throw new NativeError('usage', 'The stdin message exceeds the 1 MiB limit.');
      const result = await sendIndependent({ home, projectId: values.project, prompt }, io.run);
      print(json ? JSON.stringify({ schemaVersion: 1, type: 'independent-pm-turn', ...result }) : result.text);
    }
    return 0;
  } catch (cause) {
    const code = cause instanceof NativeError ? cause.code : 'failed';
    // Provider stderr can contain prompts or account data; the runner owns diagnostics.
    const message = cause instanceof NativeError ? cause.message : 'Independent command failed. Check Codex availability and the saved session before sending again.';
    (json ? print : error)(json ? JSON.stringify({ error: message, code }) : message);
    return code === 'usage' ? 2 : 1;
  }
}

export const NATIVE_SETUP_HELP = `BellOx setup

  bellox setup [--account EMAIL] [--json]
  bellox setup --independent [--project ID --path ABSOLUTE_PATH] [--json]
  bellox setup google-workspace

Plain setup uses your signed-in Google account, creates or reuses the BellOx
Drive folder and filled Hub, and creates or reuses the persistent OldBlue thread.
A saved Google account is never switched. Google and Codex keep their own sign-in.
No BellOx account, bundled server, daemon or second terminal is required.
--independent prepares native sessions only, without Google or a Hub.
Explicit integration and server/recovery setup options remain available.`;

export interface NativeSetupIO {
  home?: string;
  dependencies?: import('./setup.js').NativeSetupDependencies;
  print?: (text: string) => void;
  error?: (text: string) => void;
}

export async function handleNativeSetup(args: readonly string[], io: NativeSetupIO = {}): Promise<number> {
  const print = io.print ?? console.log;
  const error = io.error ?? console.error;
  const json = args.includes('--json');
  try {
    let parsed;
    try {
      parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
        account: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      } });
    } catch { throw new NativeError('usage', 'Invalid setup arguments. Run bellox setup --help.'); }
    const { values, positionals, tokens } = parsed;
    const options = tokens.filter(token => token.kind === 'option').map(token => token.name);
    const help = values.help || (positionals.length === 2 && positionals[1] === 'help');
    if (positionals[0] !== 'setup' || (positionals.length !== 1 && !(help && positionals.length === 2 && positionals[1] === 'help'))
      || new Set(options).size !== options.length) throw new NativeError('usage', 'Use bellox setup [--account EMAIL] [--json].');
    if (help) {
      print(json ? JSON.stringify({ help: NATIVE_SETUP_HELP }) : NATIVE_SETUP_HELP);
      return 0;
    }
    const { setupNative } = await import('./setup.js');
    const result = await setupNative({ home: io.home ?? belloxHome(), account: values.account }, io.dependencies);
    print(json ? JSON.stringify({ schemaVersion: 1, type: 'native-setup', ...result }) : [
      `Your BellOx Hub: ${result.hub.link}`,
      `Drive folder: https://drive.google.com/drive/folders/${encodeURIComponent(result.folder.folder.id)}`,
      `${result.oldblue.created ? 'Created' : 'Reused'} OldBlue: ${result.oldblue.session.threadId}`,
      'Comment on the Projects tab to give OldBlue work.',
    ].join('\n'));
    return 0;
  } catch (cause) {
    const code = cause instanceof NativeError ? cause.code : 'failed';
    const message = cause instanceof NativeError ? cause.message : 'Setup did not finish. Saved resources were kept. Check Google and Codex availability, then rerun bellox setup.';
    (json ? print : error)(json ? JSON.stringify({ error: message, code }) : message);
    return code === 'usage' ? 2 : 1;
  }
}
