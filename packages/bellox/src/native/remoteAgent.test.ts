import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeRemoteAgent, type RemoteRequest } from './remoteAgent.js';
import { guardNativeLaunch } from './resource.js';
import { runClaudeTurn } from './claude.js';
import { runCodexTurn } from './codex.js';
import { NativeError } from './store.js';
import { handleWorkerCommand } from './workerCommand.js';
vi.mock('./codex.js', () => ({ runCodexTurn: vi.fn() }));
vi.mock('./claude.js', () => ({ runClaudeTurn: vi.fn() }));
vi.mock('./resource.js', async importOriginal => ({ ...await importOriginal<typeof import('./resource.js')>(), guardNativeLaunch: vi.fn() }));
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
// The destination's own opt-in file; the request carries the controller's target.
const optIn = (agents: Record<string, unknown>) =>
  writeFile(join(home, 'native', 'remote.json'), JSON.stringify({ schemaVersion: 1, agents }), { mode: 0o600 });
const runRecords = async () => readdir(join(home, 'native', 'remote-runs')).catch(() => []);
describe('one-shot remote agent CLI executor', () => {
  it('resumes only the selected authorized thread, persists the result and deduplicates', async () => {
    const first = await executeRemoteAgent(home, request);
    expect(first).toMatchObject({ requestId: 'request-a', pmThreadId: request.pmThreadId, text: 'Result.' });
    expect(await executeRemoteAgent(home, request)).toEqual(first);
    expect(runCodexTurn).toHaveBeenCalledTimes(1);
    expect(runCodexTurn).toHaveBeenCalledWith(expect.objectContaining({ cwd: home, threadId: request.agent.threadId }));
    expect(runClaudeTurn).not.toHaveBeenCalled();
    expect(guardNativeLaunch).toHaveBeenCalledTimes(1);
  });
  it('resumes a Claude Code agent when both machines name claude, and never starts Codex', async () => {
    const agent = { ...request.agent, provider: 'claude' as const };
    await optIn({ worker: agent });
    vi.mocked(runClaudeTurn).mockResolvedValue({ threadId: agent.threadId, text: 'Claude result.' });
    const claudeRequest = { ...request, agent };
    const first = await executeRemoteAgent(home, claudeRequest);
    expect(first).toMatchObject({ type: 'remote-worker-result', agent: { provider: 'claude' }, threadId: agent.threadId, text: 'Claude result.' });
    expect(await executeRemoteAgent(home, claudeRequest)).toEqual(first);
    expect(runClaudeTurn).toHaveBeenCalledTimes(1);
    expect(runClaudeTurn).toHaveBeenCalledWith({ cwd: home, threadId: agent.threadId, prompt: expect.stringContaining('"brief":"Bounded task."') });
    expect(runCodexTurn).not.toHaveBeenCalled();
  });
  it.each([['codex', 'claude'], ['claude', 'codex']] as const)(
    'refuses a %s target when this machine opted in its agent as %s, before any engine runs', async (controller, destination) => {
      await optIn({ worker: { ...request.agent, provider: destination } });
      await expect(executeRemoteAgent(home, { ...request, agent: { ...request.agent, provider: controller } }))
        .rejects.toMatchObject({ code: 'remote-identity' });
      expect(runCodexTurn).not.toHaveBeenCalled(); expect(runClaudeTurn).not.toHaveBeenCalled();
      expect(guardNativeLaunch).not.toHaveBeenCalled(); expect(await runRecords()).toEqual([]);
    });
  it.each(['no agents entry', 'an entry for another agent only'])('refuses a target this machine did not opt in (%s)', async entry => {
    await optIn(entry === 'no agents entry' ? {} : { other: { ...request.agent, agentId: 'other' } });
    for (const provider of ['codex', 'claude'] as const) {
      await expect(executeRemoteAgent(home, { ...request, agent: { ...request.agent, provider } }))
        .rejects.toMatchObject({ code: 'remote-config' });
    }
    expect(runCodexTurn).not.toHaveBeenCalled(); expect(runClaudeTurn).not.toHaveBeenCalled();
    expect(await runRecords()).toEqual([]);
  });
  it('refuses an engine other than codex or claude on either machine', async () => {
    await expect(executeRemoteAgent(home, { ...request, agent: { ...request.agent, provider: 'other' as 'codex' } }))
      .rejects.toMatchObject({ code: 'remote-config' });
    await optIn({ worker: { ...request.agent, provider: 'other' } });
    await expect(executeRemoteAgent(home, request)).rejects.toMatchObject({ code: 'remote-config' });
    expect(runCodexTurn).not.toHaveBeenCalled(); expect(runClaudeTurn).not.toHaveBeenCalled();
  });
  it('keeps a failed Claude Code turn uncertain and never falls back to Codex', async () => {
    const agent = { ...request.agent, provider: 'claude' as const };
    await optIn({ worker: agent });
    vi.mocked(runClaudeTurn).mockRejectedValue(new NativeError('claude-unavailable', 'Could not start installed Claude Code.'));
    await expect(executeRemoteAgent(home, { ...request, agent })).rejects.toMatchObject({ code: 'claude-unavailable' });
    await expect(executeRemoteAgent(home, { ...request, agent })).rejects.toMatchObject({ code: 'remote-uncertain' });
    expect(runClaudeTurn).toHaveBeenCalledTimes(1); expect(runCodexTurn).not.toHaveBeenCalled();
  });
  it('answers the fixed SSH command with a retry-safe refusal when the engines differ', async () => {
    const printed: string[] = [];
    const claudeRequest = { ...request, agent: { ...request.agent, provider: 'claude' } };
    const code = await handleWorkerCommand(['worker', 'remote-run', '--json'], { home,
      readStdin: async () => JSON.stringify(claudeRequest), print: line => printed.push(line), error: line => printed.push(line) });
    expect(code).toBe(1);
    expect(printed.map(line => JSON.parse(line))).toEqual([{ schemaVersion: 1, type: 'remote-worker-refused',
      requestId: 'request-a', code: 'remote-identity', retrySafe: true }]);
    expect(runCodexTurn).not.toHaveBeenCalled(); expect(runClaudeTurn).not.toHaveBeenCalled();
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
