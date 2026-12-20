import { parseArgs } from 'node:util';
import { belloxHome } from '../artifacts/record.js';
import { createGwscli, type Gwscli } from '../google/gwscli.js';
import { createBackupQueue } from './queue.js';
import { listSnapshots, restoreSnapshot } from './restore.js';

export const BACKUP_HELP = `bellox backup - local snapshots backed up to your managed Google Drive folder

Usage:
  bellox backup now [--json]
  bellox backup list [--json]
  bellox backup restore <snapshot-id> --to <folder> [--overwrite] [--json]
  bellox backup status [--json]

now saves a snapshot to the local queue. The running BellOx worker uploads it
asynchronously and retries failures. status reports pending work and the last
success and failure; it works offline. list reads candidate snapshot IDs from
Drive; restore verifies every file before writing. Stop BellOx before restore.
The destination parent must exist. Nonempty destinations need --overwrite;
unrelated files are kept. Use the same Google account on a new machine.`;

export interface BackupCommandIO {
  /** The router supplies BellOx's already-selected Google adapter. */
  gwscli?: Gwscli;
  home?: string;
  env?: NodeJS.ProcessEnv;
  print?: (text: string) => void;
  error?: (text: string) => void;
}
class CommandError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
const usage = () => new CommandError('usage', 'Invalid backup arguments. Run: bellox backup --help');

function parse(args: readonly string[]) {
  try {
    const parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
      json: { type: 'boolean' }, to: { type: 'string' }, overwrite: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    const names = parsed.tokens.filter((token) => token.kind === 'option').map((token) => token.name);
    if (new Set(names).size !== names.length) throw usage();
    return parsed;
  } catch { throw usage(); }
}

/** Router-ready handler. One JSON document per result; usage exits 2, operational errors 1. */
export async function handleBackupCommand(args: readonly string[], io: BackupCommandIO = {}): Promise<number> {
  const print = io.print ?? ((text: string) => console.log(text));
  const printError = io.error ?? ((text: string) => console.error(text));
  const json = args.includes('--json');
  let queue: ReturnType<typeof createBackupQueue> | undefined;
  try {
    const { positionals, values } = parse(args);
    const [action, id] = positionals;
    const actions = ['now', 'list', 'restore', 'status'];
    if (!action || action === 'help' || values.help) {
      if (positionals.length > 1 || (action && action !== 'help' && !actions.includes(action)) || values.to !== undefined || values.overwrite) throw usage();
      print(json ? JSON.stringify({ help: BACKUP_HELP }) : BACKUP_HELP);
      return 0;
    }
    if (!actions.includes(action) || positionals.length !== (action === 'restore' ? 2 : 1)
      || (action === 'restore' ? !values.to?.trim() : values.to !== undefined || values.overwrite)) throw usage();
    if (action !== 'status' && !io.gwscli?.account?.trim()) {
      throw new CommandError('setup-required', 'Select the Google account used by BellOx before backing up, listing or restoring.');
    }
    const home = io.home ?? belloxHome(io.env);
    const gwscli = io.gwscli ?? createGwscli({ account: undefined, env: io.env });
    let data: unknown, text: string;
    if (action === 'now' || action === 'status') {
      queue = createBackupQueue({ home, gwscli });
      if (action === 'now') {
        const snapshotId = await queue.enqueue();
        data = { snapshotId, queued: true };
        text = `Queued snapshot ${snapshotId}. The BellOx worker uploads it in the background.`;
      } else {
        const status = await queue.status();
        data = status;
        text = [
          `Pending: ${status.pending}`,
          `Last success: ${status.lastSuccess ? `${status.lastSuccess.snapshotId} at ${new Date(status.lastSuccess.at).toJSON()}` : 'none'}`,
          `Last failure: ${status.lastFailure ? `${status.lastFailure.kind} at ${new Date(status.lastFailure.at).toJSON()}: ${status.lastFailure.message}` : 'none'}`,
        ].join('\n');
      }
    } else if (action === 'list') {
      const snapshots = await listSnapshots({ home, gwscli });
      data = { snapshots };
      text = snapshots.map((snapshot) => `${snapshot.snapshotId}\t${snapshot.fileId}`).join('\n') || 'No snapshots found.';
    } else {
      const receipt = await restoreSnapshot(id!, { home, gwscli, destination: values.to!, overwrite: values.overwrite });
      data = receipt;
      text = `Restored ${receipt.files} files from ${receipt.snapshotId} to ${receipt.destination}.`;
    }
    print(json ? JSON.stringify(data) : text);
    return 0;
  } catch (error) {
    const typed = error as { code?: unknown; kind?: unknown } | undefined;
    const code = typeof typed?.code === 'string' ? typed.code : typeof typed?.kind === 'string' ? typed.kind : 'failed';
    const message = error instanceof Error ? error.message : 'The backup operation failed.';
    if (json) print(JSON.stringify({ error: message, code }));
    else printError(`Error: ${message}`);
    return code === 'usage' ? 2 : 1;
  } finally { await queue?.stop(); }
}
