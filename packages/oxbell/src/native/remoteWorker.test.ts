import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { startRemoteWorker, finishRemoteWorker, startCodexWorker } from './happyherdWorker.js';
import { NativeError, readSession, withSessionLock, writeSession } from './store.js';
import { runRemoteAgent, RemotePreflightError } from './remoteTransport.js';
import { guardNativeLaunch } from './resource.js';
import { runCodexAppServerTurn } from './providerCodex.js';
vi.mock('./remoteTransport.js', async importOriginal => ({ ...await importOriginal<typeof import('./remoteTransport.js')>(), runRemoteAgent: vi.fn() }));
vi.mock('./resource.js', () => ({ guardNativeLaunch: vi.fn() }));
vi.mock('./providerCodex.js', () => ({ runCodexAppServerTurn: vi.fn() }));
const pm = '00000000-0000-0000-0000-000000000001';
const thread = '00000000-0000-0000-0000-000000000003';
let home: string;
let input: { home: string; projectId: string; taskId: string; target: string; brief: string };
const start = () => startRemoteWorker(input);
const finish = (action: 'result' | 'accept' = 'result') => finishRemoteWorker({ ...input, action });
async function state() { const root = join(home, 'native', 'happyherd-workers'); return JSON.parse(await readFile(join(root, (await readdir(root))[0], 'worker.json'), 'utf8')); }
beforeEach(async () => {
  vi.resetAllMocks();
  home = await mkdtemp(join(tmpdir(), 'oxbell-remote-worker-'));
  const path = join(home, 'workspace'); await mkdir(path);
  const at = new Date().toISOString();
  await writeSession(home, { schemaVersion: 1, role: 'pm', projectId: 'project', path, threadId: pm, createdAt: at, updatedAt: at });
  await writeFile(join(home, 'native', 'remote.json'), JSON.stringify({ schemaVersion: 1, targets: {
    chosen: { sshHost: 'example.invalid', hostname: 'remote-host', user: 'operator', path: '/work/project', provider: 'codex', agentId: 'worker', threadId: thread },
  } }), { mode: 0o600 });
  input = { home, projectId: 'project', taskId: 'task', target: 'chosen', brief: 'Task $(literal) `literal` 中文' };
  vi.mocked(runRemoteAgent).mockImplementation(async (_target, request) => ({ ...request, type: 'remote-worker-result', threadId: thread, text: 'Remote result.' }));
  vi.mocked(runCodexAppServerTurn).mockResolvedValue({ threadId: pm, text: 'PM reviewed.' });
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });
describe('remote route reuses native worker ownership and lifecycle', () => {
  it('returns once to the original PM and accepts locally without archiving the remote agent', async () => {
    expect(await start()).toMatchObject({ sessionId: thread, status: 'ready', reused: false });
    expect(await start()).toMatchObject({ reused: true });
    await expect(finish('accept')).rejects.toMatchObject({ code: 'accept-not-ready' });
    expect(await finish()).toMatchObject({ status: 'delivered', text: 'PM reviewed.' });
    expect(await finish()).toMatchObject({ status: 'delivered' });
    expect(await finish('accept')).toMatchObject({ status: 'accepted' });
    expect(runRemoteAgent).toHaveBeenCalledTimes(1);
    expect(runCodexAppServerTurn).toHaveBeenCalledTimes(1);
    expect(runCodexAppServerTurn).toHaveBeenCalledWith(expect.objectContaining({ threadId: pm, cwd: join(home, 'workspace') }));
    expect(guardNativeLaunch).toHaveBeenCalledTimes(2);
  });
  it('blocks changed PM, target and route', async () => {
    await start();
    await expect(finishRemoteWorker({ ...input, target: 'elsewhere', action: 'result' })).rejects.toMatchObject({ code: 'owner-mismatch' });
    await expect(startCodexWorker(input)).rejects.toMatchObject({ code: 'route-mismatch' });
    const saved = (await readSession(home, 'project'))!;
    await writeSession(home, { ...saved, threadId: thread });
    await expect(finish()).rejects.toMatchObject({ code: 'owner-mismatch' });
    expect(runCodexAppServerTurn).not.toHaveBeenCalled();
  });
  it('never retries uncertain SSH execution', async () => {
    vi.mocked(runRemoteAgent).mockRejectedValue(new NativeError('remote-uncertain', 'lost receipt'));
    await expect(start()).rejects.toMatchObject({ code: 'create-uncertain' });
    await expect(start()).rejects.toMatchObject({ code: 'create-uncertain' });
    await expect(finish()).rejects.toMatchObject({ code: 'create-uncertain' });
    expect((await state()).state).toBe('creating'); expect(runRemoteAgent).toHaveBeenCalledTimes(1);
  });
  it('allows a confirmed pre-execution refusal to retry with the same request ID', async () => {
    vi.mocked(runRemoteAgent).mockRejectedValueOnce(new RemotePreflightError('remote-busy', 'busy'));
    await expect(start()).rejects.toMatchObject({ code: 'remote-busy' });
    const requestId = (await state()).messageId;
    expect((await state()).state).toBe('reserved');
    await start(); expect((await state()).messageId).toBe(requestId);
  });
  it('retains resource-refused starts and results for safe retry', async () => {
    vi.mocked(guardNativeLaunch).mockRejectedValueOnce(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'busy'));
    await expect(start()).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_EXCEEDED' });
    expect(runRemoteAgent).not.toHaveBeenCalled(); expect((await state()).state).toBe('reserved');
    await start();
    vi.mocked(guardNativeLaunch).mockRejectedValueOnce(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'busy'));
    await expect(finish()).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_EXCEEDED' });
    expect((await state()).state).toBe('ready'); expect(runCodexAppServerTurn).not.toHaveBeenCalled();
    await finish(); expect(runRemoteAgent).toHaveBeenCalledTimes(1);
  });
  it('checks the original PM lock before dispatch and honors it before delivery', async () => {
    await withSessionLock(home, 'project', async () => {
      await expect(start()).rejects.toMatchObject({ code: 'busy' });
    });
    expect(runRemoteAgent).not.toHaveBeenCalled(); await start();
    await withSessionLock(home, 'project', async () => { await expect(finish()).rejects.toMatchObject({ code: 'busy' }); });
    expect((await state()).state).toBe('ready'); expect(runCodexAppServerTurn).not.toHaveBeenCalled();
  });
  it('does not resend an uncertain PM delivery', async () => {
    await start(); vi.mocked(runCodexAppServerTurn).mockRejectedValue(new Error('lost response'));
    await expect(finish()).rejects.toMatchObject({ code: 'delivery-uncertain' });
    await expect(finish()).rejects.toMatchObject({ code: 'delivery-uncertain' });
    expect(runCodexAppServerTurn).toHaveBeenCalledTimes(1);
  });
});

