import { parseArgs } from 'node:util';
import { checkPrivateGitHubRepository } from '../archive/github.js';
import { createCredentialStore, validateCredentialName } from '../credentials/store.js';
import { oxbellHome } from '../artifacts/record.js';
import { createGwscli, type Gwscli } from '../google/gwscli.js';
import { readGoogleSelection } from '../google/managedFolder.js';
import { createBackupQueue } from './queue.js';
import { listSnapshots, restoreSnapshot } from './restore.js';
import { readBackupSelection, writeBackupSelection, REPOSITORY, type BackupSelection } from './selection.js';
import { createGitHubBackupStore } from './githubStore.js';
import { backupCredentials, selectedGitHubStore } from './githubSelection.js';
import { prepareArchives } from './archive.js';

export const BACKUP_HELP = `oxbell backup - snapshots and finished work in your OxBell store

Usage:
  oxbell backup store [--json]
  oxbell backup store drive [--json]
  oxbell backup store github --repository OWNER/REPO --credential NAME [--json]
  oxbell backup now [--scheduled] [--json]
  oxbell backup list [--json]
  oxbell backup restore <snapshot-id> --to <folder> [--overwrite] [--json]
  oxbell backup status [--json]
  oxbell backup archive <path>... [--project PROJECT_ID] [--json]

store shows or selects the destination. Drive is the default. GitHub selection
checks a private repository using a named credential from the existing encrypted
Google store. GitHub stores files under .oxbell on the repository default branch. It checks
privacy and repository identity before writes; failed transfers remain queued.

now saves a snapshot to the local queue and uploads it right away. A failed
upload stays queued: run now again to retry due work, including native memory snapshots.
--scheduled is the weekly maintenance run: without a saved Google account or
backup store it skips, uploading nothing.
status reports pending work and the last success and failure; it works offline.
list reads candidate snapshot IDs from the selected store; restore verifies every file before
writing. Stop OxBell before restore. The destination parent must exist.
Nonempty destinations need --overwrite; unrelated files are kept. now, archive,
list and restore use the selected store; Drive uses the saved Google account.
Select the same destination on a new machine.
archive uploads only named files or folders to OxBell/archive in Drive or
.oxbell/archive in GitHub, optionally under a Project ID. Files keep their bytes;
folders become tar.gz bundles. Unchanged
work is reused, failures stay queued, and source files are never changed.`;

