import { join } from 'node:path';
import { createArchive, type ArchiveIdentity } from '../archive/index.js';
import { createCredentialStore } from '../credentials/store.js';
import { createGwscli, type Gwscli } from '../google/gwscli.js';
import { readGoogleSelection } from '../google/managedFolder.js';
import { NativeError } from './store.js';

type Connection = {
  account: string; credentialFolderId: string; identity?: ArchiveIdentity;
  archive: { owner: string; repository: string; category: string; credentialName: string };
};
const fail = (): never => { throw new NativeError('archive-credential-scope', 'Archive credentials must use the existing Hub account and selected private BellOx folder. Complete the supported Google/credential setup; no replacement was created.'); };

/** Same selection as `bellox credentials`, pinned rather than rediscovered. */
export async function archiveGoogleSelection(home: string, account: string, folderId?: string) {
  const selected = await readGoogleSelection(home);
  if (!selected.ok || selected.value.account.toLowerCase() !== account.toLowerCase()
    || !selected.value.folder.id.trim() || (folderId !== undefined && folderId !== selected.value.folder.id)) return fail();
  return selected.value;
}

export function createNativeArchive(home: string, connection: Connection, io: { google?: Gwscli; fetch?: typeof globalThis.fetch } = {}) {
  return createArchive({ ...connection.archive, identity: connection.identity, fetch: io.fetch, credentials: {
    async withValues(mapping, use) {
      if ([...mapping.values()].some(name => name !== connection.archive.credentialName)) return fail();
      const selection = await archiveGoogleSelection(home, connection.account, connection.credentialFolderId);
      const google = io.google ?? createGwscli({ account: selection.account });
      if (google.account?.toLowerCase() !== connection.account.toLowerCase()) return fail();
      const store = createCredentialStore({ gwscli: google, folderStore: selection.store,
        selectedFolder: selection.folder, readOnly: true, keyPath: join(home, 'credentials.key') });
      return store.withValues(mapping, use);
    },
  } });
}
