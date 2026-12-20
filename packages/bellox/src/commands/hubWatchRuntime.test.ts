import { createEnvelope, type HappyHerdAutomation } from '@happyherd/wire';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import * as persistence from '@/persistence';
import * as daemon from '@/daemon/controlClient';
import type { inspectLocalSession } from '@/daemon/localSessionClient';
import { ensureHubWatchAutomation, findHubOldBlue, HUB_WATCH_AUTOMATION_TAG, inspectHubSession, sendHubMessage } from './hubWatchRuntime';

afterEach(() => vi.restoreAllMocks());

function automationFixture() {
  const automations: HappyHerdAutomation[] = [];
  const ensureDaemon = vi.fn(async () => undefined);
  const automationAction = vi.fn(async (action: string, options: { input?: unknown; id?: string } = {}) => {
    if (action === 'list') return { automations };
    if (action === 'resume') {
      const existing = automations.find(automation => automation.id === options.id)!;
      existing.status = 'active';
      return existing;
    }
    const created = {
      ...options.input as object, schemaVersion: 4, runtimeOwner: 'happyherd', machineId: 'machine-test',
      id: '00000000-0000-4000-8000-000000000001', createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z', lastRunAt: null, lastScheduledAt: null,
    } as HappyHerdAutomation;
    automations.push(created);
    return created;
  });
  return { automations, dependencies: { ensureDaemon, automationAction, executable: '/runtime/node', cliPath: '/runtime/bin/bellox.mjs' } };
}

describe('Hub session runtime', () => {
  it('the default OldBlue reader uses the account GET and never calls ensure or a write API', async () => {
    const credentials = vi.spyOn(persistence, 'readCredentials').mockResolvedValue({
      token: 'fixture-token', encryption: { type: 'legacy', secret: new Uint8Array(32) },
    });
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: { session: { id: 'existing-account-oldblue' } } });
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('No account writes permitted'));
    const ensure = vi.spyOn(daemon, 'ensureDaemonAssistant').mockRejectedValue(new Error('No session creation permitted'));
    await expect(findHubOldBlue()).resolves.toEqual({ sessionId: 'existing-account-oldblue' });
    expect(get).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/v1\/sessions\/default-assistant$/),
      expect.objectContaining({ headers: { Authorization: 'Bearer fixture-token' } }));
    expect(post).not.toHaveBeenCalled();
    expect(ensure).not.toHaveBeenCalled();
    credentials.mockResolvedValue(null);
    await expect(findHubOldBlue()).rejects.toThrow('bellox setup');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('reads the reserved account identity without ensuring or creating a session', async () => {
    const read = vi.fn(async () => ({ id: 'existing-oldblue' }));
    await expect(findHubOldBlue(read)).resolves.toEqual({ sessionId: 'existing-oldblue' });
    expect(read).toHaveBeenCalledExactlyOnceWith();
  });

  it('fails closed for a missing or malformed OldBlue identity', async () => {
    for (const value of [null, { id: '' }, { id: ' ' }]) {
      await expect(findHubOldBlue(async () => value)).rejects.toThrow('bellox oldblue ensure');
    }
    await expect(findHubOldBlue(async () => { throw new Error('Account lookup failed'); })).rejects.toThrow('Account lookup failed');
  });

  it('reads at most 100 messages and returns only grouped root-assistant text', async () => {
    const signal = new AbortController().signal;
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(signal);
    const receipt: Awaited<ReturnType<typeof inspectLocalSession>> = {
      schemaVersion: 1, type: 'session-inspection', recent: true, limit: 100,
      session: { id: 'pm-session', active: true, providerRunning: true, seq: 5, metadata: { path: '/workspace' } },
      messages: [
        { seq: 3, localId: null, createdAt: 3, content: { role: 'session', content: createEnvelope('agent', { t: 'text', text: 'Answer.' }, { turn: 'turn-one' }) } },
        { seq: 2, localId: 'request-one', createdAt: 2, content: { role: 'user', content: { type: 'text', text: 'Question.' } } },
      ],
    };
    const inspect = vi.fn(async () => receipt);
    await expect(inspectHubSession('pm-session', inspect)).resolves.toEqual({
      messages: [{ seq: 3, key: 'session:agent:turn-one', role: 'Assistant', text: 'Answer.' }],
    });
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ sessionId: 'pm-session', limit: 100 }, { signal });
    expect(timeout).toHaveBeenCalledExactlyOnceWith(15_000);
  });

  it('preserves the caller message identity and queued-but-stopped receipt', async () => {
    const signal = new AbortController().signal;
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(signal);
    const request = { sessionId: 'pm-session', messageId: 'comment-one', text: 'Question.' };
    const receipt = { schemaVersion: 1 as const, type: 'session-message' as const, success: false,
      status: 'queued' as const, sessionId: request.sessionId, messageId: request.messageId, seq: 7,
      error: 'Provider could not start' };
    const send = vi.fn(async () => receipt);
    await expect(sendHubMessage(request, send)).resolves.toBe(receipt);
    expect(send).toHaveBeenCalledExactlyOnceWith(request, { signal });
    expect(timeout).toHaveBeenCalledExactlyOnceWith(15_000);
  });
});

