/**
 * BellOx's one folder in Google Drive: the folder named BellOx at the top of
 * My Drive. The user does not choose it. Google access goes through BellOx's
 * Google adapter over Google's Workspace CLI (gwscli).
 */
import { parseArgs } from 'node:util';
import { configuration } from '@/configuration';
import { createGwscli, type GoogleErrorKind } from '@/google/gwscli';
import { ensureManagedFolder, MANAGED_FOLDER_NAME, managedFolderStore, readGoogleSelection } from '@/google/managedFolder';

const signInStep = 'Install gwscli and sign in with: bellox setup google-workspace';
const nextSteps: Partial<Record<GoogleErrorKind, string>> = {
  'no-account': 'Choose the Google account: bellox context-folder ensure --account EMAIL',
  'not-installed': signInStep,
  'not-signed-in': signInStep,
};

function folderReceipt(folder: { name: string; id?: string; account?: string }) {
  return {
    name: folder.name,
    id: folder.id ?? null,
    link: folder.id ? `https://drive.google.com/drive/folders/${folder.id}` : null,
    account: folder.account ?? null,
  };
}

function help(): string {
  return `bellox context-folder - Show or create BellOx's folder in Google Drive

Usage:
  bellox context-folder show [--json]
  bellox context-folder ensure [--account EMAIL] [--json]

BellOx keeps its files in one folder named ${MANAGED_FOLDER_NAME} at the top of your
My Drive. You do not choose it.
show reads the saved name, ID, link and account without contacting Google.
ensure checks the saved folder, or finds the one folder named ${MANAGED_FOLDER_NAME},
or creates it when there is none, and saves its ID with the account. When two
or more match, it lists them and changes nothing: keep one, then run it again.
--account EMAIL chooses the Google account BellOx uses; gwscli must be signed
in as that account. It is saved on success and used by later runs.
Google access uses Google's Workspace CLI (gwscli). BellOx stores no Google token.
${signInStep}`;
}

export async function handleContextFolderCommand(args: string[]): Promise<void> {
  const json = args.includes('--json');
  try {
    if (args.length === 0 || args.includes('--help') || args.includes('-h') || args[0] === 'help') {
      console.log(help());
      return;
    }
    const [action, ...options] = args.filter((arg) => arg !== '--json');
    if (action === 'set') throw new Error('BellOx does not let you choose its folder. Run: bellox context-folder ensure');
    if (!['show', 'ensure'].includes(action)) throw new Error(`Unknown context-folder command: ${action}`);
    const { values } = parseArgs({ args: options, options: { account: { type: 'string' } } });
    if (values.account !== undefined && (action === 'show' || !values.account.trim())) {
      throw new Error(`Usage: bellox context-folder ${action}${action === 'show' ? '' : ' [--account EMAIL]'} [--json]`);
    }

    // The saved selection: the account and folder that other commands read with readGoogleSelection.
    const selection = await readGoogleSelection(configuration.happyHomeDir);
    if (!selection.ok && selection.error.kind === 'failed') throw new Error(`${selection.error.message}\n${selection.error.hint}`);
    const saved = selection.ok ? { name: selection.value.folder.name, id: selection.value.folder.id, account: selection.value.account } : undefined;
    if (action === 'show') {
      const receipt = folderReceipt(saved ?? { name: MANAGED_FOLDER_NAME });
      const display = receipt.id
        ? `${receipt.name}\nID: ${receipt.id}\n${receipt.link}`
        : `${receipt.name}: no folder is recorded yet. Run: bellox context-folder ensure --account EMAIL`;
      console.log(json ? JSON.stringify(receipt) : `${display}\nAccount: ${receipt.account ?? 'not recorded'}`);
      return;
    }

    const result = await ensureManagedFolder(createGwscli({ account: values.account ?? saved?.account }), managedFolderStore(configuration.happyHomeDir));
    if ('matches' in result) {
      const error = `${result.error.message}\n${result.error.hint}`;
      const matches = result.matches.map((match) => folderReceipt({ name: match.title, id: match.id }));
      console.log(json ? JSON.stringify({ error, matches })
        : [error, ...matches.map((match) => `${match.name}\t${match.id}\t${match.link}`)].join('\n'));
      process.exitCode = 1;
      return;
    }
    if (!result.ok) throw new Error(`${result.error.message}\n${nextSteps[result.error.kind] ?? result.error.hint}`);
    const { folder, created, replaced } = result.value;
    const receipt = folderReceipt(folder);
    console.log(json
      ? JSON.stringify({ ...receipt, created, ...(replaced ? { replaced } : {}) })
      : `${receipt.name}\nID: ${receipt.id}\n${receipt.link}\nAccount: ${receipt.account}`);
  } catch (error) {
    if (!json) throw error;
    console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
