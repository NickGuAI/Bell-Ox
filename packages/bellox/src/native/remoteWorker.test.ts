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
  home = await mkdtemp(join(tmpdir(), 'bellox-remote-worker-'));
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
  it('holds the original PM lock for dispatch and honors it before delivery', async () => {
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
