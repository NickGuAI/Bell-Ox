import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeRemoteAgent, type RemoteRequest } from './remoteAgent.js';
import { guardNativeLaunch } from './resource.js';
import { runCodexTurn } from './codex.js';
import { NativeError } from './store.js';
vi.mock('./codex.js', () => ({ runCodexTurn: vi.fn() }));
vi.mock('./resource.js', () => ({ guardNativeLaunch: vi.fn() }));
let home: string;
let request: RemoteRequest;
beforeEach(async () => {
  vi.resetAllMocks();
  home = await mkdtemp(join(tmpdir(), 'bellox-remote-agent-'));
  await mkdir(join(home, 'native'), { mode: 0o700 });
  request = { schemaVersion: 1, requestId: 'request-a', projectId: 'project', taskId: 'task',
    pmThreadId: '00000000-0000-0000-0000-000000000001', brief: 'Bounded task.',
    agent: { agentId: 'worker', user: userInfo().username, hostname: hostname(), path: home,
      provider: 'codex', threadId: '00000000-0000-0000-0000-000000000003' } };
  await writeFile(join(home, 'native', 'remote.json'), JSON.stringify({ schemaVersion: 1, agents: { worker: request.agent } }), { mode: 0o600 });
  vi.mocked(runCodexTurn).mockResolvedValue({ threadId: request.agent.threadId, text: 'Result.' });
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });
describe('one-shot remote agent CLI executor', () => {
  it('resumes only the selected authorized thread, persists the result and deduplicates', async () => {
    const first = await executeRemoteAgent(home, request);
    expect(first).toMatchObject({ requestId: 'request-a', pmThreadId: request.pmThreadId, text: 'Result.' });
    expect(await executeRemoteAgent(home, request)).toEqual(first);
    expect(runCodexTurn).toHaveBeenCalledTimes(1);
    expect(runCodexTurn).toHaveBeenCalledWith(expect.objectContaining({ cwd: home, threadId: request.agent.threadId }));
    expect(guardNativeLaunch).toHaveBeenCalledTimes(1);
  });
  it('rejects a reused request ID with changed contents', async () => {
    await executeRemoteAgent(home, request);
    await expect(executeRemoteAgent(home, { ...request, brief: 'Changed task.' })).rejects.toMatchObject({ code: 'remote-conflict' });
    expect(runCodexTurn).toHaveBeenCalledTimes(1);
  });
  it.each(['user', 'hostname', 'path', 'threadId'] as const)('refuses a mismatched %s before invoking the agent', async field => {
    const changed = field === 'path' ? '/different-workspace' : field === 'threadId' ? request.pmThreadId : 'different';
    await expect(executeRemoteAgent(home, { ...request, agent: { ...request.agent, [field]: changed } })).rejects.toBeInstanceOf(NativeError);
    expect(runCodexTurn).not.toHaveBeenCalled();
  });
  it('refuses public configuration without executing', async () => {
    await chmod(join(home, 'native', 'remote.json'), 0o644);
    await expect(executeRemoteAgent(home, request)).rejects.toMatchObject({ code: 'remote-storage' });
    expect(runCodexTurn).not.toHaveBeenCalled();
  });
  it('retains an uncertain remote turn and refuses to execute it again', async () => {
    vi.mocked(runCodexTurn).mockRejectedValue(new Error('provider failed'));
    await expect(executeRemoteAgent(home, request)).rejects.toThrow();
    await expect(executeRemoteAgent(home, request)).rejects.toMatchObject({ code: 'remote-uncertain' });
    expect(runCodexTurn).toHaveBeenCalledTimes(1);
  });
  it('resource refusal allows the same request to retry without launching twice', async () => {
    vi.mocked(guardNativeLaunch).mockRejectedValueOnce(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'busy'));
    await expect(executeRemoteAgent(home, request)).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_EXCEEDED' });
    expect(runCodexTurn).not.toHaveBeenCalled();
    await executeRemoteAgent(home, request); expect(runCodexTurn).toHaveBeenCalledTimes(1);
  });
  it('does not allow concurrent turns on one remote agent', async () => {
    let release!: () => void;
    const running = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(runCodexTurn).mockImplementationOnce(async () => { await running; return { threadId: request.agent.threadId, text: 'Result.' }; });
    const first = executeRemoteAgent(home, request);
    await vi.waitFor(() => expect(runCodexTurn).toHaveBeenCalledTimes(1));
    await expect(executeRemoteAgent(home, { ...request, requestId: 'request-b' })).rejects.toMatchObject({ code: 'remote-busy' });
    release(); await first;
  });
});
