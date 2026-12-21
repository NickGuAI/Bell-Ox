/**
 * Who may give agents work by commenting in the BellOx Hub (task point g).
 * list shows the README list that bellox hub watch checks; sync adds the
 * people mentioned with @ on the README tab to it now. Each Hub check pass
 * runs the same sync, so no separate schedule exists.
 */
import { belloxHome } from '../artifacts/record.js';
import { AUTHORS_HEADING, readAllowedAuthors, syncAllowedAuthors, type AllowedAuthors } from '../google/access.js';
import { HUB_TITLE, hubLink } from '../google/hub.js';

export const ACCESS_HELP = `bellox access - Who may give your agents work by commenting in the Hub

Usage:
  bellox access list [--json]
  bellox access sync [--json]
  bellox access bind-owner [--json]

list shows who may trigger agents, as the README tab of your ${HUB_TITLE} lists
them under "${AUTHORS_HEADING}": only you by default. bellox hub watch checks
the display name of each comment's author against this list.
sync adds the people mentioned with @ elsewhere on the README tab to that list
now, each as a mention on a new line, and each person once: someone you remove
from the list is not added back. Mentions on other tabs never count: agents
write those pages. It never removes or changes a line, and adds nobody to an
empty list. Each scheduled Hub check (bellox hub watch) runs the same sync;
--once is still accepted and changes nothing.
A display name is not a verified identity.
bind-owner connects the saved Hub owner's stable Google identity by posting one
BellOx setup comment on README. Use it explicitly for a Hub created before this
binding was available. It keeps the current access list and reuses an existing
binding; an uncertain write is retained and never repeated automatically.
Exit status: 0 done, 2 no finished Hub or no list yet (see the hint), 1 error.`;

function listText({ authors, owner, source }: AllowedAuthors): string {
  if (source === 'owner-default') return `Only you (${owner}): the README of your ${HUB_TITLE} has no "${AUTHORS_HEADING}" list.`;
  if (authors.length === 0) return `Nobody: the "${AUTHORS_HEADING}" list in the README of your ${HUB_TITLE} is empty, so comments reach no agent.`;
  return [`Who may trigger agents, from the README of your ${HUB_TITLE}:`, ...authors.map((name) => `- ${name}`)].join('\n');
}

export async function handleAccessCommand(args: string[], home = belloxHome()): Promise<number> {
  const json = args.includes('--json');
  const once = args.includes('--once');
  const [action, ...extra] = args.filter((arg) => arg !== '--json' && arg !== '--once');
  const print = (value: object, text: string) => console.log(json ? JSON.stringify(value) : text);
  if (!action || action === 'help' || action === '--help' || action === '-h' || extra.includes('--help') || extra.includes('-h')) {
    console.log(ACCESS_HELP);
    return 0;
  }
  if (!['list', 'sync', 'bind-owner'].includes(action) || extra.length > 0 || (once && action !== 'sync')) {
    const error = action === 'list' ? 'Usage: bellox access list [--json]'
      : action === 'sync' ? 'Usage: bellox access sync [--json]' : `Unknown access command: ${action}. Run bellox access --help.`;
    print({ error }, error);
    return 1;
  }

  if (action === 'bind-owner') {
    const { bindOwnerIdentity } = await import('../google/ownerIdentity.js');
    const { NativeError } = await import('../native/store.js');
    try {
      const result = await bindOwnerIdentity(home);
      print(result, result.reused ? 'Owner identity binding kept.' : 'Owner identity bound. Comment on Projects to give OldBlue work.');
      return 0;
    } catch (error) {
      const code = error instanceof NativeError ? error.code : 'owner-identity-failed';
      const message = error instanceof NativeError ? error.message : 'Owner identity could not be bound. Keep the private receipt and inspect the README before recovery.';
      print({ code, error: message }, message);
      return 1;
    }
  }

  const failed = ({ kind, message, hint }: { kind: string; message: string; hint: string }) => {
    print({ kind, error: message, hint }, `${message}\n${hint}`);
    return kind === 'no-hub' || kind === 'no-list' ? 2 : 1;
  };
  const shown = ({ authors, owner, source, hub }: AllowedAuthors & { hub: { id: string } }) => ({ authors, owner, source, hub: { id: hub.id, link: hubLink(hub.id) } });
  if (action === 'list') {
    const result = await readAllowedAuthors(home);
    if (!result.ok) return failed(result.error);
    print(shown(result.value), listText(result.value));
    return 0;
  }
  const result = await syncAllowedAuthors(home);
  if (!result.ok) return failed(result.error);
  const { added, note } = result.value;
  print({ added, ...shown(result.value), ...(note ? { note } : {}) }, [
    added.length > 0 ? `Added to the list: ${added.map(({ name, email }) => `${name} (${email})`).join(', ')}` : 'Nobody new to add.',
    ...(note ? [note] : []),
    listText(result.value),
  ].join('\n'));
  return 0;
}
