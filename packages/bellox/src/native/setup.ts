import { chmod, lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createGwscli, signedInProfile, type Gwscli, type GoogleResult, type Profile } from '../google/gwscli.js';
import { ensureHub, hubQuery, hubStore, type EnsuredHub } from '../google/hub.js';
import { ensureManagedFolder, managedFolderStore, type EnsuredFolder } from '../google/managedFolder.js';
import { createWorkspace, FOLDER_MIME_TYPE } from '../google/workspace.js';
import { setupIndependent, type TurnRunner } from './sessions.js';
import { NativeError, readSession, workspace } from './store.js';
import { authorizeGoogle, type GoogleAuthorizationInput } from './authGoogle.js';
import { installedNativeProvider, selectNativeProvider, type NativeProvider } from './claudeProvider.js';
import { withNativeLock } from './lock.js';
import { bindOwnerIdentity, readOwnerIdentity } from '../google/ownerIdentity.js';

export interface NativeSetupResult {
  account: string;
  folder: EnsuredFolder;
  hub: EnsuredHub;
  oldblue: Awaited<ReturnType<typeof setupIndependent>>['oldblue'];
  pm: null;
  cowork?: { path: string; consentRequired: true };
  watch?: { scheduled: true } | { scheduled: false; code: string; error: string };
  memory?: { scheduled: true } | { scheduled: false; off: true } | { scheduled: false; code: string; error: string };
}

export interface NativeSetupDependencies {
  profile?: () => Promise<GoogleResult<Profile>>;
  google?: (account: string) => Gwscli;
  run?: TurnRunner;
  authorize?: (input: GoogleAuthorizationInput) => Promise<GoogleResult<Profile>>;
  ensureWatch?: (home: string) => Promise<void>;
  /** Installs the daily observe and weekly reflect jobs, unless the user
   * removed them before ('off'); never runs them. */
  ensureMemory?: (home: string) => Promise<void | 'on' | 'off'>;
  prepareCoworkPlugin?: (home: string) => Promise<{ path: string } | undefined>;
  /** A finite completion hook for the scheduling owner; never the polling loop. */
  afterSetup?: (result: NativeSetupResult) => Promise<void>;
  /** The engine of a new OldBlue when --provider is omitted; it throws when none is installed. */
  installedProvider?: () => NativeProvider;
}

const DOCUMENT = 'application/vnd.google-apps.document';
const goodText = (value: string) => value.trim().length > 0 && !/[\r\n\0]/.test(value);
const sameAccount = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: { kind: string; hint: string } }): T => {
  if (!result.ok) throw new NativeError(result.error.kind, `Google setup could not finish (${result.error.kind}). ${result.error.hint}`);
  return result.value;
};