describe('remote route runs the engine the target names', () => {
  const claudeTarget = { sshHost: 'example.invalid', hostname: 'remote-host', user: 'operator', path: '/work/project', provider: 'claude', agentId: 'worker', threadId: thread };
  const selectTarget = (target: Record<string, unknown>) =>
    writeFile(join(home, 'native', 'remote.json'), JSON.stringify({ schemaVersion: 1, targets: { chosen: target } }), { mode: 0o600 });
  it('sends a Claude Code target to the other machine, saves its engine and returns once to the PM', async () => {
    await selectTarget(claudeTarget);
    expect(await start()).toMatchObject({ sessionId: thread, status: 'ready', reused: false });
    expect(runRemoteAgent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider: 'claude', sshHost: 'example.invalid' }),
      expect.objectContaining({ agent: expect.objectContaining({ provider: 'claude', threadId: thread }) }), join(home, 'workspace'));
    expect(await state()).toMatchObject({ via: 'ssh', provider: 'claude', remoteTarget: { provider: 'claude' }, state: 'ready' });
    expect(await start()).toMatchObject({ reused: true });
    expect(await finish()).toMatchObject({ status: 'delivered', text: 'PM reviewed.' });
    expect(await finish('accept')).toMatchObject({ status: 'accepted' });
    expect(runRemoteAgent).toHaveBeenCalledTimes(1);
    // The PM keeps its own saved engine; the remote engine does not change it.
    expect(runCodexAppServerTurn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ threadId: pm }));
  });
  it('keeps the Codex target on Codex', async () => {
    await start();
    expect(runRemoteAgent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider: 'codex' }),
      expect.objectContaining({ agent: expect.objectContaining({ provider: 'codex' }) }), join(home, 'workspace'));
    expect(await state()).toMatchObject({ provider: 'codex', remoteTarget: { provider: 'codex' } });
  });
  it.each([['codex', 'claude'], ['claude', 'codex']])('refuses to move a %s task to %s when the target changes', async (from, to) => {
    await selectTarget({ ...claudeTarget, provider: from });
    vi.mocked(runRemoteAgent).mockRejectedValueOnce(new RemotePreflightError('remote-identity', 'refused'));
    await expect(start()).rejects.toMatchObject({ code: 'remote-identity' });
    expect((await state())).toMatchObject({ state: 'reserved', provider: from });
    await selectTarget({ ...claudeTarget, provider: to });
    await expect(start()).rejects.toMatchObject({ code: 'worker-mismatch' });
    expect(runRemoteAgent).toHaveBeenCalledTimes(1);
  });
  it('refuses a Claude Code target that is the Claude Code PM itself', async () => {
    const at = new Date().toISOString();
    await writeSession(home, { schemaVersion: 1, role: 'pm', projectId: 'claude-project', path: join(home, 'workspace'), provider: 'claude', threadId: thread, createdAt: at, updatedAt: at });
    await selectTarget(claudeTarget);
    await expect(startRemoteWorker({ ...input, projectId: 'claude-project' })).rejects.toMatchObject({ code: 'owner-mismatch' });
    expect(runRemoteAgent).not.toHaveBeenCalled();
  });
  it.each([
    ['no targets at all', {}],
    ['only another Codex target', { other: { ...claudeTarget, provider: 'codex' } }],
    ['only another Claude Code target', { other: claudeTarget }],
  ])('refuses a target missing from the controller\'s own file (%s) before connecting', async (_entry, targets) => {
    // The other machine may opt its agent in; the controller's own file must name the target too.
    await writeFile(join(home, 'native', 'remote.json'), JSON.stringify({ schemaVersion: 1, targets }), { mode: 0o600 });
    await expect(start()).rejects.toMatchObject({ code: 'remote-config' });
    expect(runRemoteAgent).not.toHaveBeenCalled();
    const root = join(home, 'native', 'happyherd-workers');
    for (const folder of await readdir(root)) expect(await readdir(join(root, folder))).not.toContain('worker.json');
  });
  it('rejects a saved task whose engine no longer matches its saved target', async () => {
    await selectTarget(claudeTarget);
    await start();
    const root = join(home, 'native', 'happyherd-workers');
    const record = join(root, (await readdir(root))[0], 'worker.json');
    await writeFile(record, JSON.stringify({ ...await state(), provider: 'codex' }), { mode: 0o600 });
    await expect(finish()).rejects.toMatchObject({ code: 'invalid-worker' });
    expect(runCodexAppServerTurn).not.toHaveBeenCalled();
  });
});
