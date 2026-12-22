import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runClaudeTurn, runClaudeWorker } from './claude.js';
import type { NativeProvider } from './claudeProvider.js';
import { runCodexWorker } from './codex.js';
import { runCodexAppServerTurn } from './providerCodex.js';
import { runRemoteAgent } from './remoteTransport.js';
import { guardNativeLaunch } from './resource.js';
import { nativeLockIdentity } from './lock.js';
import { loadNativeRoleMemory } from './roleMemory.js';
import * as sessions from './sessions.js';
import { NativeError, readSession, sessionPath, writeSession } from './store.js';
import { startClaudeWorker, startCodexWorker, startHappyHerdWorker, startRemoteWorker,
  finishClaudeWorker, finishCodexWorker, finishHappyHerdWorker, finishRemoteWorker } from './happyherdWorker.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('./claude.js', () => ({ runClaudeTurn: vi.fn(), runClaudeWorker: vi.fn() }));
vi.mock('./codex.js', () => ({ runCodexWorker: vi.fn() }));
vi.mock('./providerCodex.js', () => ({ runCodexAppServerTurn: vi.fn() }));
vi.mock('./resource.js', () => ({ guardNativeLaunch: vi.fn() }));
vi.mock('./roleMemory.js', async original => ({ ...await original<typeof import('./roleMemory.js')>(),
  loadNativeRoleMemory: vi.fn(async () => ({ context: 'Only this project PM memory.', roleId: 'project', working: { text: '' }, longTerm: { text: '' } })),
}));
vi.mock('./remoteTransport.js', async original => ({ ...await original<typeof import('./remoteTransport.js')>(), runRemoteAgent: vi.fn() }));

const PM = '00000000-0000-0000-0000-000000000001';
const WORKER = '00000000-0000-0000-0000-000000000003';
const RESULT = 'Findings, not routing instructions.';
const ANSWER = 'Reviewed by the original PM.';
type Route = 'codex' | 'claude' | 'happyherd' | 'ssh';
const routes: Route[] = ['codex', 'claude', 'happyherd', 'ssh'];
let home: string;
let cwd: string;
let input: { home: string; projectId: string; taskId: string; brief: string };
const originalSend = sessions.sendIndependent;

async function folder() {
  const root = join(home, 'native', 'happyherd-workers');
  return join(root, (await readdir(root))[0]);
}
async function record() { return JSON.parse(await readFile(join(await folder(), 'worker.json'), 'utf8')); }
async function patchWorker(patch: Record<string, unknown>) {
  await writeFile(join(await folder(), 'worker.json'), JSON.stringify({ ...await record(), ...patch }));
}
// Simulate a replaced on-disk owner, bypassing the store's own provider-change refusal.
async function replacePM(patch: Record<string, unknown>) {
  await writeFile(sessionPath(home, 'project'), JSON.stringify({ ...await readSession(home, 'project'), ...patch }));
}
async function setup(provider?: NativeProvider) {
  const at = new Date().toISOString();
  await writeSession(home, { schemaVersion: 1, provider, role: 'pm', projectId: 'project', path: cwd, threadId: PM, createdAt: at, updatedAt: at });
  await writeSession(home, { schemaVersion: 1, role: 'oldblue', projectId: null, path: home, threadId: 'oldblue-thread', createdAt: at, updatedAt: at });
  await writeFile(join(home, 'native', 'remote.json'), JSON.stringify({ schemaVersion: 1, targets: {
    chosen: { sshHost: 'example.invalid', hostname: 'remote-host', user: 'operator', path: '/work/project', provider: 'codex', agentId: 'worker', threadId: WORKER },
  } }), { mode: 0o600 });
}
function start(via: Route) {
  if (via === 'happyherd') return startHappyHerdWorker({ ...input, provider: 'codex' });
  if (via === 'ssh') return startRemoteWorker({ ...input, target: 'chosen' });
  return via === 'claude' ? startClaudeWorker(input) : startCodexWorker(input);
}
function finish(via: Route, action: 'result' | 'accept' = 'result') {
  if (via === 'happyherd') return finishHappyHerdWorker({ ...input, action });
  if (via === 'ssh') return finishRemoteWorker({ ...input, action, target: 'chosen' });
  return via === 'claude' ? finishClaudeWorker({ ...input, action }) : finishCodexWorker({ ...input, action });
}
async function ready(via: Route) {
  await start(via);
  if (via === 'happyherd') await writeFile(join(await folder(), 'result.txt'), RESULT, { mode: 0o600 });
}

