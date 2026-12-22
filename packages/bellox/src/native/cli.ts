import { readFileSync } from 'node:fs';

/**
 * The one entry of the `bellox` command. Every command runs in the native
 * module graph: BellOx carries no HappyHerd runtime, daemon or sync server.
 * Each command group is imported only when it runs, so help, version and a
 * data command never load a provider or Google code they do not use.
 */
export const ROOT_HELP = `BellOx - persistent agents in your own tools

Usage:
  bellox setup [--account EMAIL] [--provider codex|claude] [--credentials FILE] [--json]
  bellox <command> --help
  bellox --version

Default journey:
  setup -> Google sign-in -> Drive folder + Hub -> OldBlue -> scheduled Hub checks
  Projects comment -> OldBlue -> project tab + PM -> replies in the same thread

Plain setup installs Google's Workspace CLI if needed, runs or reuses its sign-in,
creates or reuses your Hub and OldBlue, and installs a once-per-minute cron check
and the daily and weekly memory jobs.
It needs Linux/macOS with cron and a signed-in Codex or Claude Code CLI. No BellOx
account, bundled server, daemon or second terminal is required. Existing Google
accounts and session engines are never switched by setup.

Native commands:
  bellox setup --independent [--provider codex|claude] [--project ID --path ABSOLUTE_PATH]
                           Prepare sessions only, without Google, Hub or schedule
  bellox oldblue status    Show the saved OldBlue (show is an alias)
  bellox pm list          List saved native project managers
  bellox pm show ID       Show a saved native PM
  bellox pm send --project ID [--json] < message.txt
                           Resume that PM; read up to 1 MiB from stdin
  bellox hub watch        Install the minute-by-minute Hub check
  bellox hub watch --once  Process allowed comments and queued memory backups now
  bellox worker           Start, deliver a result to its PM, then explicitly accept
                           --via codex|claude: direct, read-only workers
                           --via happyherd: your installed HappyHerd; --provider on start
                           --via ssh: opted-in remote Codex/Claude Code agent; --target ID
  bellox cowork serve     Local connector started by Cowork after approval

Provider and consent limits:
  A new OldBlue uses Codex when available on PATH, otherwise Claude Code.
  Choose explicitly with --provider codex or --provider claude.
  Saved sessions keep their engine; new PMs inherit OldBlue's unless selected.
  Native roles and direct workers retain read-only capabilities. PMs choose
  installed engines for scoped tasks, review and same-worker corrections.
  The authenticated owner and verified chip-granted guests may trigger work.
  Setup writes cowork/bellox.plugin.zip in the BellOx home for manual import and
  approval in Cowork. Every send needs explicit consent and resumes a saved
  session; the connector never creates sessions. Claude Code is not Cowork.
  Codex thread names/history are registered; desktop visibility is unverified.
  Same-session concurrent commands return busy; retry after the active turn ends.

Data commands (each command has its own setup and access requirements):
  bellox drive            Show or create the BellOx Google Drive folder
  bellox hub              Show or ensure the Hub; use hub watch for native comments
  bellox access           Show Hub authors; sync refreshes access without editing it
  bellox access bind-owner Bind Google owner identity for an existing Hub
  bellox artifact         Publish Vercel previews and read their comments
  bellox memory           Read and maintain OldBlue/PM role memory
  bellox backup           Back up, archive, list and restore; now drains the queue
  bellox credentials      Manage encrypted Google Sheet credentials
  bellox archive          Search/contribute to an archive; public reads separately

Local records use BELLOX_HOME_DIR (default ~/.bellox).
`;

const RETIRED_SERVER = 'Bundled server startup and service setup options have been retired. Use bellox setup for native setup.';
const REMOVED_INTEGRATIONS = 'bellox setup google-workspace, github and ticktick, --all, --tracker and --place were removed with the HappyHerd runtime. Run bellox setup: it signs in to Google, with --account and --credentials, and makes your Hub.';
const UNKNOWN = 'Unknown command. Run bellox --help for supported commands.';

const COMMANDER_HELP = `bellox commander list [--json]

Prints the roster of BellOx roles, one entry per role folder with a COMMANDER.md
under the BellOx home, as JSON. The memory skills use this roster.
It reads local files only.`;

export interface CliIO {
  print?: (text: string) => void;
  error?: (text: string) => void;
}

function version(): string {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
  return manifest.version;
}

async function commander(args: readonly string[], print: (text: string) => void, error: (text: string) => void): Promise<number> {
  const [action, ...rest] = args;
  if (action === undefined || ['help', '--help', '-h'].includes(action) || rest.some(arg => arg === '--help' || arg === '-h')) {
    print(COMMANDER_HELP);
    return 0;
  }
  if (action !== 'list' || rest.some(arg => arg !== '--json')) {
    error(UNKNOWN);
    return 2;
  }
  const [{ listRoster }, { belloxHome }] = await Promise.all([import('../memory/roster.js'), import('../artifacts/record.js')]);
  print(JSON.stringify(await listRoster(belloxHome()), null, 2));
  return 0;
}

/** Data commands that read or write BellOx's Google records. Errors print without their stack. */
async function data(args: readonly string[], error: (text: string) => void): Promise<number> {
  const options = args.slice(1);
  try {
    if (args[0] === 'access') return await (await import('../commands/access.js')).handleAccessCommand(options);
    if (args[0] === 'hub') return await (await import('../commands/hub.js')).handleHubCommand(options);
    await (await import('../commands/drive.js')).handleDriveCommand(options);
    return Number(process.exitCode ?? 0);
  } catch (cause) {
    error(`Error: ${cause instanceof Error ? cause.message : 'Unknown error'}`);
    return 1;
  }
}

/** Run one `bellox` command line (without the executable) and return its exit status. */
export async function main(argv: readonly string[], io: CliIO = {}): Promise<number> {
  const print = io.print ?? ((text: string) => console.log(text));
  const error = io.error ?? ((text: string) => console.error(text));
  const args = argv.length > 0 ? [...argv] : ['setup'];
  const command = args[0] ?? 'setup';

  if (args.length === 1 && (command === '--version' || command === '-v')) {
    print(`bellox version: ${version()}`);
    return 0;
  }
  if (args.length === 1 && ['--help', '-h', 'help'].includes(command)) {
    print(ROOT_HELP);
    return 0;
  }
  if (command === 'server' || /^--(?:legacy|server|recovery-file|link-account)(?:=|$)/.test(command)) {
    if (args.includes('--json')) print(JSON.stringify({ error: RETIRED_SERVER, code: 'usage' }));
    else error(RETIRED_SERVER);
    return 2;
  }
  if (command === 'setup') {
    const { getSetupRoute, handleIndependentCommand, handleNativeSetup } = await import('./command.js');
    const route = getSetupRoute(args);
    if (route === 'integration') {
      if (args.includes('--json')) print(JSON.stringify({ error: REMOVED_INTEGRATIONS, code: 'usage' }));
      else error(REMOVED_INTEGRATIONS);
      return 2;
    }
    return route === 'independent' ? handleIndependentCommand(args) : handleNativeSetup(args);
  }
  if (command === 'pm' && args[1] === 'send') {
    const { handleIndependentCommand } = await import('./command.js');
    return handleIndependentCommand(args);
  }
  const { handleStandaloneCommand } = await import('./roleCommandsRouter.js');
  const standalone = await handleStandaloneCommand(args);
  if (standalone !== undefined) return standalone;
  if (command === 'drive' || command === 'hub' || command === 'access') return data(args, error);
  if (command === 'commander') return commander(args.slice(1), print, error);
  error(UNKNOWN);
  return 2;
}
