import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import type { MachineControlClient } from '../commands/machine';
import type { LocalSessionInspectReceipt } from '../daemon/localSessionClient';
import { createGwscli } from '../google/gwscli.js';
import { rolePaths } from '../memory/roles.js';
import { handleProjectManagerCommand } from './command';

const directories: string[] = [];
export const projectId = 'fixture-project';
export const tabId = 't.pm_00000000000040008000000000000000';
export const header = 'PM: Fixture Project PM, session fixture-session.';

export function hubDocument(line?: string) {
  return { content: { revisionId: 'fixture-revision', tabs: line ? [{
    tabProperties: { tabId, title: 'Fixture Project' },
    documentTab: { body: { content: [{ paragraph: { elements: [{ textRun: { content: `${line}\n` } }] } }] } },
  }] : [] } };
}

export async function fixture(scenario: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'bellox-pm-command-test-'));
  directories.push(dir);
  const home = join(dir, 'home');
  const workspace = join(dir, 'work');
  await mkdir(workspace);
  const project = { id: projectId, name: 'Fixture Project', kind: 'work' };
  const role = rolePaths(home, projectId);
  let session = {
    id: 'fixture-session', active: true, projectId,
    metadata: { machineId: 'fixture-machine', path: workspace, commanderId: projectId,
      commanderName: 'Fixture Project PM', commanderPath: role.roleFile,
      commanderWorkspace: workspace, commanderAgentContextPath: join(role.root, 'agentcontext'),
      lifecycleState: 'running', isSuperSession: true },
  };
  const lifecycle: string[] = [];
  const client = {
    resolveProject: vi.fn(async () => project),
    setSessionProject: vi.fn(async () => session),
    resolveSession: vi.fn(async () => session),
    resolveMachine: vi.fn(async () => ({ id: 'fixture-machine', active: true, metadata: {} })),
    callMachineRpc: vi.fn(async () => {
      lifecycle.push('close-workers');
      return { type: 'side-chat-close-all', action: 'close-all', success: true,
        parentSessionId: session.id, total: 0, closed: 0, failed: 0, children: [] };
    }),
    killSession: vi.fn(async () => {
      lifecycle.push('stop-provider');
      session = { ...session, active: false, metadata: { ...session.metadata, lifecycleState: 'archived' } };
      return { success: true };
    }),
    deactivateSession: vi.fn(),
    updateSessionMetadata: vi.fn(),
  };
  const createLocalSession = vi.fn(async () => ({
    success: true as const, sessionId: session.id,
    machine: { id: 'fixture-machine', host: 'fixture', platform: 'linux' }, path: workspace,
    settings: { provider: 'codex' as const, model: null, effort: null, permission: null },
    commander: null, superSession: true as const,
  }));
  const inspect = vi.fn(async (): Promise<LocalSessionInspectReceipt> => ({
    schemaVersion: 1, type: 'session-inspection', recent: true, limit: 100,
    session: { ...session, providerRunning: session.active, seq: 7 },
    messages: [
      { seq: 3, localId: 'fixture-old-task', createdAt: 1, content: { role: 'user', content: { type: 'text', text: 'Earlier task.' } } },
      { seq: 7, localId: 'fixture-latest-task', createdAt: 3, content: { role: 'user', content: { type: 'text', text: 'Review this Project.' } } },
      { seq: 6, localId: 'fixture-assistant-reply', createdAt: 2, content: { role: 'assistant', content: { type: 'text', text: 'Ready.' } } },
    ],
  }));
  const createClient = vi.fn(async () => client as unknown as MachineControlClient);
  const readHub = vi.fn(async (): Promise<{ account: string; id: string; filled: boolean } | undefined> => (
    { id: 'fixture-hub', account: 'owner@example.com', filled: true }
  ));
  await writeFile(join(dir, 'scenario.json'), JSON.stringify({
    'people get_user_profile': { stdout: { emailAddress: 'owner@example.com', name: 'Owner' } },
    'docs read_doc': [
      { stdout: hubDocument() }, { stdout: hubDocument(header) },
      { stdout: hubDocument(header) }, { stdout: hubDocument(`Archived ${header}`) },
    ],
    'docs update_doc': { stdout: { replies: [{}, {}] } },
    ...scenario,
  }));
  const gwscli = createGwscli({ account: 'owner@example.com',
    executable: fileURLToPath(new URL('../google/testing/fake-gwscli.mjs', import.meta.url)),
    env: { ...process.env, FAKE_GWSCLI_DIR: dir },
  });
  const io = { home, readHub, gwscli,
    sessions: { createClient, createLocalSession, localSession: { inspect } },
  };
  return {
    home, workspace, io, client, createClient, createLocalSession, readHub, inspect, lifecycle,
    session: () => session,
    googleCalls: async (): Promise<string[][]> => {
      try { return (await readFile(join(dir, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    },
    run: async (args: string[]) => {
      const output: string[] = [];
      const code = await handleProjectManagerCommand([...args, '--json'], {
        ...io, print: value => output.push(value), error: value => output.push(value),
      });
      expect(output).toHaveLength(1);
      return { code, receipt: JSON.parse(output[0]) as Record<string, unknown> };
    },
  };
}

export async function cleanupFixtures(): Promise<void> {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
}