export interface BackupCommandIO {
  /** Tests supply the Drive adapter; production uses setup's saved account. */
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
const usage = () => new CommandError('usage', 'Invalid backup arguments. Run: oxbell backup --help');

function parse(args: readonly string[]) {
  try {
    const parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
      repository: { type: 'string' }, credential: { type: 'string' },
      json: { type: 'boolean' }, to: { type: 'string' }, overwrite: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      project: { type: 'string' }, scheduled: { type: 'boolean' },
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
    const home = io.home ?? oxbellHome(io.env);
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
        const credentials = await backupCredentials({ ...io, home }, google.value.account);
        const checked = await checkPrivateGitHubRepository({ owner: owner!, repository: repository!,
          credentialName: values.credential!, credentials, fetch: io.fetch });
        const backend = await createGitHubBackupStore({ owner: owner!, repository: repository!, repositoryId: checked.id, credentialName: values.credential!, credentials, fetch: io.fetch });
        selection = { version: 1, store: 'github', branch: backend.branch, repository: checked.nameWithOwner, repositoryId: checked.id,
          credentialName: values.credential!, googleAccount: google.value.account };
      } else selection = id === 'drive' ? { version: 1, store: 'drive' } : await readBackupSelection(home);
      if (id) await writeBackupSelection(home, selection);
      print(json ? JSON.stringify(selection) : selection.store === 'drive' ? 'Backup store: Drive.'
        : `Backup store: GitHub (${selection.repository}).`);
      return 0;
    }
    if (values.repository !== undefined || values.credential !== undefined || (values.scheduled && action !== 'now')) throw usage();
    if (values.scheduled && !io.gwscli) {
      // Fail closed: the unattended run never asks, so without setup's saved
      // consent there is nothing to upload to and no network call is made.
      const google = await readGoogleSelection(home);
      if (!google.ok && google.error.kind === 'not-set-up') {
        print(json ? JSON.stringify({ skipped: 'consent-required' }) : 'Scheduled backup skipped: no Google account was authorized in setup.');
        return 0;
      }
    }
    if (!actions.includes(action) || (action === 'archive' ? positionals.length < 2 : positionals.length !== (action === 'restore' ? 2 : 1))
      || (values.project !== undefined && (action !== 'archive' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(values.project)))
      || (action === 'restore' ? !values.to?.trim() : values.to !== undefined || values.overwrite)) throw usage();
    const store = await readBackupSelection(home);
    const backend = action !== 'status' && store.store === 'github' ? await selectedGitHubStore(store, { ...io, home }) : undefined;
    let gwscli = io.gwscli;
    if (action !== 'status' && !backend && !gwscli) {
      const selection = await readGoogleSelection(home);
      if (!selection.ok) {
        const { kind, message, hint } = selection.error;
        throw new CommandError(kind === 'not-set-up' ? 'setup-required' : 'selection-damaged', `${message} ${hint}`);
      }
      gwscli = createGwscli({ account: selection.value.account, env: io.env });
    }
    if (action !== 'status' && !backend && !gwscli?.account?.trim()) {
      throw new CommandError('setup-required', 'Select the Google account used by OxBell before backing up, listing or restoring.');
    }
    const location = backend ? { home, store: backend } : { home, gwscli: gwscli ?? createGwscli({ account: undefined, env: io.env }) };
    let data: unknown, text: string;
    if (action === 'archive') {
      // Validate and capture every named path before accepting any job or contacting the store.
      const paths = positionals.slice(1), prepared = await prepareArchives(paths, values.project);
      queue = createBackupQueue(location);
      const ids = await queue.enqueueArchives(prepared);
      await queue.runOnce();
      const archives = await Promise.all(prepared.map(async (item, index) => {
        const archiveId = ids[index]!, state = await queue!.snapshot(archiveId);
        return { path: paths[index], name: item.name, kind: item.kind, ...(item.project ? { project: item.project } : {}),
          archiveId, queued: true, uploaded: state.uploaded,
          destination: { path: [store.store === 'github' ? '.oxbell/archive' : 'archive', item.project, item.title].filter(Boolean).join('/'), name: item.title,
            ...(state.receipt ? { fileId: state.receipt.fileId, folderId: state.receipt.folderId,
              url: store.store === 'github' && backend
                ? `https://github.com/${store.repository}/blob/${encodeURIComponent(backend.branch)}/${['.oxbell', 'archive', item.project, item.title].filter(Boolean).map(part => encodeURIComponent(part!)).join('/')}`
                : `https://drive.google.com/file/d/${encodeURIComponent(state.receipt.fileId)}/view` } : {}) },
          ...(state.failure ? { failure: { kind: state.failure.kind, message: state.failure.message } } : {}) };
      }));
      data = { archives };
      text = archives.map((item) => item.uploaded
        ? `Archived ${item.path} to ${item.destination.path} (${item.destination.url}).`
        : `Queued ${item.path} for ${item.destination.path}.${item.failure ? ` Upload failed (${item.failure.kind}): ${item.failure.message}` : ''} OxBell retries it.`).join('\n');
    } else if (action === 'now' || action === 'status') {
      queue = createBackupQueue(location);
      if (action === 'now') {
        let snapshotId: string;
        try { snapshotId = await queue.enqueue(); }
        catch (error) {
          if ((error as { code?: string }).code !== 'queue-full') throw error;
          // Native turns capture offline. A full queue must be drainable from
          // this CLI without requiring a daemon or deleting pending snapshots.
          await queue.runOnce();
          snapshotId = await queue.enqueue();
        }
        // One upload pass under the queue's lock; later calls retry due failures.
        await queue.runOnce();
        const state = await queue.snapshot(snapshotId);
        data = { snapshotId, queued: true, uploaded: state.uploaded,
          ...(state.failure ? { failure: { kind: state.failure.kind, message: state.failure.message } } : {}) };
        text = state.uploaded ? `Uploaded snapshot ${snapshotId} to ${store.store === 'github' ? 'GitHub' : 'Drive'}.`
          : state.failure ? `Queued snapshot ${snapshotId}. Its upload failed (${state.failure.kind}): ${state.failure.message} Run oxbell backup now again to retry due work.`
            : `Queued snapshot ${snapshotId}. It goes up on the next upload pass; oxbell backup status shows when.`;
      } else {
        const status = await queue.status();
        data = store.store === 'github' ? { ...status, store } : status;
        text = [
          ...(store.store === 'github' ? [`Store: GitHub (${store.repository})`] : []),
          `Pending: ${status.pending}`,
          `Last success: ${status.lastSuccess ? `${status.lastSuccess.snapshotId} at ${new Date(status.lastSuccess.at).toJSON()}` : 'none'}`,
          `Last failure: ${status.lastFailure ? `${status.lastFailure.kind} at ${new Date(status.lastFailure.at).toJSON()}: ${status.lastFailure.message}` : 'none'}`,
        ].join('\n');
      }
    } else if (action === 'list') {
      const snapshots = await listSnapshots(location);
      data = { snapshots };
      text = snapshots.map((snapshot) => `${snapshot.snapshotId}\t${snapshot.fileId}`).join('\n') || 'No snapshots found.';
    } else {
      const receipt = await restoreSnapshot(id!, { ...location, destination: values.to!, overwrite: values.overwrite });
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
