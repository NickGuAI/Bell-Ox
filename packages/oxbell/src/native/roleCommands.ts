import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { oxbellHome } from '../artifacts/record.js';
import { rolePaths } from '../memory/roles.js';
import { selectNativeProvider } from './claudeProvider.js';
import { nativeMemoryRoleId } from './roleMemory.js';
import { NativeError, readSession, sessionPath, validateProjectId, type NativeSession } from './store.js';

export const NATIVE_ROLE_HELP = `OxBell saved native roles

  oxbell oldblue status [--json]
  oxbell oldblue show [--json]
  oxbell pm list [--json]
  oxbell pm show PROJECT_ID [--json]

These commands read saved native records in the selected OXBELL_HOME_DIR
(default ~/.oxbell). Saved means recorded, not currently running. They never
start a provider or daemon, inspect conversations, or change files.
Plain setup prepares OldBlue. Project setup creates each project's native PM:
  oxbell setup --independent --project ID --path ABSOLUTE_PATH

Explicit legacy capabilities remain available:
  oxbell oldblue ensure [--fresh] [--json]
  oxbell pm list --legacy [--json]
  oxbell pm show PROJECT_ID --legacy [--json]
  oxbell pm create --project ID --path ABSOLUTE_PATH [--provider codex|claude]
  oxbell pm remove PROJECT_ID
Legacy PM create/remove and OldBlue ensure use the existing service runtime.
ensure reuses or creates and starts the account's legacy OldBlue; it exits 1
while no coding agent is ready. --fresh stops and archives that machine's
legacy OldBlue, preserves its history, and starts a new conversation. Run it
on the owning machine. Native status/show never invokes ensure.`;

/** Full argv, shared by the launcher and the source CLI. */
export function isNativeRoleCommand(args: readonly string[]): boolean {
  const [role, action] = args;
  const help = action === undefined || ['help', '--help', '-h'].includes(action);
  if (role === 'oldblue') return help || action === 'status' || action === 'show';
  // Only a real option may opt into legacy; a positional ID named --legacy
  // after the option terminator must not change the selected runtime.
  const end = args.indexOf('--');
  const legacy = (end < 0 ? args : args.slice(0, end)).includes('--legacy');
  return role === 'pm' && !legacy && (help || action === 'list' || action === 'show');
}

async function regular(path: string, directory = false): Promise<boolean> {
  try {
    const info = await lstat(path);
    if (directory ? !info.isDirectory() : !info.isFile()) {
      throw new NativeError('unsafe-path', 'Native role queries require real directories and regular session files. Saved state was kept unchanged.');
    }
    return true;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw cause;
  }
}

/** Reads only the selected record; never searches workspaces or provider homes. */
export async function readNativeRole(home: string, projectId?: string): Promise<NativeSession | undefined> {
  const file = sessionPath(home, projectId);
  if (!await regular(join(home, 'native'), true) || !await regular(file)) return undefined;
  const saved = await readSession(home, projectId);
  if (saved) selectNativeProvider(undefined, saved as NativeSession & { provider?: unknown });
  return saved;
}

export async function listNativeProjectManagers(home: string): Promise<NativeSession[]> {
  const folder = join(home, 'native');
  if (!await regular(folder, true)) return [];
  const ids = (await readdir(folder)).filter(name => name.startsWith('pm-') && name.endsWith('.json'))
    .map(name => name.slice(3, -5)).sort();
  const sessions: NativeSession[] = [];
  for (const id of ids) {
    validateProjectId(id);
    const session = await readNativeRole(home, id);
    if (session) sessions.push(session);
  }
  return sessions;
}

