/**
 * The OxBell Hub: the Google Doc in the OxBell Drive folder where the user
 * gives work by comment (hub/README.md). ensure copies the Hub template once
 * and records it; show prints the recorded Hub without contacting Google.
 * Native oxbell setup makes the same Hub through ensureHub.
 */
import { oxbellHome } from '../artifacts/record.js';
import { createGwscli } from '../google/gwscli.js';
import { ensureHub, HUB_TITLE, hubLink, HubRecordError, hubStore, readHub, type EnsuredHub } from '../google/hub.js';
import { readGoogleSelection } from '../google/managedFolder.js';

/** What ensure did: the Hub, or why there is none yet. */
export type HubReport =
  | (EnsuredHub & { account: string })
  | { state: 'needs-drive-folder'; error: string; hint: string }
  | { state: 'failed'; error: string; hint: string };

export const HUB_STATE_LABELS: Record<EnsuredHub['state'], string> = {
  created: 'copied from the template now',
  completed: 'its tabs filled in now',
  found: 'found in the OxBell Drive folder and recorded',
  kept: 'kept as it is',
};

/**
 * Copies the Hub template into the OxBell Drive folder once that folder is
 * chosen, through the Google adapter as the folder's account. The Hub is
 * recorded in the OxBell home, so a second run keeps it and copies nothing.
 */
export async function ensureOxbellHub(home: string): Promise<HubReport> {
  const selection = await readGoogleSelection(home);
  if (!selection.ok) {
    return selection.error.kind === 'not-set-up'
      ? { state: 'needs-drive-folder', error: 'The OxBell Drive folder is not chosen yet, so the Hub has nowhere to go.', hint: 'Run oxbell drive ensure --account EMAIL, then oxbell hub ensure.' }
      : { state: 'failed', error: selection.error.message, hint: selection.error.hint };
  }
  const result = await ensureHub(createGwscli({ account: selection.value.account }), selection.value.folder.id, hubStore(home));
  return result.ok ? { ...result.value, account: selection.value.account } : { state: 'failed', error: result.error.message, hint: result.error.hint };
}

export const HUB_HELP = `oxbell hub - The Google Doc where you give work to your agents by comment

Usage:
  oxbell hub ensure [--json]
  oxbell hub show [--json]

ensure copies the Hub template into the OxBell Drive folder when there is no
Hub yet: one Google Doc named "${HUB_TITLE}" with README, Post Office and
Projects, plus template under Projects. Global Rules live within Projects.
It records the Hub in the OxBell home, so it never copies the
template twice: a recorded Hub, or the one Hub already in the folder, is kept
as it is, and two are listed without picking one. It needs the OxBell Drive
folder (oxbell drive ensure --account EMAIL); oxbell setup makes the same
Hub itself.
show prints the recorded Hub's link and account without contacting Google.
Exit status: 0 ready, 2 no finished Hub yet (see the hint), 1 error.`;

export async function handleHubCommand(args: string[], home = oxbellHome()): Promise<number> {
  const json = args.includes('--json');
  const [action, ...extra] = args.filter((arg) => arg !== '--json');
  const print = (value: object, text: string) => console.log(json ? JSON.stringify(value) : text);
  if (!action || action === 'help' || action === '--help' || action === '-h' || extra.includes('--help') || extra.includes('-h')) {
    console.log(HUB_HELP);
    return 0;
  }
  if (!['ensure', 'show'].includes(action) || extra.length > 0) {
    const error = ['ensure', 'show'].includes(action) ? `Usage: oxbell hub ${action} [--json]` : `Unknown hub command: ${action}. Run oxbell hub --help.`;
    print({ error }, error);
    return 1;
  }

  if (action === 'show') {
    let hub;
    try {
      hub = await readHub(home);
    } catch (error) {
      if (!(error instanceof HubRecordError)) throw error;
      print({ error: error.message, hint: error.hint }, `${error.message}\n${error.hint}`);
      return 1;
    }
    if (!hub) {
      const missing = { error: `No ${HUB_TITLE} is recorded yet.`, hint: 'Run oxbell hub ensure: it copies the Hub template into the OxBell Drive folder.' };
      print(missing, `${missing.error}\n${missing.hint}`);
      return 2;
    }
    const shown = { id: hub.id, account: hub.account, link: hubLink(hub.id), filled: hub.filled };
    if (!hub.filled) {
      const unfinished = { ...shown, error: `The ${HUB_TITLE} is copied, but its tabs are not all filled in yet.`, hint: 'Run oxbell hub ensure to finish it.' };
      print(unfinished, `${unfinished.error}\n${shown.link}\n${unfinished.hint}`);
      return 2;
    }
    print(shown, `${HUB_TITLE}\n${shown.link}\nAccount: ${hub.account}`);
    return 0;
  }

  const report = await ensureOxbellHub(home);
  if ('link' in report) {
    const { state, id, account, link, replaced } = report;
    print({ state, id, account, link, ...(replaced ? { replaced } : {}) },
      `${HUB_TITLE}: ${link} (${HUB_STATE_LABELS[state]}${replaced ? `; it replaces ${replaced}, which was deleted` : ''})\nAccount: ${account}`);
    return 0;
  }
  print({ state: report.state, error: report.error, hint: report.hint }, `${report.error}\n${report.hint}`);
  return report.state === 'needs-drive-folder' ? 2 : 1;
}
