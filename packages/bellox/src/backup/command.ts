import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { lstat } from 'node:fs/promises';
import { checkPrivateGitHubRepository } from '../archive/github.js';
import { createCredentialStore, validateCredentialName } from '../credentials/store.js';
import { belloxHome } from '../artifacts/record.js';
import { createGwscli, type Gwscli } from '../google/gwscli.js';
import { fileStore, readGoogleSelection } from '../google/managedFolder.js';
import { createBackupQueue } from './queue.js';
import { listSnapshots, restoreSnapshot } from './restore.js';
import { readBackupSelection, writeBackupSelection, REPOSITORY, type BackupSelection } from './selection.js';
import { prepareArchives } from './archive.js';

export const BACKUP_HELP = `bellox backup - snapshots and finished work in your BellOx store

Usage:
  bellox backup store [--json]
  bellox backup store drive [--json]
  bellox backup store github --repository OWNER/REPO --credential NAME [--json]
  bellox backup now [--json]
  bellox backup list [--json]
  bellox backup restore <snapshot-id> --to <folder> [--overwrite] [--json]
  bellox backup status [--json]
  bellox backup archive <path>... [--project PROJECT_ID] [--json]

store shows or selects the destination. Drive is the default. GitHub selection
checks a private repository using a named credential from the existing encrypted
Google store. GitHub transfers are not available yet: while selected, now, archive,
list and restore stop and new worker passes pause. Select drive to resume Drive work.

now saves a snapshot to the local queue and uploads it right away. A failed
upload stays queued: the BellOx daemon retries it, and so does the next now.
status reports pending work and the last success and failure; it works offline.
list reads candidate snapshot IDs from Drive; restore verifies every file before
writing. Stop BellOx before restore. The destination parent must exist.
Nonempty destinations need --overwrite; unrelated files are kept. now, archive,
list and restore use the Google account that bellox drive ensure saved; use the same
account on a new machine.
archive uploads only named files or folders to BellOx/archive, optionally under
a Project ID. Files keep their bytes; folders become tar.gz bundles. Unchanged
work is reused, failures stay queued, and source files are never changed.`;