function describe(home: string, session: NativeSession) {
  const memoryRoleId = nativeMemoryRoleId(session.role === 'pm' ? session.projectId! : undefined);
  // Project only the public record fields; future stored prompts or provider
  // metadata must never accidentally become query output.
  return {
    schemaVersion: 1, mode: 'native', role: session.role,
    id: session.projectId ?? 'oldblue', projectId: session.projectId,
    path: session.path, threadId: session.threadId,
    provider: selectNativeProvider(undefined, session as NativeSession & { provider?: unknown }),
    status: 'saved', createdAt: session.createdAt, updatedAt: session.updatedAt,
    memoryRoleId, memoryPaths: rolePaths(home, memoryRoleId),
  };
}

export interface NativeRoleCommandIO {
  home?: string;
  print?: (text: string) => void;
  error?: (text: string) => void;
}

export async function handleNativeRoleCommand(args: readonly string[], io: NativeRoleCommandIO = {}): Promise<number> {
  const print = io.print ?? console.log;
  const error = io.error ?? console.error;
  const json = args.includes('--json');
  try {
    let parsed;
    try {
      parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
        json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      } });
    } catch { throw new NativeError('usage', 'Invalid native role arguments. Run oxbell oldblue --help or oxbell pm --help.'); }
    const { positionals, values, tokens } = parsed;
    const [role, action, id] = positionals;
    const options = tokens.filter(token => token.kind === 'option').map(token => token.name);
    if (new Set(options).size !== options.length || !['oldblue', 'pm'].includes(role ?? '')) {
      throw new NativeError('usage', 'Use oxbell oldblue status/show or oxbell pm list/show.');
    }
    const help = action === undefined || action === 'help' || values.help;
    if (help && positionals.length <= (role === 'pm' && action === 'show' ? 3 : 2)
      && (action === undefined || ['help', 'status', 'show', 'list'].includes(action))) {
      print(json ? JSON.stringify({ help: NATIVE_ROLE_HELP }) : NATIVE_ROLE_HELP);
      return 0;
    }
    if (role === 'oldblue' ? !['status', 'show'].includes(action ?? '') || positionals.length !== 2
      : !['list', 'show'].includes(action ?? '') || positionals.length !== (action === 'show' ? 3 : 2)) {
      throw new NativeError('usage', 'Use oxbell oldblue status/show or oxbell pm list/show PROJECT_ID.');
    }
    const home = io.home ?? oxbellHome();
    if (role === 'pm' && action === 'list') {
      const projectManagers = (await listNativeProjectManagers(home)).map(session => describe(home, session));
      print(json ? JSON.stringify({ schemaVersion: 1, type: 'pm-list', mode: 'native', projectManagers })
        : projectManagers.length ? ['PROJECT\tPROVIDER\tNATIVE THREAD\tSTATE',
          ...projectManagers.map(pm => `${pm.id}\t${pm.provider}\t${pm.threadId}\tsaved`)].join('\n')
          : 'No saved native PMs. Run oxbell setup --independent --project ID --path ABSOLUTE_PATH.');
      return 0;
    }
    const session = await readNativeRole(home, role === 'pm' ? id : undefined);
    if (!session) throw new NativeError('not-found', role === 'oldblue'
      ? 'No saved native OldBlue. Run oxbell setup.'
      : 'No saved native PM for this project. Run oxbell setup --independent --project ID --path ABSOLUTE_PATH.');
    const saved = describe(home, session);
    print(json ? JSON.stringify({ schemaVersion: 1, type: role === 'pm' ? 'pm-show' : `oldblue-${action}`,
      mode: 'native', ...(role === 'pm' ? { projectManager: saved } : { oldblue: saved }) })
      : `${role === 'oldblue' ? 'OldBlue' : `PM ${saved.id}`}: saved\nProvider: ${saved.provider}\nNative thread: ${saved.threadId}\nWorkspace: ${saved.path}\nMemory role: ${saved.memoryRoleId}`);
    return 0;
  } catch (cause) {
    const code = cause instanceof NativeError ? cause.code : 'failed';
    const message = cause instanceof NativeError ? cause.message : 'Could not read the saved native role. State was kept unchanged.';
    (json ? print : error)(json ? JSON.stringify({ error: message, code }) : message);
    return code === 'usage' ? 2 : 1;
  }
}
