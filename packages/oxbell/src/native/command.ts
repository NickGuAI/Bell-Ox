import { parseArgs } from 'node:util';
import { oxbellHome } from '../artifacts/record.js';
import { NativeError } from './store.js';
import { sendIndependent, setupIndependent, type TurnRunner } from './sessions.js';
import { MEMORY_SCHEDULE_SUMMARY } from './memorySchedule.js';

export const RETIRED_SETUP_ERROR = 'Service setup options --legacy, --server, --recovery-file and --link-account have been retired. Use oxbell setup for native setup.';

/** Classify option tokens, never their values or arguments after --. */
export function getSetupRoute(args: readonly string[]): 'native' | 'independent' | 'integration' | 'retired' {
  try {
    const { tokens } = parseArgs({ args: [...args.slice(1)], allowPositionals: true, strict: false, tokens: true,
      options: {
        ...Object.fromEntries(['account', 'credentials', 'provider', 'project', 'path', 'tracker', 'place']
          .map(name => [name, { type: 'string' as const }])),
        independent: { type: 'boolean' }, all: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
    });
    const options = tokens.filter(token => token.kind === 'option').map(token => token.name);
    if (options.some(name => ['legacy', 'server', 'recovery-file', 'link-account'].includes(name))) return 'retired';
    if (options.includes('independent')) return 'independent';
    const separator = tokens.find(token => token.kind === 'option-terminator')?.index ?? Infinity;
    if (tokens.some(token => token.kind === 'positional' && token.index < separator
      && ['google-workspace', 'github', 'ticktick'].includes(token.value))
      || options.some(name => ['all', 'tracker', 'place'].includes(name))) return 'integration';
  } catch { /* The native parser reports malformed arguments without loading the service entry. */ }
  return 'native';
}

export const INDEPENDENT_HELP = `OxBell native sessions (Codex or Claude Code)

  oxbell setup --independent [--provider codex|claude] [--project ID --path ABSOLUTE_PATH] [--json]
  oxbell pm send --project ID [--json] < message.txt

Setup creates or reuses OldBlue and, when requested, one PM per project.
Without a project it prepares OldBlue in its own OxBell workspace.
Send reads a message from stdin and resumes the project's saved native thread.
Records live under OXBELL_HOME_DIR (default ~/.oxbell). The saved engine is reused.
New OldBlue sessions use --provider codex|claude (default codex); sign in to
that CLI first. New PMs inherit OldBlue's engine unless explicitly selected.
Existing sessions keep their engine. Native roles run read-only; Claude Code
is separate from Cowork.
No OxBell sign-in, server, daemon or Hub setup is needed. Concurrent commands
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
  if (input === process.stdin && process.stdin.isTTY) throw new NativeError('usage', 'Pipe a message to oxbell pm send through stdin.');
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
    if (args[0] === 'setup' && getSetupRoute(args) === 'retired') throw new NativeError('usage', RETIRED_SETUP_ERROR);
    let parsed;
    try {
      parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
        independent: { type: 'boolean' }, project: { type: 'string' }, path: { type: 'string' }, provider: { type: 'string' },
        json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      } });
    } catch { throw new NativeError('usage', 'Invalid independent arguments. Run oxbell setup --independent --help.'); }
    const { values, positionals, tokens } = parsed;
    const options = tokens.filter(token => token.kind === 'option').map(token => token.name);
    const setup = positionals.length === 1 && positionals[0] === 'setup';
    const send = positionals.length === 2 && positionals[0] === 'pm' && positionals[1] === 'send';
    if ((setup && !values.independent) || new Set(options).size !== options.length || (!setup && !send)) {
      throw new NativeError('usage', 'Use oxbell setup --independent or oxbell pm send --project ID.');
    }
    if (values.help) {
      print(json ? JSON.stringify({ help: INDEPENDENT_HELP }) : INDEPENDENT_HELP);
      return 0;
    }
    const provider = parseProvider(values.provider);
    const home = io.home ?? oxbellHome();
    if (setup) {
      const input = { home, projectId: values.project, path: values.path, provider };
      const result = await setupIndependent(input, io.run);
      print(json ? JSON.stringify({ schemaVersion: 1, type: 'independent-setup', ...result })
        : [`${result.oldblue.created ? 'Created' : 'Reused'} OldBlue: ${result.oldblue.session.threadId}`,
          ...(result.pm ? [`${result.pm.created ? 'Created' : 'Reused'} PM ${result.pm.session.projectId}: ${result.pm.session.threadId}`] : [])].join('\n'));
    } else {
      if (!values.project || values.path !== undefined || values.provider !== undefined) throw new NativeError('usage', 'Use oxbell pm send --project ID [--json] with a message on stdin.');
      const prompt = await (io.readStdin ?? readStdin)();
      if (Buffer.byteLength(prompt, 'utf8') > MAX_STDIN_BYTES) throw new NativeError('usage', 'The stdin message exceeds the 1 MiB limit.');
      const result = await sendIndependent({ home, projectId: values.project, prompt }, io.run);
      print(json ? JSON.stringify({ schemaVersion: 1, type: 'independent-pm-turn', ...result }) : result.text);
    }
    return 0;
  } catch (cause) {
    const code = cause instanceof NativeError ? cause.code : 'failed';
    // Provider stderr can contain prompts or account data; the runner owns diagnostics.
    const message = cause instanceof NativeError ? cause.message : 'Independent command failed. Check the saved provider’s availability and the saved session before sending again.';
    (json ? print : error)(json ? JSON.stringify({ error: message, code }) : message);
    return code === 'usage' ? 2 : 1;
  }
}

export const NATIVE_SETUP_HELP = `OxBell setup

  oxbell setup [--account EMAIL] [--provider codex|claude] [--credentials FILE] [--json]
  oxbell setup --independent [--provider codex|claude] [--project ID --path ABSOLUTE_PATH] [--json]

In a terminal, setup guides engine selection, installation and sign-in, then
Google and the Hub, and offers optional UWA archive setup. Provider installation
and sign-in need your choice. Existing engine sign-in is reused. --json and
noninteractive setup keep their existing behavior without these prompts.
Plain setup installs Google's Workspace CLI if needed and completes its browser
sign-in here. It reuses your signed-in Google account, creates or reuses the OxBell
Drive folder and filled Hub, and creates or reuses the persistent OldBlue thread.
New Hubs get one OxBell setup comment on README to bind your Google identity.
For an older Hub, run oxbell access bind-owner explicitly once.
A saved Google account is never switched. Google and the chosen engine keep their
own sign-in. Omit --provider to reuse the saved engine. A new OldBlue then uses
Codex when it is on PATH, otherwise Claude Code; interactive setup lets you choose
and install either. Without a terminal, missing engines still stop setup first.
Setup schedules finite Hub checks once per minute through cron on Linux/macOS,
and the memory jobs: oxbell memory observe daily and oxbell memory reflect weekly.
If scheduling fails, setup prints the Hub link and repair steps and exits nonzero.
It writes cowork/oxbell.plugin.zip in the OxBell home for manual import and
approval in Cowork. Each connector send requires explicit consent and resumes
an existing session; the connector never creates sessions. Claude Code is not
Cowork. Native roles retain read-only capabilities; PMs choose installed worker engines,
review by risk and return concrete corrections to the original worker.
Codex thread names/history are registered; desktop visibility is unverified.
No OxBell account, bundled server, daemon or second terminal is required.
--independent prepares native sessions only, without Google or a Hub.
Optional --credentials supplies a Google OAuth client if Workspace needs one.
oxbell pm send resumes a native PM.`;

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
    if (args[0] === 'setup' && getSetupRoute(args) === 'retired') throw new NativeError('usage', RETIRED_SETUP_ERROR);
    let parsed;
    try {
      parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
        account: { type: 'string' }, provider: { type: 'string' }, credentials: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      } });
    } catch { throw new NativeError('usage', 'Invalid setup arguments. Run oxbell setup --help.'); }
    const { values, positionals, tokens } = parsed;
    const options = tokens.filter(token => token.kind === 'option').map(token => token.name);
    const help = values.help || (positionals.length === 2 && positionals[1] === 'help');
    if (positionals[0] !== 'setup' || (positionals.length !== 1 && !(help && positionals.length === 2 && positionals[1] === 'help'))
      || new Set(options).size !== options.length) throw new NativeError('usage', 'Use oxbell setup [--account EMAIL] [--provider codex|claude] [--credentials FILE] [--json].');
    if (help) {
      print(json ? JSON.stringify({ help: NATIVE_SETUP_HELP }) : NATIVE_SETUP_HELP);
      return 0;
    }
    let provider = parseProvider(values.provider);
    const home = io.home ?? oxbellHome();
    // Injected setup and machine callers must never acquire terminal prompts.
    const guidance = !json && io.dependencies === undefined && process.stdin.isTTY && process.stdout.isTTY
      ? await import('./guidedSetup.js') : undefined;
    if (guidance) {
      provider = await guidance.prepareGuidedSetup({ home, provider }, { notice: print });
      print('[2/3] Set up Google, your Hub, OldBlue and schedules');
    }
    const { setupNative } = await import('./setup.js');
    const result = await setupNative({ home, account: values.account, provider, credentials: values.credentials }, io.dependencies);
    print(json ? JSON.stringify({ schemaVersion: 1, type: 'native-setup', ...result }) : [
      `Your OxBell Hub: ${result.hub.link}`,
      `Drive folder: https://drive.google.com/drive/folders/${encodeURIComponent(result.folder.folder.id)}`,
      `${result.oldblue.created ? 'Created' : 'Reused'} OldBlue (${result.oldblue.session.provider === 'claude' ? 'Claude Code' : 'Codex'}): ${result.oldblue.session.threadId}`,
      ...(result.watch?.scheduled === false ? [] : ['Comment on the Projects tab to give OldBlue work.']),
      ...(result.memory?.scheduled ? [`Memory jobs scheduled: ${MEMORY_SCHEDULE_SUMMARY}.`] : []),
      ...(result.memory && 'off' in result.memory ? ['Memory jobs: off, because their schedule was removed. To turn them on, delete native/memory-schedule.json in the OxBell home and run oxbell setup again.'] : []),
      ...(result.cowork ? [`Cowork connector prepared at ${result.cowork.path}. Add it in Cowork and approve its requested access to connect.`] : []),
    ].join('\n'));
    const failures = [result.watch, result.memory].flatMap(step => step && 'error' in step ? [step.error] : []);
    if (!json) failures.forEach(failure => error(failure));
    if (guidance) {
      if (result.memory?.scheduled) await guidance.prepareGuidedMemory({ notice: print });
      await guidance.finishGuidedSetup(home, { notice: print });
      print(failures.length ? 'Setup needs the schedule repairs shown above. Your Hub and saved resources are ready.' : 'OxBell setup is complete. Use your Hub link above to get started.');
    }
    return failures.length ? 1 : 0;
  } catch (cause) {
    const code = cause instanceof NativeError ? cause.code : 'failed';
    const message = cause instanceof NativeError ? cause.message : 'Setup did not finish. Saved resources were kept. Check Google and the saved provider’s availability, then rerun oxbell setup.';
    (json ? print : error)(json ? JSON.stringify({ error: message, code }) : message);
    return code === 'usage' ? 2 : 1;
  }
}

function parseProvider(value: string | undefined): 'codex' | 'claude' | undefined {
  if (value === undefined || value === 'codex' || value === 'claude') return value;
  throw new NativeError('usage', '--provider must be codex or claude.');
}