export interface BackupCommandIO {
  /** Tests supply an adapter. Otherwise now, archive, list and restore use the account that setup saved. */
  gwscli?: Gwscli;
  credentials?: Pick<ReturnType<typeof createCredentialStore>, 'withValues'>;
  fetch?: typeof globalThis.fetch;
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
      repository: { type: 'string' }, credential: { type: 'string' },
      json: { type: 'boolean' }, to: { type: 'string' }, overwrite: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      project: { type: 'string' },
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
    const actions = ['now', 'list', 'restore', 'status', 'store', 'archive'];
    if (!action || action === 'help' || values.help) {
      if (positionals.length > 1 || (action && action !== 'help' && !actions.includes(action)) || values.to !== undefined || values.overwrite || values.repository !== undefined || values.credential !== undefined || values.project !== undefined) throw usage();
      print(json ? JSON.stringify({ help: BACKUP_HELP }) : BACKUP_HELP);
      return 0;
    }
    const home = io.home ?? belloxHome(io.env);
    if (action === 'store') {
      if (positionals.length > 2 || values.to !== undefined || values.overwrite || values.project !== undefined
        || (id !== undefined && id !== 'drive' && id !== 'github')
        || (id === 'github' ? !values.repository || !REPOSITORY.test(values.repository)
          || ['.', '..'].includes(values.repository.split('/')[1]!) || !values.credential
          : values.repository !== undefined || values.credential !== undefined)) throw usage();
      let selection: BackupSelection;
      if (id === 'github') {
        try { validateCredentialName(values.credential!); } catch { throw usage(); }
        const google = await readGoogleSelection(home);
        if (!google.ok) throw new CommandError(google.error.kind === 'not-set-up' ? 'setup-required' : 'selection-damaged', `${google.error.message} ${google.error.hint}`);
        const [owner, repository] = values.repository!.split('/');
        let credentials = io.credentials;
        if (!credentials) {
          try { await lstat(join(home, 'credentials.key')); }
          catch { throw new CommandError('setup-required', 'Provision the named credential in the existing encrypted Google store before selecting GitHub.'); }
          const client = io.gwscli ?? createGwscli({ account: google.value.account, env: io.env });
          if (client.account?.toLowerCase() !== google.value.account.toLowerCase()) throw new CommandError('setup-required', 'Use the Google account saved by setup.');
          const readOnlyGoogle: Gwscli = { account: client.account, async call(service, tool, flags, timeoutMs) {
            if (!['drive get_file_metadata', 'drive get_file_permissions', 'drive search_files', 'sheets get_values'].includes(`${service} ${tool}`)) {
              throw new Error('Backup selection only reads existing credentials.');
            }
            return client.call(service, tool, flags, timeoutMs);
          } };
          credentials = createCredentialStore({
            gwscli: readOnlyGoogle, selectedFolder: google.value.folder,
            folderStore: fileStore(join(home, 'google', 'drive-folder.json')),
            keyPath: join(home, 'credentials.key'),
          });
        }
        const checked = await checkPrivateGitHubRepository({ owner: owner!, repository: repository!,
          credentialName: values.credential!, credentials, fetch: io.fetch });
        selection = { version: 1, store: 'github', repository: checked.nameWithOwner, repositoryId: checked.id,
          credentialName: values.credential!, googleAccount: google.value.account };
      } else selection = id === 'drive' ? { version: 1, store: 'drive' } : await readBackupSelection(home);
      if (id) await writeBackupSelection(home, selection);
      print(json ? JSON.stringify(selection) : selection.store === 'drive' ? 'Backup store: Drive.'
        : `Backup store: GitHub (${selection.repository}). GitHub transfers are not available yet; select drive to resume Drive backups.`);
      return 0;
    }
    if (values.repository !== undefined || values.credential !== undefined) throw usage();
    if (!actions.includes(action) || (action === 'archive' ? positionals.length < 2 : positionals.length !== (action === 'restore' ? 2 : 1))
      || (values.project !== undefined && (action !== 'archive' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(values.project)))
      || (action === 'restore' ? !values.to?.trim() : values.to !== undefined || values.overwrite)) throw usage();
    const store = await readBackupSelection(home);
    if (action !== 'status' && store.store === 'github') throw new CommandError('store-unavailable',
      'GitHub backup transfers are not available yet. Select bellox backup store drive to resume Drive backups.');
    let gwscli = io.gwscli;
    if (action !== 'status' && !gwscli) {
      const selection = await readGoogleSelection(home);
      if (!selection.ok) {
        const { kind, message, hint } = selection.error;
        throw new CommandError(kind === 'not-set-up' ? 'setup-required' : 'selection-damaged', `${message} ${hint}`);
      }
      gwscli = createGwscli({ account: selection.value.account, env: io.env });
    }
    if (action !== 'status' && !gwscli?.account?.trim()) {
      throw new CommandError('setup-required', 'Select the Google account used by BellOx before backing up, listing or restoring.');
    }
    gwscli ??= createGwscli({ account: undefined, env: io.env });
    let data: unknown, text: string;
    if (action === 'archive') {
      // Validate and capture every named path before accepting any job or contacting the store.
      const paths = positionals.slice(1), prepared = await prepareArchives(paths, values.project);
      queue = createBackupQueue({ home, gwscli });
      const ids = await queue.enqueueArchives(prepared);
      await queue.runOnce();
      const archives = await Promise.all(prepared.map(async (item, index) => {
        const archiveId = ids[index]!, state = await queue!.snapshot(archiveId);
        return { path: paths[index], name: item.name, kind: item.kind, ...(item.project ? { project: item.project } : {}),
          archiveId, queued: true, uploaded: state.uploaded,
          destination: { path: ['archive', item.project, item.title].filter(Boolean).join('/'), name: item.title,
            ...(state.receipt ? { fileId: state.receipt.fileId, folderId: state.receipt.folderId,
              url: `https://drive.google.com/file/d/${encodeURIComponent(state.receipt.fileId)}/view` } : {}) },
          ...(state.failure ? { failure: { kind: state.failure.kind, message: state.failure.message } } : {}) };
      }));
      data = { archives };
      text = archives.map((item) => item.uploaded
        ? `Archived ${item.path} to ${item.destination.path} (${item.destination.url}).`
        : `Queued ${item.path} for ${item.destination.path}.${item.failure ? ` Upload failed (${item.failure.kind}): ${item.failure.message}` : ''} BellOx retries it.`).join('\n');
    } else if (action === 'now' || action === 'status') {
      queue = createBackupQueue({ home, gwscli });
      if (action === 'now') {
        const snapshotId = await queue.enqueue();
        // One upload pass here, under the queue's lock; the daemon's worker retries what fails.
        await queue.runOnce();
        const state = await queue.snapshot(snapshotId);
        data = { snapshotId, queued: true, uploaded: state.uploaded,
          ...(state.failure ? { failure: { kind: state.failure.kind, message: state.failure.message } } : {}) };
        text = state.uploaded ? `Uploaded snapshot ${snapshotId} to Drive.`
          : state.failure ? `Queued snapshot ${snapshotId}. Its upload failed (${state.failure.kind}): ${state.failure.message} BellOx retries it.`
            : `Queued snapshot ${snapshotId}. It goes up on the next upload pass; bellox backup status shows when.`;
      } else {
        const status = await queue.status();
        data = store.store === 'github' ? { ...status, store } : status;
        text = [
          ...(store.store === 'github' ? [`Store: GitHub (${store.repository}); transfers unavailable`] : []),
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
