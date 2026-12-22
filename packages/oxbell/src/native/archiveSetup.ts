import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { configuredArchive, readArchiveConfig, validateMemoryConfig, type ArchiveConfig } from '../archive/command.js';
import { checkText } from '../backup/snapshot.js';
import { handleCredentialsCommand } from '../credentials/command.js';
import { CredentialError, createCredentialStore, validateCredentialName } from '../credentials/store.js';
import { createGwscli } from '../google/gwscli.js';
import { readGoogleSelection } from '../google/managedFolder.js';
import { withNativeLock } from './lock.js';
import { missingNativeFile, nativeDirectory, readNativeFile, writeNativeFile } from './nativeMemoryFiles.js';
import { NativeError } from './store.js';

export interface ArchiveSetupIO {
  /** Nonsecret answers only. Close the question reader before returning so the
   * credentials command can own hidden terminal input without another reader. */
  ask(text: string): Promise<string>;
  notice(text: string): void;
}

const yes = (answer: string) => /^(?:y|yes)$/i.test(answer.trim());
const unchanged = 'UWA setup skipped. Existing settings, local memory jobs and Drive are unchanged. Without UWA configured, GitHub topic archival and retrieval stay off. Rerun oxbell setup when ready.';
const incomplete = (message: string) => new NativeError('archive-setup-incomplete', `${message} Existing settings, local memory jobs and Drive were kept; any credential you explicitly saved remains in the encrypted Google store. Rerun oxbell setup when ready.`);

async function savedBytes(path: string): Promise<Buffer | undefined> {
  try { return await readNativeFile(path, 32768); }
  catch (error) { if (missingNativeFile(error)) return undefined; throw error; }
}

async function metadata(io: ArchiveSetupIO, prompt: string, valid: (answer: string) => boolean): Promise<string | undefined> {
  for (;;) {
    const answer = (await io.ask(prompt)).trim();
    if (!answer || /^(?:skip|cancel)$/i.test(answer)) return undefined;
    try {
      checkText(Buffer.from(answer));
      if (valid(answer)) return answer;
    } catch { /* Never echo rejected input, which may be a misplaced secret. */ }
    io.notice('That is not valid nonsecret metadata. Enter the requested name only, or leave it blank to skip.');
  }
}

