import { join } from 'node:path';
import type { HappyHerdAutomation, HappyHerdAutomationCreateInput } from '@happyherd/wire';
import { daemonAutomationAction } from '@/daemon/controlClient';
import { ensureDaemonRunning } from '@/daemon/ensureDaemonRunning';
import { inspectLocalSession, sendLocalSessionMessage, type LocalSessionSendRequest } from '@/daemon/localSessionClient';
import { projectPath } from '@/projectPath';
import { DefaultAssistantApi } from '@/api/defaultAssistant';
import { readCredentials } from '@/persistence';
import { groupRootAssistantMessages } from './sideChatContext';

export const HUB_WATCH_AUTOMATION_TAG = 'bellox-hub-watch';
const HUB_SESSION_REQUEST_TIMEOUT_MS = 15_000;

/** Read the account's reserved OldBlue identity; watching never creates or replaces a session. */
export async function findHubOldBlue(read = async (): Promise<{ id: string } | null> => {
  const credentials = await readCredentials();
  if (!credentials) throw new Error('BellOx is not signed in. Run bellox setup before watching.');
  return new DefaultAssistantApi(credentials).get();
}): Promise<{ sessionId: string }> {
  const existing = await read();
  if (typeof existing?.id !== 'string' || !existing.id.trim()) {
    throw new Error('OldBlue is unavailable. Run bellox oldblue ensure before watching Projects.');
  }
  return { sessionId: existing.id };
}

export async function inspectHubSession(sessionId: string, inspect = inspectLocalSession) {
  const receipt = await inspect({ sessionId, limit: 100 }, { signal: AbortSignal.timeout(HUB_SESSION_REQUEST_TIMEOUT_MS) });
  return { messages: groupRootAssistantMessages(receipt.messages) };
}

export function sendHubMessage(request: LocalSessionSendRequest, send = sendLocalSessionMessage) {
  return send(request, { signal: AbortSignal.timeout(HUB_SESSION_REQUEST_TIMEOUT_MS) });
}

type AutomationDependencies = {
  ensureDaemon?: typeof ensureDaemonRunning;
  automationAction?: typeof daemonAutomationAction;
  executable?: string;
  cliPath?: string;
};

/** The caller holds the Hub lock while listing/creating its dedicated schedule. */
export async function ensureHubWatchAutomation(home: string, dependencies: AutomationDependencies = {}): Promise<{
  automation: HappyHerdAutomation;
  reused: boolean;
}> {
  const action = dependencies.automationAction ?? daemonAutomationAction;
  const input: HappyHerdAutomationCreateInput = {
    name: 'Hub comments',
    kind: 'scheduled',
    rail: 'exec',
    executable: dependencies.executable ?? process.execPath,
    arguments: [dependencies.cliPath ?? join(projectPath(), 'bin', 'bellox.mjs'), 'hub', 'watch', '--once', '--json'],
    workspace: home,
    schedule: '* * * * *',
    timezone: 'UTC',
    status: 'active',
    tags: [HUB_WATCH_AUTOMATION_TAG],
  };
  await (dependencies.ensureDaemon ?? ensureDaemonRunning)();
  const listing = await action('list');
  if (!Array.isArray(listing?.automations)) throw new Error('Daemon returned an invalid automation list');
  const matches = (listing.automations as HappyHerdAutomation[])
    .filter(automation => automation.tags.includes(HUB_WATCH_AUTOMATION_TAG));
  if (matches.length > 1) throw new Error('More than one Hub watch automation exists; keep one before enabling the watcher');
  const existing = matches[0];
  if (existing) {
    if (existing.rail !== 'exec' || existing.kind !== 'scheduled'
      || existing.executable !== input.executable || existing.workspace !== home
      || JSON.stringify(existing.arguments) !== JSON.stringify(input.arguments)
      || existing.schedule !== input.schedule || existing.timezone !== input.timezone) {
      throw new Error('The tagged Hub watch automation has a different command or schedule; inspect it before changing it');
    }
    return {
      automation: existing.status === 'active' ? existing : await action('resume', { id: existing.id }),
      reused: true,
    };
  }
  return { automation: await action('create', { input }), reused: false };
}