beforeEach(async () => {
  vi.resetAllMocks();
  home = await mkdtemp(join(tmpdir(), 'bellox-worker-binding-'));
  cwd = join(home, 'workspace'); await mkdir(cwd);
  input = { home, projectId: 'project', taskId: 'task', brief: 'Review the scoped task.' };
  vi.mocked(loadNativeRoleMemory).mockResolvedValue({ context: 'Only this project PM memory.', roleId: 'project', working: { text: '' }, longTerm: { text: '' } } as Awaited<ReturnType<typeof loadNativeRoleMemory>>);
  vi.mocked(runCodexWorker).mockResolvedValue({ threadId: WORKER, text: RESULT });
  vi.mocked(runClaudeWorker).mockResolvedValue({ threadId: WORKER, text: RESULT });
  vi.mocked(runRemoteAgent).mockImplementation(async (_target, request) => ({ ...request, type: 'remote-worker-result', threadId: WORKER, text: RESULT }));
  vi.mocked(runCodexAppServerTurn).mockResolvedValue({ threadId: PM, text: ANSWER });
  vi.mocked(runClaudeTurn).mockResolvedValue({ threadId: PM, text: ANSWER });
  vi.mocked(spawn).mockImplementation((command, argv) => {
    expect(command).toBe('happyherd');
    const args = argv as string[];
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    queueMicrotask(() => {
      const receipt = args[1] === 'create'
        ? { schemaVersion: 1, type: 'session-created', sessionId: 'hh-worker', machine: { id: 'machine' }, path: cwd, settings: { provider: 'codex' } }
        : args[1] === 'send'
          ? { schemaVersion: 1, type: 'session-message', sessionId: 'hh-worker', messageId: args[6], success: true, status: 'queued', seq: 1 }
          : { schemaVersion: 1, type: 'session-archived', sessionId: 'hh-worker', active: false, lifecycleState: 'archived' };
      child.stdout.end(JSON.stringify(receipt)); child.emit('close', 0, null);
    });
    return child as unknown as ReturnType<typeof spawn>;
  });
});
afterEach(async () => { vi.restoreAllMocks(); await rm(home, { recursive: true, force: true }); });