describe('Hub watch automation', () => {
  it('creates one fixed exec command and reuses it on the next registration', async () => {
    const { automations, dependencies } = automationFixture();
    const first = await ensureHubWatchAutomation('/home-fixture', dependencies);
    const second = await ensureHubWatchAutomation('/home-fixture', dependencies);
    expect(first.reused).toBe(false);
    expect(second).toEqual({ reused: true, automation: first.automation });
    expect(automations).toHaveLength(1);
    expect(dependencies.automationAction.mock.calls.filter(([action]) => action === 'create')).toEqual([
      ['create', { input: {
        name: 'Hub comments', kind: 'scheduled', rail: 'exec', executable: '/runtime/node',
        arguments: ['/runtime/bin/bellox.mjs', 'hub', 'watch', '--once', '--json'],
        workspace: '/home-fixture', schedule: '* * * * *', timezone: 'UTC', status: 'active',
        tags: [HUB_WATCH_AUTOMATION_TAG],
      } }],
    ]);
    expect(dependencies.ensureDaemon).toHaveBeenCalledTimes(2);
  });

  it('resumes its matching paused automation without creating another', async () => {
    const { automations, dependencies } = automationFixture();
    const first = await ensureHubWatchAutomation('/home-fixture', dependencies);
    first.automation.status = 'paused';
    await expect(ensureHubWatchAutomation('/home-fixture', dependencies)).resolves.toMatchObject({
      reused: true, automation: { status: 'active' },
    });
    expect(automations).toHaveLength(1);
    expect(dependencies.automationAction).toHaveBeenLastCalledWith('resume', { id: first.automation.id });
  });

  it('does not reuse an unrelated job that only shares its name', async () => {
    const { automations, dependencies } = automationFixture();
    const first = await ensureHubWatchAutomation('/home-fixture', dependencies);
    first.automation.tags = [];
    await expect(ensureHubWatchAutomation('/home-fixture', dependencies)).resolves.toMatchObject({ reused: false });
    expect(automations).toHaveLength(2);
  });

  it('rejects a tagged command mismatch or duplicate tags without repurposing jobs', async () => {
    const { automations, dependencies } = automationFixture();
    const first = await ensureHubWatchAutomation('/home-fixture', dependencies);
    await expect(ensureHubWatchAutomation('/different-home', dependencies)).rejects.toThrow('different command or schedule');
    automations.push({ ...first.automation, id: '00000000-0000-4000-8000-000000000002' });
    await expect(ensureHubWatchAutomation('/home-fixture', dependencies)).rejects.toThrow('More than one');
    expect(dependencies.automationAction.mock.calls.filter(([action]) => action !== 'list')).toHaveLength(1);
  });
});
