/**
 * Who may give agents work by commenting in the BellOx Hub (task point g).
 * list shows the README list that bellox hub watch checks; sync adds the
 * people mentioned with @ on the README tab to it, and makes sure a schedule
 * runs it.
 */
import { join } from 'node:path';
import type { HappyHerdAutomation, HappyHerdAutomationCreateInput } from '@happyherd/wire';
import { belloxHome } from '../artifacts/record.js';
import type { daemonAutomationAction } from '@/daemon/controlClient';
import type { ensureDaemonRunning } from '@/daemon/ensureDaemonRunning';
import { AUTHORS_HEADING, readAllowedAuthors, syncAllowedAuthors, type AllowedAuthors } from '@/google/access';
import { HUB_TITLE, hubLink } from '@/google/hub';
import { projectPath } from '@/projectPath';

export const ACCESS_SYNC_TAG = 'bellox-access-sync';
const SYNC_SCHEDULE = '*/5 * * * *';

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
empty list. It also makes sure one schedule runs it every 5 minutes;
sync --once runs it without touching the schedule.
A display name is not a verified identity.
bind-owner connects the saved Hub owner's stable Google identity by posting one
BellOx setup comment on README. Use it explicitly for a Hub created before this
binding was available. It keeps the current access list and reuses an existing
binding; an uncertain write is retained and never repeated automatically.
Exit status: 0 done, 2 no finished Hub or no list yet (see the hint), 1 error.`;

type AutomationDependencies = {
  ensureDaemon?: typeof ensureDaemonRunning;
  automationAction?: typeof daemonAutomationAction;
  executable?: string;
  cliPath?: string;
};

/** One schedule, tagged bellox-access-sync, runs `bellox access sync --once` every 5 minutes. */
export async function ensureAccessSyncAutomation(home: string, dependencies: AutomationDependencies = {}): Promise<{ automation: HappyHerdAutomation; reused: boolean }> {
  // Only explicit recurring sync uses the existing automation service. Reading
  // access or syncing once must never initialize that runtime.
  const action = dependencies.automationAction ?? (await import('@/daemon/controlClient')).daemonAutomationAction;
  const input: HappyHerdAutomationCreateInput = {
    name: 'Hub access sync',
    kind: 'scheduled',
    rail: 'exec',
    executable: dependencies.executable ?? process.execPath,
    arguments: [dependencies.cliPath ?? join(projectPath(), 'bin', 'bellox.mjs'), 'access', 'sync', '--once', '--json'],
    workspace: home,
    schedule: SYNC_SCHEDULE,
    timezone: 'UTC',
    status: 'active',
    tags: [ACCESS_SYNC_TAG],
  };
  await (dependencies.ensureDaemon ?? (await import('@/daemon/ensureDaemonRunning')).ensureDaemonRunning)();
  const listing = await action('list');
  if (!Array.isArray(listing?.automations)) throw new Error('The daemon returned an invalid automation list.');
  const matches = (listing.automations as HappyHerdAutomation[]).filter((automation) => automation.tags.includes(ACCESS_SYNC_TAG));
  if (matches.length > 1) throw new Error(`More than one schedule is tagged ${ACCESS_SYNC_TAG}; keep one, then run bellox access sync again.`);
  const [existing] = matches;
  if (!existing) return { automation: await action('create', { input }), reused: false };
  if (existing.rail !== 'exec' || existing.kind !== 'scheduled' || existing.executable !== input.executable || existing.workspace !== home
    || JSON.stringify(existing.arguments) !== JSON.stringify(input.arguments) || existing.schedule !== input.schedule || existing.timezone !== input.timezone) {
    throw new Error(`The schedule tagged ${ACCESS_SYNC_TAG} runs a different command or schedule; check it with bellox automation list before changing it.`);
  }
  return { automation: existing.status === 'active' ? existing : await action('resume', { id: existing.id }), reused: true };
}

function listText({ authors, owner, source }: AllowedAuthors): string {
  if (source === 'owner-default') return `Only you (${owner}): the README of your ${HUB_TITLE} has no "${AUTHORS_HEADING}" list.`;
  if (authors.length === 0) return `Nobody: the "${AUTHORS_HEADING}" list in the README of your ${HUB_TITLE} is empty, so comments reach no agent.`;
  return [`Who may trigger agents, from the README of your ${HUB_TITLE}:`, ...authors.map((name) => `- ${name}`)].join('\n');
}

export async function handleAccessCommand(args: string[], home = belloxHome(), dependencies: AutomationDependencies = {}): Promise<number> {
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
  const schedule = once ? undefined : await ensureAccessSyncAutomation(home, dependencies);
  print({ added, ...shown(result.value), ...(note ? { note } : {}), ...(schedule ? { schedule: { id: schedule.automation.id, reused: schedule.reused } } : {}) }, [
    added.length > 0 ? `Added to the list: ${added.map(({ name, email }) => `${name} (${email})`).join(', ')}` : 'Nobody new to add.',
    ...(note ? [note] : []),
    listText(result.value),
    ...(schedule ? [`Schedule: every 5 minutes (${schedule.automation.id}, ${schedule.reused ? 'kept' : 'created'}).`] : []),
  ].join('\n'));
  return 0;
}