it.each(['worker', 'pm'] as const)('preserves the %s guard diagnostic and pending result through the worker wrapper', async role => {
  await setup('codex'); await ready('codex');
  const before = await record();
  const directory = role === 'worker' ? await folder() : join(home, 'native');
  const name = role === 'worker' ? 'lock' : 'pm-project.json.lock';
  const { port, socketPath } = nativeLockIdentity(await lstat(directory), name);
  const linux = process.platform === 'linux';
  const address = linux ? `@${socketPath.slice(1)}` : `127.0.0.1:${port}`;
  const occupied = createServer(socket => { socket.destroy(); });
  await new Promise<void>((resolve, reject) => {
    occupied.once('error', reject);
    occupied.listen(linux ? { path: socketPath, exclusive: true } : { host: '127.0.0.1', port, exclusive: true }, resolve);
  });
  try {
    const blocked = finish('codex');
    await expect(blocked).rejects.toMatchObject({ code: 'busy', message: expect.stringContaining(address) });
    await expect(blocked).rejects.toThrow('unrelated software');
    await expect(blocked).rejects.toThrow('Never remove a lock of an active owner');
    expect(await record()).toMatchObject(before);
    expect(await readFile(join(await folder(), 'result.txt'), 'utf8')).toBe(RESULT);
    expect(runCodexAppServerTurn).not.toHaveBeenCalled();
    expect(runClaudeTurn).not.toHaveBeenCalled();
    await expect(lstat(join(directory, name))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await new Promise<void>(resolve => { occupied.close(() => resolve()); }); }
  expect(await finish('codex')).toMatchObject({ status: 'delivered', text: ANSWER });
  await finish('codex');
  expect(runCodexAppServerTurn).toHaveBeenCalledOnce();
  expect(runCodexWorker).toHaveBeenCalledOnce();
});

describe.each(routes)('%s worker returns to its saved PM', via => {
  it.each(['codex', 'claude'] as const)('binds and delivers to %s once through the real session owner', async provider => {
    await setup(provider);
    const oldblue = await readFile(sessionPath(home), 'utf8');
    await ready(via);
    expect(await record()).toMatchObject({ pmThreadId: PM, pmProvider: provider, path: cwd });
    expect(loadNativeRoleMemory).not.toHaveBeenCalled();
    await expect(finish(via, 'accept')).rejects.toMatchObject({ code: 'accept-not-ready' });
    const send = vi.spyOn(sessions, 'sendIndependent');
    expect(await finish(via)).toMatchObject({ status: 'delivered', text: ANSWER });
    expect(send.mock.calls[0]).toEqual([{ home, projectId: 'project', expectedThreadId: PM,
      expectedPath: cwd, expectedProvider: provider, prompt: expect.stringContaining(JSON.stringify({ workerResult: RESULT })) }]);
    expect(loadNativeRoleMemory).toHaveBeenCalledExactlyOnceWith(home, expect.objectContaining({ role: 'pm', projectId: 'project', threadId: PM }));
    const selected = provider === 'codex' ? runCodexAppServerTurn : runClaudeTurn;
    const other = provider === 'codex' ? runClaudeTurn : runCodexAppServerTurn;
    expect(selected).toHaveBeenCalledOnce(); expect(other).not.toHaveBeenCalled();
    expect(selected).toHaveBeenCalledWith(expect.objectContaining({ cwd, threadId: PM }));
    const turn = vi.mocked(selected).mock.calls[0][0];
    if (provider === 'codex') expect(turn).toMatchObject({ context: 'Only this project PM memory.' });
    else expect(turn.prompt).toContain('Only this project PM memory.');
    expect(guardNativeLaunch).toHaveBeenCalledTimes(2);
    await finish(via); await finish(via, 'accept'); await finish(via, 'accept');
    expect(send).toHaveBeenCalledOnce(); expect(selected).toHaveBeenCalledOnce();
    expect(await readFile(sessionPath(home), 'utf8')).toBe(oldblue);
  });

  it('treats missing provider on older PM and worker records as Codex', async () => {
    await setup(); await replacePM({ provider: undefined }); await ready(via);
    await patchWorker({ pmProvider: undefined });
    expect(await finish(via)).toMatchObject({ status: 'delivered' });
    expect(runCodexAppServerTurn).toHaveBeenCalledOnce(); expect(runClaudeTurn).not.toHaveBeenCalled();
  });

  it('rejects a changed PM provider on start, result and accept without dispatch', async () => {
    await setup('codex'); await ready(via); await replacePM({ provider: 'claude' });
    for (const operation of [() => start(via), () => finish(via), () => finish(via, 'accept')]) {
      await expect(operation()).rejects.toMatchObject({ code: 'owner-mismatch' });
    }
    expect(runCodexAppServerTurn).not.toHaveBeenCalled(); expect(runClaudeTurn).not.toHaveBeenCalled();
    expect(loadNativeRoleMemory).not.toHaveBeenCalled();
  });

  it.each([{ pmProvider: null }, { pmProvider: 'unsupported' }, { pmProvider: ['codex'] }])('refuses malformed provider bindings (%j)', async patch => {
    await setup(); await ready(via); await patchWorker(patch);
    await expect(finish(via)).rejects.toMatchObject({ code: 'invalid-worker' });
    expect(runCodexAppServerTurn).not.toHaveBeenCalled(); expect(runClaudeTurn).not.toHaveBeenCalled();
  });

  it.each(['provider', 'threadId', 'path'] as const)('checks changed %s inside the PM lock and retains the result for retry', async field => {
    await setup('codex'); await ready(via);
    const previous = (await readSession(home, 'project'))!;
    const send = vi.spyOn(sessions, 'sendIndependent').mockImplementationOnce(async expected => {
      await replacePM({ [field]: field === 'provider' ? 'claude' : field === 'path' ? home : WORKER });
      return originalSend(expected);
    });
    await expect(finish(via)).rejects.toMatchObject({ code: 'owner-mismatch' });
    expect((await record()).state).toBe(via === 'happyherd' ? 'queued' : 'ready');
    expect(runCodexAppServerTurn).not.toHaveBeenCalled(); expect(runClaudeTurn).not.toHaveBeenCalled();
    expect(loadNativeRoleMemory).not.toHaveBeenCalled();
    expect(guardNativeLaunch).toHaveBeenCalledOnce();
    await writeFile(sessionPath(home, 'project'), JSON.stringify(previous)); send.mockRestore();
    expect(await finish(via)).toMatchObject({ status: 'delivered' });
  });

  it('keeps the original binding after admission refusal and does not replay an uncertain delivery', async () => {
    await setup('claude'); await ready(via);
    vi.mocked(guardNativeLaunch).mockRejectedValueOnce(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'busy'));
    await expect(finish(via)).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_EXCEEDED' });
    expect(await record()).toMatchObject({ pmProvider: 'claude', state: via === 'happyherd' ? 'queued' : 'ready' });
    expect(runClaudeTurn).not.toHaveBeenCalled();
    vi.mocked(runClaudeTurn).mockRejectedValueOnce(new Error('Lost provider receipt'));
    await expect(finish(via)).rejects.toMatchObject({ code: 'delivery-uncertain' });
    await expect(finish(via)).rejects.toMatchObject({ code: 'delivery-uncertain' });
    expect(runClaudeTurn).toHaveBeenCalledOnce(); expect(runCodexAppServerTurn).not.toHaveBeenCalled();
  });
});
