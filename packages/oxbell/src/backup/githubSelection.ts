import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createCredentialStore } from '../credentials/store.js';
import { createGwscli, type Gwscli } from '../google/gwscli.js';
import { readGoogleSelection } from '../google/managedFolder.js';
import { BackupStoreError } from './store.js';
import { createGitHubBackupStore } from './githubStore.js';
import { writeBackupSelection, type BackupSelection } from './selection.js';

export interface GitHubDependencies {
  home: string; env?: NodeJS.ProcessEnv; gwscli?: Gwscli;
  credentials?: Pick<ReturnType<typeof createCredentialStore>, 'withValues'>;
  fetch?: typeof globalThis.fetch;
}
/** Reuse the named credential store without permitting its initialization writes. */
export async function backupCredentials(options: GitHubDependencies, account: string) {
  if (options.credentials) return options.credentials;
  const google = await readGoogleSelection(options.home);
  if (!google.ok || google.value.account.toLowerCase() !== account.toLowerCase()) {
    throw new BackupStoreError('setup-required', 'Use the Google account saved with the GitHub backup selection.');
  }
  const keyPath = join(options.home, 'credentials.key');
  try { await lstat(keyPath); }
  catch { throw new BackupStoreError('setup-required', 'Provision the named credential in the existing encrypted Google store before selecting GitHub.'); }
  const client = options.gwscli ?? createGwscli({ account, env: options.env });
  if (client.account?.toLowerCase() !== account.toLowerCase()) throw new BackupStoreError('setup-required', 'Use the Google account saved by setup.');
  const gwscli: Gwscli = { account: client.account, async call(service, tool, flags, timeoutMs) {
    if (!['drive get_file_metadata', 'drive get_file_permissions', 'drive search_files', 'sheets get_values'].includes(`${service} ${tool}`)) {
      throw new Error('Backup only reads existing credentials.');
    }
    return client.call(service, tool, flags, timeoutMs);
  } };
  return createCredentialStore({ gwscli, selectedFolder: google.value.folder, folderStore: google.value.store, keyPath });
}
export async function selectedGitHubStore(selection: Extract<BackupSelection, { store: 'github' }>, options: GitHubDependencies) {
  const [owner, repository] = selection.repository.split('/');
  let saved = options.credentials;
  const credentials: NonNullable<GitHubDependencies['credentials']> = { async withValues(mapping, use) {
    saved ??= await backupCredentials(options, selection.googleAccount);
    return saved.withValues(mapping, use);
  } };
  const store = await createGitHubBackupStore({ owner: owner!, repository: repository!, repositoryId: selection.repositoryId,
    branch: selection.branch, credentialName: selection.credentialName, credentials, fetch: options.fetch });
  // Selections made before transfers existed had no branch. Resolve and pin it once.
  if (!selection.branch && !await writeBackupSelection(options.home, { ...selection, branch: store.branch }, selection)) {
    throw new BackupStoreError('selection-changed', 'Backup store changed during repository lookup. Retry with the current selection.');
  }
  return store;
}
