/** Read the current owner/guest grant configuration. Refresh never writes it. */
import { belloxHome } from '../artifacts/record.js';
import { AUTHORS_HEADING, TRIGGER_LINE, readAllowedAuthors, syncAllowedAuthors, type AllowedAuthors } from '../google/access.js';
import { HUB_TITLE, hubLink } from '../google/hub.js';

export const ACCESS_HELP = `bellox access - Who may give your agents work by commenting in the Hub

Usage:
  bellox access list [--json]
  bellox access sync [--json]
  bellox access bind-owner [--json]

The authenticated Hub owner is always enabled. Guest access requires native
Google people chips beside the owner's chip on the single top-level README
line "${TRIGGER_LINE}". Existing BellOx Hubs also support the original
owner-chip line immediately below "${AUTHORS_HEADING}". Use one form only.
Add guest chips on that same line; remove a chip to revoke the guest.
Names, plain email text, user IDs, unrelated mentions and contacts grant nothing.
Missing, duplicate or malformed configuration enables only the owner.
Guest comments also need verified Google profile metadata under existing scopes.
If it cannot be read, the guest is denied; owner comments remain usable.
list shows the current configuration, not a successful guest authentication.
sync refreshes that same view without writing any grant or tracking ledger;
--once is accepted for compatibility. It never adds anyone automatically.
bind-owner records the saved Hub owner's stable Google identity with one setup
comment, reusing confirmed proof and never replaying an uncertain write.
Exit status: 0 done, 2 no finished Hub or no list yet (see the hint), 1 error.`;

function listText({ authors, owner, source }: AllowedAuthors): string {
  if (source === 'owner-default') return `Owner enabled (${owner}). No unambiguous guest grant line is configured on the README of your ${HUB_TITLE}.`;
  return [`Owner enabled (${owner}). Configured guests require Google profile verification:`,
    ...(authors.length > 1 ? authors.slice(1).map(name => `- ${name}`) : ['No guests configured.'])].join('\n');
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
    'Access refreshed. No grants changed.',
    ...(note ? [note] : []),
    listText(result.value),
  ].join('\n'));
  return 0;
}