/** Optional setup only. No memory is read or uploaded, and GitHub is read-only. */
export async function configureArchiveFromSetup(home: string, io: ArchiveSetupIO): Promise<void> {
  try {
    io.notice('Optional: UWA keeps shared questions and verified answers in your private GitHub Discussions repository.');
    if (!yes(await io.ask('Set up or check UWA now? [y/N]: '))) { io.notice(unchanged); return; }
    await nativeDirectory(home, true, true);
    await withNativeLock(join(home, 'archive-setup.lock'), {}, async () => {
      const path = join(home, 'archive.json');
      const before = await savedBytes(path);
      let config: ArchiveConfig | undefined;
      if (before) {
        try { config = await readArchiveConfig(home); }
        catch { throw incomplete('Saved UWA settings are damaged or unsupported. Repair them before retrying setup.'); }
        if (![config.owner, config.repository, config.category, config.credentialName, config.googleAccount].every(Boolean)) {
          throw incomplete('Saved UWA settings are incomplete. Complete or repair them before retrying setup.');
        }
        checkText(before);
      }
      const selection = await readGoogleSelection(home);
      if (!selection.ok || !selection.value.account.trim() || !selection.value.folder.id.trim()) {
        throw incomplete('UWA needs the Google account and OxBell folder selected by setup. Finish Google setup first.');
      }
      if (config && config.googleAccount!.toLowerCase() !== selection.value.account.toLowerCase()) {
        throw incomplete('Saved UWA settings use a different Google account. Restore that account selection before retrying.');
      }
      if (!config) {
        io.notice('On GitHub, create or choose a private repository (https://github.com/new). In its Settings → General → Features, enable Discussions; create or choose a Q&A category that supports accepted answers.');
        io.notice('Prepare a fine-grained token for only that repository with Discussions read/write. Memory topic labels also need Issues read/write. Setup will not create a repository or change its visibility or permissions.');
        if (!yes(await io.ask('Continue after the private repository and Q&A category are ready? [y/N]: '))) { io.notice(unchanged); return; }
        const repository = await metadata(io, 'Private repository, OWNER/REPOSITORY (blank to skip): ', value => {
          const parts = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})$/.exec(value);
          return !!parts && !['.', '..'].includes(parts[2]!);
        });
        if (!repository) { io.notice(unchanged); return; }
        const category = await metadata(io, 'Q&A category name (blank to skip): ', value => /^[\p{L}\p{N} _&-]{1,100}$/u.test(value));
        if (!category) { io.notice(unchanged); return; }
        const credentialName = await metadata(io, 'Credential name in OxBell Google storage, e.g. uwa-github (never paste a token; blank to skip): ', value => {
          validateCredentialName(value); return true;
        });
        if (!credentialName) { io.notice(unchanged); return; }
        const [owner, name] = repository.split('/');
        config = { owner, repository: name, category, credentialName, googleAccount: selection.value.account };
      }
      const google = createGwscli({ account: selection.value.account });
      const credentials = createCredentialStore({ gwscli: google, folderStore: selection.value.store,
        selectedFolder: selection.value.folder, keyPath: join(home, 'credentials.key'), readOnly: true });
      let names: string[];
      try { names = await credentials.list(); }
      catch (error) {
        if (!(error instanceof CredentialError) || error.code !== 'not-found') throw error;
        names = [];
      }
      if (!names.includes(config.credentialName!)) {
        io.notice('The named credential is not saved. Its value is entered only in the encrypted credential store’s hidden terminal prompt.');
        if (!yes(await io.ask('Save a new GitHub token under that name now? [y/N]: '))) { io.notice(unchanged); return; }
        // The official command owns hidden input and the shared account/folder
        // selection. Never send a token through ask(), arguments or environment.
        const code = await handleCredentialsCommand(['add', config.credentialName!], {
          home, print: () => io.notice('Credential saved in the encrypted Google store.'),
          error: () => io.notice('The credential could not be saved. Existing credentials were kept.'),
        });
        if (code !== 0) throw incomplete('The GitHub credential could not be saved.');
      }
      // Use the production config/client validation before installing settings.
      // A private staging home keeps existing settings unchanged on failure.
      const staging = await mkdtemp(join(home, '.archive-setup-'));
      try {
        await writeNativeFile(join(staging, 'archive.json'), `${JSON.stringify(config)}\n`);
        const archive = await configuredArchive(staging, { credentials });
        await archive.identity();
      } finally {
        await unlink(join(staging, 'archive.json')).catch(error => { if (!missingNativeFile(error)) throw error; });
        await rmdir(staging);
      }
      const repository = `${config.owner}/${config.repository}`;
      io.notice(`Verified private UWA repository ${repository} and its Q&A category.`);
      if (config.memory) {
        io.notice(`Existing memory-upload consent is unchanged: ${config.memory.repository}; labels ${config.memory.labels.join(', ')}.`);
      } else if (yes(await io.ask('Configure optional memory uploads separately? [y/N]: '))) {
        io.notice('Memory uploads move selected agent memory details into this private repository. Consent covers later scheduled uploads in the chosen labels. Declining keeps local memory jobs and Drive; GitHub memory archival and retrieval stay off.');
        const labels = await metadata(io, 'Allowed labels, comma-separated: global for the coordinator, pm/PROJECT for each project (blank to decline): ', value => {
          validateMemoryConfig({ repository, labels: value.split(',').map(label => label.trim()) }, repository);
          return true;
        });
        if (labels) {
          const memory = validateMemoryConfig({ repository, labels: labels.split(',').map(label => label.trim()) }, repository);
          if (yes(await io.ask(`Allow ongoing memory uploads to ${repository} only for labels ${memory.labels.join(', ')}? [y/N]: `))) config.memory = memory;
        }
      }
      if (!config.memory) io.notice('GitHub memory archival and retrieval are off. Local memory jobs and Drive are unchanged.');
      const current = await savedBytes(path);
      if (before ? !current?.equals(before) : current !== undefined) {
        throw incomplete('UWA settings changed during setup. The newer settings were kept.');
      }
      // Reuse valid configuration without reformatting or replacing secrets.
      if (!before || JSON.stringify(await readArchiveConfig(home)) !== JSON.stringify(config)) {
        await writeNativeFile(path, `${JSON.stringify(config, null, 2)}\n`);
      }
      io.notice('UWA is ready. Setup uploaded no memory; any authorized uploads use only the saved repository and labels.');
    });
  } catch (error) {
    // Adapter errors may contain paths, secrets or payloads. Never echo them.
    if (error instanceof NativeError && error.code === 'archive-setup-incomplete') throw error;
    throw incomplete('UWA setup did not finish. Check private repository access and the Q&A category.');
  }
}