async function refuseLink(path: string) {
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new NativeError('unsafe-path', 'Setup records and their directory must not be symbolic links.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** One local setup at a time; pending external creates survive lock recovery. */
async function withSetupLock<T>(home: string, action: () => Promise<T>): Promise<T> {
  const directory = join(home, 'google');
  await refuseLink(directory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  for (const file of ['drive-folder.json', 'hub.json', 'setup-pending.json', 'setup.lock']) await refuseLink(join(directory, file));
  const path = join(directory, 'setup.lock');
  return withNativeLock(path, {}, action);
}

type Pending = { account: string; kind: 'folder' | 'hub' };
async function pendingCreate(home: string): Promise<Pending | undefined> {
  try {
    const value = JSON.parse(await readFile(join(home, 'google', 'setup-pending.json'), 'utf8'));
    if (!value || typeof value.account !== 'string' || !goodText(value.account) || !['folder', 'hub'].includes(value.kind)) throw new Error('invalid');
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new NativeError('invalid-record', 'The pending Google setup record is damaged. It has been kept unchanged.');
  }
}

async function savePending(home: string, pending: Pending | undefined) {
  const path = join(home, 'google', 'setup-pending.json');
  if (!pending) {
    await unlink(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    return;
  }
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(pending), { mode: 0o600, flag: 'wx' });
  await rename(temporary, path);
}

/** Plain setup has no imports from the service, daemon, auth or legacy command tree. */
export async function setupNative(input: { home: string; account?: string; credentials?: string; provider?: 'codex' | 'claude' }, injected?: NativeSetupDependencies): Promise<NativeSetupResult> {
  const dependencies = injected ?? {};
  // An injected setup never installs software, connects a desktop, or schedules
  // a real job unless its caller explicitly supplies that operation.
  const authorize = dependencies.authorize ?? (injected === undefined ? authorizeGoogle : undefined);
  const ensureWatch = dependencies.ensureWatch ?? (injected === undefined
    ? async (home: string) => (await import('./watch.js')).ensureNativeWatch(home) : undefined);
  const ensureMemory = dependencies.ensureMemory ?? (injected === undefined
    ? async (home: string) => (await import('./memorySchedule.js')).ensureNativeMemorySchedule(home) : undefined);
  const prepareCowork = dependencies.prepareCoworkPlugin ?? (injected === undefined
    ? async (home: string) => (await import('./coworkPlugin.js')).prepareCoworkPlugin(home) : undefined);
  const installedProvider = dependencies.installedProvider ?? (injected === undefined ? installedNativeProvider : undefined);
  if (input.account !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.account)) throw new NativeError('usage', '--account must be an email address.');
  if (input.provider !== undefined && !['codex', 'claude'].includes(input.provider)) throw new NativeError('usage', '--provider must be codex or claude.');
  return withSetupLock(input.home, async () => {
    const folders = managedFolderStore(input.home);
    const hubs = hubStore(input.home);
    let folder;
    let hub;
    try { folder = await folders.read(); hub = await hubs.read(); }
    catch { throw new NativeError('invalid-record', 'The saved Google selection or Hub record is damaged. It has been kept unchanged.'); }
    if (folder && (![folder.account, folder.id, folder.name].every(goodText))) throw new NativeError('invalid-record', 'The saved Google folder record is empty. It has been kept unchanged.');
    let pending = await pendingCreate(input.home);
    // Check native state before any Google mutation; its owner keeps validation.
    const savedOldBlue = await readSession(input.home);
    selectNativeProvider(input.provider, savedOldBlue);
    // A new OldBlue without --provider gets the installed engine, chosen before
    // any Google step: Codex when it is installed, otherwise Claude Code.
    const newOldBlueProvider = input.provider ?? (savedOldBlue ? undefined : installedProvider?.());
    const accounts = [input.account, folder?.account, hub?.account, pending?.account].filter((value): value is string => value !== undefined);
    const selected = accounts[0];
    if (selected && accounts.some(account => !sameAccount(account, selected))) throw new NativeError('wrong-account', 'The requested account conflicts with saved setup state. Use the saved Google account or a separate BELLOX_HOME_DIR.');
    const profile = unwrap(await (authorize ? authorize({ account: selected, credentials: input.credentials }) : (dependencies.profile ?? signedInProfile)()));
    const account = selected ?? profile.emailAddress;
    if (!goodText(account) || !sameAccount(account, profile.emailAddress)) throw new NativeError('wrong-account', 'The signed-in Google account does not match the saved or requested account. Sign in as that account and retry.');
    const source = (dependencies.google ?? (account => createGwscli({ account })))(account);
    let renewed = false;
    const google: Gwscli = {
      account,
      async call(service, tool, flags, timeout) {
        if (service === 'drive' && tool === 'create_file') {
          if (pending) throw new NativeError('uncertain-create', 'A previous Google create may have succeeded. Setup found no reusable resource yet; check the BellOx folder before recovering google/setup-pending.json. No second resource was created.');
          pending = { account, kind: flags?.contentMimeType === FOLDER_MIME_TYPE ? 'folder' : 'hub' };
          await savePending(input.home, pending);
        }
        // Invalid conversions are retained for inspection, never deleted by setup.
        if (service === 'drive' && tool === 'trash_file') throw new NativeError('invalid-document', 'Google did not create a Google Doc. The file and pending setup record were kept for recovery.');
        let result = await source.call(service, tool, flags, timeout);
        if (!result.ok && result.error.kind === 'not-signed-in' && authorize && !renewed) {
          renewed = true;
          const renewedProfile = unwrap(await authorize({ account, credentials: input.credentials, force: true }));
          if (!sameAccount(account, renewedProfile.emailAddress)) throw new NativeError('wrong-account', 'Google renewed a different account. Saved resources were kept and the operation was not retried.');
          result = await source.call(service, tool, flags, timeout);
        }
        if (service === 'drive' && tool === 'get_file_metadata') {
          const id = String(flags?.fileId);
          const expectedType = id === folder?.id ? FOLDER_MIME_TYPE : id === hub?.id ? DOCUMENT : undefined;
          const metadata = result.ok ? result.value as { trashed?: boolean; mimeType?: string } | null : undefined;
          if (expectedType && ((!result.ok && result.error.kind === 'not-found')
            || (result.ok && (!metadata || metadata.trashed || metadata.mimeType !== expectedType)))) {
            throw new NativeError('saved-resource-unavailable', 'A saved Google resource cannot be read or is no longer usable. Restore it before retrying; setup will not replace it.');
          }
        }
        if (result.ok && service === 'drive' && tool === 'create_file') {
          const file = result.value as { id?: unknown; mimeType?: unknown } | null;
          if (typeof file?.id !== 'string' || !goodText(file.id)) throw new NativeError('uncertain-create', 'Google created a resource without a usable ID. The pending setup record was kept; inspect Drive before retrying.');
          // Persist the ID before filling tabs, so even a later local failure is resumable.
          if (pending?.kind === 'folder') {
            if (file.mimeType !== FOLDER_MIME_TYPE) throw new NativeError('invalid-folder', 'Google returned a non-folder resource. The pending record was kept.');
            await folders.write({ account, id: file.id, name: 'BellOx' });
          } else {
            if (file.mimeType !== DOCUMENT) throw new NativeError('invalid-document', 'Google returned a non-Doc resource. The pending record was kept.');
            await hubs.write({ account, id: file.id, filled: false });
          }
          await savePending(input.home, undefined);
          pending = undefined;
        }
        return result;
      },
    };
    const api = createWorkspace(google);
    // A missing/inaccessible recorded resource is never permission to replace it.
    for (const [saved, mime] of [[folder, FOLDER_MIME_TYPE], [hub, DOCUMENT]] as const) {
      if (!saved) continue;
      const file = unwrap(await api.drive.get(saved.id));
      if (file.trashed || file.mimeType !== mime) throw new NativeError('saved-resource-unavailable', 'A saved Google resource is trashed or has the wrong type. Restore it before retrying setup.');
    }
    const ensuredFolder = unwrap(await ensureManagedFolder(google, folders));
    if (pending?.kind === 'folder') { await savePending(input.home, undefined); pending = undefined; }
    // A lost create response may have left an unfinished Hub. Recover its ID
    // before ensureHub so it fills the same copy rather than declaring it ready.
    if (!hub && pending?.kind === 'hub') {
      const found = unwrap(await api.drive.find(hubQuery(ensuredFolder.folder.id)));
      const recovered = found[0];
      if (found.length !== 1 || !recovered) throw new NativeError('uncertain-create', 'The previous Hub create is unresolved. Setup needs exactly one matching Hub to recover it; no second Hub was created.');
      await hubs.write({ account, id: recovered.id, filled: false });
      await savePending(input.home, undefined);
      pending = undefined;
    } else if (hub && pending?.kind === 'hub') {
      await savePending(input.home, undefined);
      pending = undefined;
    }
    const checkedHubs = { ...hubs, async write(record: Parameters<typeof hubs.write>[0]) {
      if (record.filled) await requireFilledHub(google, record.id);
      await hubs.write(record);
    } };
    const ensuredHub = unwrap(await ensureHub(google, ensuredFolder.folder.id, checkedHubs));
    if (ensuredHub.state === 'kept') await requireFilledHub(google, ensuredHub.id);
    if (ensuredHub.state === 'created' || ensuredHub.state === 'completed') {
      await bindOwnerIdentity(input.home, google);
    } else {
      // A failed binding may have left a filled Hub. Stop before native setup
      // when its proof is pending/damaged; retry must not skip that uncertainty.
      await readOwnerIdentity(input.home, { account, id: ensuredHub.id, filled: true });
    }
    // Omission preserves the engine in the saved native session. Only a new
    // session receives the engine chosen above.
    const sessionInput = { home: input.home, provider: newOldBlueProvider };
    // A saved session is already initialized. Re-entering setupIndependent here
    // would acquire its turn lock and race a live watcher (and rerun desktop IO).
    // Read the atomic record without changing the session or its memory.
    const existing = await readSession(input.home);
    selectNativeProvider(input.provider, existing);
    if (existing && await workspace(existing.path) !== existing.path) throw new NativeError('workspace-mismatch', 'The OldBlue workspace now resolves to a different directory.');
    const oldblue = existing ? { session: existing, created: false, desktop: undefined }
      : (await setupIndependent(sessionInput, dependencies.run)).oldblue;
    const result: NativeSetupResult = { account, folder: ensuredFolder, hub: ensuredHub, oldblue, pm: null };
    const cowork = await prepareCowork?.(input.home);
    if (cowork) result.cowork = { path: cowork.path, consentRequired: true };
    await dependencies.afterSetup?.(result);
    if (ensureWatch) {
      try {
        await ensureWatch(input.home);
        result.watch = { scheduled: true };
      } catch (cause) {
        // Keep the successful setup result (especially the Hub URL), but make
        // partial completion explicit. Never echo arbitrary adapter diagnostics.
        const code = cause instanceof NativeError ? cause.code : 'scheduler-failed';
        const detail = cause instanceof NativeError ? cause.message : 'The scheduler did not complete.';
        result.watch = { scheduled: false, code,
          error: `Hub scheduling failed (${code}). ${detail} Check system cron and access to /usr/bin/crontab, then rerun bellox hub watch. No working schedule was confirmed.` };
      }
    }
    if (ensureMemory) {
      try {
        result.memory = await ensureMemory(input.home) === 'off' ? { scheduled: false, off: true } : { scheduled: true };
      } catch (cause) {
        // The same contract as the Hub check: report, keep the setup result.
        const code = cause instanceof NativeError ? cause.code : 'scheduler-failed';
        const detail = cause instanceof NativeError ? cause.message : 'The scheduler did not complete.';
        result.memory = { scheduled: false, code,
          error: `Memory scheduling failed (${code}). ${detail} Check system cron and access to /usr/bin/crontab, then rerun bellox setup. No memory schedule was confirmed.` };
      }
    }
    return result;
  });
}

/** Check the three template tabs before calling setup complete; never fill an unknown user's Doc. */
async function requireFilledHub(google: Gwscli, id: string): Promise<void> {
  const document = unwrap(await createWorkspace(google).docs.read(id));
  const tabs = document.tabs;
  const hasText = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some(hasText);
    const object = value as Record<string, unknown>;
    if (object.textRun && typeof object.textRun === 'object') {
      const content = (object.textRun as Record<string, unknown>).content;
      if (typeof content === 'string' && content.trim()) return true;
    }
    return Object.values(object).some(hasText);
  };
  const ready = ['README', 'Projects', 'Global Rules'].every(title => {
    const matches = Array.isArray(tabs) ? tabs.filter(tab => {
      if (!tab || typeof tab !== 'object') return false;
      const entry = tab as { tabProperties?: { title?: string }; documentTab?: unknown };
      return entry.tabProperties?.title?.trim() === title;
    }) : [];
    return matches.length === 1 && hasText((matches[0] as { documentTab?: unknown }).documentTab);
  });
  if (!ready) throw new NativeError('unfinished-hub', 'The existing Hub needs exactly one filled README, Projects and Global Rules tab. It was kept unchanged; finish or recover it before retrying setup.');
}
