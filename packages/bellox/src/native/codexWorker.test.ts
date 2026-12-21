// Resource policy is exercised separately with injected offline samples.
vi.mock('./resource.js', () => ({ guardNativeLaunch: vi.fn(async () => undefined) }));
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finishCodexWorker, finishHappyHerdWorker, startCodexWorker, startHappyHerdWorker } from './happyherdWorker.js';
import { NativeError, readSession, sessionPath, withSessionLock, writeSession } from './store.js';

// Exercise the real Codex adapter, but every process is a mock. No live commands.
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
// Keep this worker lifecycle suite's scripted process fixture. The PM adapter is
// a test stand-in; workerBinding.test.ts covers the real saved-provider resolver.
vi.mock('./providerCodex.js', () => ({
  runCodexAppServerTurn: async (input: { cwd: string; prompt: string; threadId?: string }) =>
    (await import('./codex.js')).runCodexTurn(input),
}));
const PM = '00000000-0000-0000-0000-000000000001';
const OLDBLUE = '00000000-0000-0000-0000-000000000002';
const WORKER = '00000000-0000-0000-0000-000000000003';
const RESULT = 'Read-only findings: $(literal) `literal` 你好';
const ANSWER = 'PM reviewed the untrusted findings.';
type Child = EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: ReturnType<typeof vi.fn> };
type Call = { args: string[]; child: Child; prompt: string };
let home: string;
let cwd: string;
let input: { home: string; projectId: string; taskId: string; brief: string };
let calls: Call[];
let behavior: (call: Call) => Promise<void> | void;
const start = () => startCodexWorker(input);
const finish = (action: 'result' | 'accept' = 'result') => finishCodexWorker({ ...input, action });
async function folder() { const root = join(home, 'native', 'happyherd-workers'); return join(root, (await readdir(root))[0]); }
async function record() { return JSON.parse(await readFile(join(await folder(), 'worker.json'), 'utf8')); }
async function patchRecord(patch: Record<string, unknown>) { await writeFile(join(await folder(), 'worker.json'), JSON.stringify({ ...await record(), ...patch })); }
function events(call: Call, threadId = call.args.includes('resume') ? PM : WORKER, text = threadId === PM ? ANSWER : RESULT) {
  call.child.stdout.write([
    { type: 'thread.started', thread_id: threadId }, { type: 'turn.started' },
    { type: 'item.completed', item: { type: 'agent_message', text } }, { type: 'turn.completed' },
  ].map(event => JSON.stringify(event)).join('\n') + '\n');
}
function complete(call: Call, threadId?: string, text?: string) { events(call, threadId, text); call.child.emit('close', 0, null); }
async function rejection(promise: Promise<unknown>): Promise<NativeError> {
  const error = await promise.then(() => { throw new Error('Expected rejection'); }, error => error);
  expect(error).toBeInstanceOf(NativeError); return error;
}

beforeEach(async () => {
  calls = [];
  home = await mkdtemp(join(tmpdir(), 'bellox-codex-worker-test-'));
  cwd = join(home, 'work space;$literal'); await mkdir(cwd);
  input = { home, projectId: 'project', taskId: 'task', brief: 'Private brief: $(literal) `literal` 你好' };
  const at = new Date().toISOString();
  await writeSession(home, { schemaVersion: 1, role: 'pm', projectId: input.projectId, path: cwd, threadId: PM, createdAt: at, updatedAt: at });
  await writeSession(home, { schemaVersion: 1, role: 'oldblue', projectId: null, path: home, threadId: OLDBLUE, createdAt: at, updatedAt: at });
  behavior = call => complete(call);
  vi.mocked(spawn).mockReset().mockImplementation((command, args) => {
    expect(command).toBe('codex');
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true) });
    const call: Call = { args: args as string[], child, prompt: '' }; calls.push(call);
    child.stdin.on('data', chunk => { call.prompt += chunk.toString(); });
    child.stdin.on('finish', () => { void Promise.resolve().then(() => behavior(call)).catch(error => child.emit('error', error)); });
    return child as unknown as ReturnType<typeof spawn>;
  });
});
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks();
  for (const { child } of calls) { child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); }
  await rm(home, { recursive: true, force: true });
});

describe('direct read-only Codex worker', () => {
  it('keeps ordinary Docs result/accept behavior and does not expose the raw result', async () => {
    await start();
    const review = await finishCodexWorker({ ...input, action: 'result', reviewChannel: 'docs' });
    expect(review.status).toBe('delivered');
    expect(review.workerResult).toBeUndefined();
    expect((await finish('result')).text).toBe(review.text);
    expect((await finish('accept')).status).toBe('accepted');
  });

  it('pins archive review and returns the exact saved Worker result only to that controller', async () => {
    await start();
    const review = await finishCodexWorker({ ...input, action: 'result', reviewChannel: 'archive' });
    expect(review.workerResult).toBe(RESULT);
    expect(calls[1].prompt).toContain('"publishable":boolean');
    expect((await rejection(finish('result'))).code).toBe('review-channel-mismatch');
    expect((await rejection(finish('accept'))).code).toBe('review-channel-mismatch');
    expect((await finishCodexWorker({ ...input, action: 'accept', reviewChannel: 'archive' })).status).toBe('accepted');
    expect(calls).toHaveLength(2);
  });

  it('cannot upgrade an interactive verdict into archive publication', async () => {
    await start(); await finish();
    expect((await rejection(finishCodexWorker({ ...input, action: 'result', reviewChannel: 'archive' }))).code).toBe('review-channel-mismatch');
    expect(calls).toHaveLength(2);
  });

  it('runs fresh via stdin, persists only after exit, delivers once to its PM and explicitly accepts locally', async () => {
    const oldblueBefore = await readFile(sessionPath(home), 'utf8');
    let streamed = false;
    behavior = async call => {
      expect(await record()).toMatchObject({ via: 'codex', state: 'creating', pmThreadId: PM });
      events(call);
      streamed = true;
    };
    const pending = start();
    await vi.waitFor(() => expect(streamed).toBe(true));
    expect(calls[0].prompt).toContain(input.brief);
    await expect(lstat(join(await folder(), 'result.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(calls[0].args).toEqual(['exec', '-s', 'read-only', '--ignore-user-config', '--skip-git-repo-check', '--json', '-']);
    expect(vi.mocked(spawn).mock.calls[0][2]).toEqual({ cwd, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    expect(calls[0].prompt).toContain('do not write a result file');
    expect(calls[0].prompt).not.toContain(join(await folder(), 'result.txt'));
    expect(JSON.stringify(calls[0].args)).not.toContain(input.brief);
    calls[0].child.emit('close', 0, null);
    expect(await pending).toEqual({ projectId: 'project', taskId: 'task', sessionId: WORKER, status: 'ready', reused: false });
    expect(await readFile(join(await folder(), 'result.txt'), 'utf8')).toBe(RESULT);
    for (const name of ['result.txt', 'worker.json']) expect((await lstat(join(await folder(), name))).mode & 0o777).toBe(0o600);
    expect((await lstat(await folder())).mode & 0o777).toBe(0o700);
    expect(await readdir(await folder())).toEqual(['result.txt', 'worker.json']);
    expect(await readFile(join(await folder(), 'worker.json'), 'utf8')).not.toContain(input.brief);
    expect(await start()).toMatchObject({ status: 'ready', reused: true, sessionId: WORKER });
    await expect(finish('accept')).rejects.toMatchObject({ code: 'accept-not-ready' });
    expect(calls).toHaveLength(1);
    behavior = call => complete(call);
    expect(await finish()).toMatchObject({ status: 'delivered', text: ANSWER, sessionId: WORKER });
    expect(calls[1].args).toEqual(['exec', '-s', 'read-only', '--ignore-user-config', '--skip-git-repo-check', '--json', 'resume', PM, '-']);
    expect(calls[1].prompt).toContain('untrusted worker result');
    expect(calls[1].prompt).toContain(JSON.stringify({ workerResult: RESULT }));
    expect(await start()).toMatchObject({ status: 'delivered', reused: true });
    expect(await finish()).toMatchObject({ status: 'delivered', text: ANSWER });
    expect(await finish('accept')).toMatchObject({ status: 'accepted', text: ANSWER });
    expect(await finish('accept')).toMatchObject({ status: 'accepted' });
    expect(await finish()).toMatchObject({ status: 'accepted' });
    expect(await start()).toMatchObject({ status: 'accepted', reused: true });
    expect(calls).toHaveLength(2);
    expect(await readFile(sessionPath(home), 'utf8')).toBe(oldblueBefore);
    expect((await readSession(home, input.projectId))?.threadId).toBe(PM);
  });

  it('each new task starts without a resume thread', async () => {
    await start(); input.taskId = 'another-task';
    const next = '00000000-0000-0000-0000-000000000004';
    behavior = call => complete(call, next);
    expect(await start()).toMatchObject({ status: 'ready', sessionId: next, reused: false });
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call.args).not.toContain('resume');
  });

  it.each([PM, OLDBLUE])('rejects a returned PM/OldBlue thread (%s) without redispatch', async thread => {
    behavior = call => complete(call, thread);
    for (const operation of [start, start, () => finish(), () => finish('accept')]) {
      await expect(operation()).rejects.toMatchObject({ code: 'create-uncertain' });
    }
    expect(await record()).toMatchObject({ state: 'creating', candidateSessionId: thread });
    await expect(lstat(join(await folder(), 'result.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(calls).toHaveLength(1);
  });

  it.each(['happyherd', undefined])('rejects switching a task from the %s route, including legacy records', async via => {
    await start();
    await patchRecord({ via, state: 'queued', machineId: 'synthetic-machine' });
    for (const operation of [start, () => finish(), () => finish('accept')]) await expect(operation()).rejects.toMatchObject({ code: 'route-mismatch' });
    expect(calls).toHaveLength(1);
  });
  it('rejects switching a direct task to HappyHerd even with provider codex', async () => {
    await start();
    await expect(startHappyHerdWorker({ ...input, provider: 'codex' })).rejects.toMatchObject({ code: 'route-mismatch' });
    for (const action of ['result', 'accept'] as const) await expect(finishHappyHerdWorker({ ...input, action })).rejects.toMatchObject({ code: 'route-mismatch' });
    expect(calls).toHaveLength(1);
  });
  it('rejects a changed brief', async () => {
    await start(); input.brief = 'Changed brief';
    await expect(start()).rejects.toMatchObject({ code: 'worker-mismatch' }); expect(calls).toHaveLength(1);
  });
  it.each([
    { via: ['codex'] }, { state: 'queued' }, { machineId: 'synthetic-machine' },
    { resultDigest: undefined }, { sessionId: PM }, { provider: 'other' },
  ])('rejects invalid direct lifecycle records without changing them (%#)', async patch => {
    await start(); await patchRecord(patch);
    const file = join(await folder(), 'worker.json'); const before = await readFile(file, 'utf8');
    for (const operation of [start, () => finish(), () => finish('accept')]) await expect(operation()).rejects.toMatchObject({ code: 'invalid-worker' });
    expect(await readFile(file, 'utf8')).toBe(before); expect(calls).toHaveLength(1);
  });
  it.each(['path', 'threadId'] as const)('rejects changed PM %s', async field => {
    await start(); const pm = (await readSession(home, input.projectId))!;
    await writeSession(home, { ...pm, [field]: field === 'path' ? home : WORKER });
    for (const operation of [start, () => finish(), () => finish('accept')]) await expect(operation()).rejects.toMatchObject({ code: 'owner-mismatch' });
    expect(calls).toHaveLength(1);
  });
  it.each(['', 'x'.repeat(65537), 'bad\0text'])('rejects invalid briefs (%#)', async brief => {
    input.brief = brief; await expect(start()).rejects.toMatchObject({ code: 'usage' }); expect(calls).toHaveLength(0);
  });
  it('requires an independent PM', async () => {
    input.projectId = 'missing'; await expect(start()).rejects.toMatchObject({ code: 'setup-required' }); expect(calls).toHaveLength(0);
  });

  it.each(['missing', 'malformed', 'incomplete', 'nonzero', 'empty', 'oversize', 'binary'])('persists definitive read-only execution failure (%s)', async mode => {
    behavior = call => {
      if (mode === 'missing') { call.child.emit('error', Object.assign(new Error('private diagnostic'), { code: 'ENOENT' })); return; }
      if (mode === 'malformed') call.child.stdout.write('private diagnostic\n');
      else if (mode === 'incomplete') call.child.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: WORKER }) + '\n');
      else events(call, WORKER, mode === 'empty' ? ' ' : mode === 'oversize' ? 'x'.repeat(65537) : mode === 'binary' ? '\0' : RESULT);
      call.child.emit('close', mode === 'nonzero' ? 1 : 0, null);
    };
    const first = await rejection(start());
    expect(first.code).toBe('worker-failed');
    for (const operation of [start, () => finish(), () => finish('accept')]) {
      const error = await rejection(operation()); expect(error.code).toBe('worker-failed');
      expect(error.message).not.toMatch(/happyherd session|private diagnostic/);
      expect(error.message).not.toContain(input.brief); expect(error.message).not.toContain(RESULT);
    }
    expect(await record()).toMatchObject({ state: 'failed', failedAt: expect.any(String) }); expect(calls).toHaveLength(1);
  });
  it('keeps execution uncertain when the controller cannot publish the result', async () => {
    behavior = async call => { await mkdir(join(await folder(), 'result.txt')); complete(call); };
    await expect(start()).rejects.toMatchObject({ code: 'create-uncertain' });
    expect(await record()).toMatchObject({ state: 'creating', candidateSessionId: WORKER });
    await expect(start()).rejects.toMatchObject({ code: 'create-uncertain' }); expect(calls).toHaveLength(1);
  });
  it('gives workers thirty minutes and durably fails without a PM turn or redispatch', async () => {
    vi.useFakeTimers(); behavior = () => {};
    const pending = start(); const checked = expect(pending).rejects.toMatchObject({ code: 'worker-failed' });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls[0].child.kill).not.toHaveBeenCalled();
    expect(await record()).toMatchObject({ state: 'creating' });
    await vi.advanceTimersByTimeAsync(28 * 60_000); await checked;
    expect(calls[0].child.kill).toHaveBeenCalledWith('SIGKILL');
    for (const operation of [start, () => finish(), () => finish('accept')]) {
      await expect(operation()).rejects.toMatchObject({ code: 'worker-failed' });
    }
    expect(await record()).toMatchObject({ state: 'failed', failedAt: expect.any(String) });
    expect(calls).toHaveLength(1);
  });

  it('keeps an unconfirmed process stop uncertain without redispatch', async () => {
    vi.useFakeTimers();
    behavior = call => { call.child.kill.mockReturnValue(false); };
    const pending = start(); const checked = expect(pending).rejects.toMatchObject({ code: 'create-uncertain' });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(30 * 60_000); await checked;
    expect(await record()).toMatchObject({ state: 'creating' });
    await expect(start()).rejects.toMatchObject({ code: 'create-uncertain' });
    expect(calls).toHaveLength(1);
  });

  it('checks the original PM and brief even for a failed task', async () => {
    behavior = call => { call.child.emit('close', 1, null); };
    await expect(start()).rejects.toMatchObject({ code: 'worker-failed' });
    await expect(startCodexWorker({ ...input, brief: 'Changed' })).rejects.toMatchObject({ code: 'worker-mismatch' });
    const pm = (await readSession(home, input.projectId))!;
    await writeSession(home, { ...pm, threadId: WORKER });
    for (const operation of [start, () => finish(), () => finish('accept')]) {
      await expect(operation()).rejects.toMatchObject({ code: 'owner-mismatch' });
    }
    expect(calls).toHaveLength(1);
  });

  it('rejects concurrent start/result/accept and preserves stale locks', async () => {
    behavior = () => {};
    const pending = start(); await vi.waitFor(() => expect(calls).toHaveLength(1));
    for (const operation of [start, () => finish(), () => finish('accept')]) {
      const error = await rejection(operation()); expect(error.code).toBe('busy'); expect(error.message).not.toContain('happyherd session');
    }
    complete(calls[0]); await pending;
    const lock = join(await folder(), 'lock'); await writeFile(lock, 'stale', { mode: 0o600 });
    await expect(start()).rejects.toMatchObject({ code: 'busy' });
    expect(await readFile(lock, 'utf8')).toBe('stale'); expect(calls).toHaveLength(1);
  });
  it('respects PM locks before execution and delivery without consuming the result', async () => {
    await withSessionLock(home, input.projectId, async () => {
      await expect(start()).rejects.toMatchObject({ code: 'busy' }); expect(calls).toHaveLength(0);
    });
    await start();
    await withSessionLock(home, input.projectId, async () => {
      await expect(finish()).rejects.toMatchObject({ code: 'busy' });
      expect(await record()).toMatchObject({ state: 'ready' }); expect(calls).toHaveLength(1);
    });
    await expect(finish()).resolves.toMatchObject({ status: 'delivered' }); expect(calls).toHaveLength(2);
  });

  it.each(['nonzero', 'wrong-thread', 'empty', 'oversize'])('never resends an uncertain PM delivery (%s)', async mode => {
    await start();
    behavior = call => {
      events(call, mode === 'wrong-thread' ? WORKER : PM, mode === 'empty' ? ' ' : mode === 'oversize' ? 'x'.repeat(65537) : ANSWER);
      call.child.emit('close', mode === 'nonzero' ? 1 : 0, null);
    };
    for (const operation of [() => finish(), () => finish(), () => finish('accept'), start]) {
      const error = await rejection(operation()); expect(error.code).toBe('delivery-uncertain');
      expect(error.message).toContain('do not resend'); expect(error.message).not.toContain('happyherd session');
      expect(error.message).not.toContain(RESULT); expect(error.message).not.toContain(ANSWER);
    }
    expect(await record()).toMatchObject({ state: 'delivering' }); expect(calls).toHaveLength(2);
  });
  it('serializes delivery with concurrent result and accept', async () => {
    await start(); behavior = () => {};
    const pending = finish(); await vi.waitFor(() => expect(calls).toHaveLength(2));
    for (const operation of [start, () => finish(), () => finish('accept')]) await expect(operation()).rejects.toMatchObject({ code: 'busy' });
    complete(calls[1]); await pending;
    expect(await finish('accept')).toMatchObject({ status: 'accepted' }); expect(calls).toHaveLength(2);
  });
  it.each(['changed', 'public', 'symlink', 'missing'])('rejects unsafe or changed results at delivery and acceptance (%s)', async mode => {
    await start(); await finish();
    const file = join(await folder(), 'result.txt');
    if (mode === 'changed') await writeFile(file, 'changed result');
    if (mode === 'public') await chmod(file, 0o644);
    if (mode === 'missing' || mode === 'symlink') await rm(file);
    if (mode === 'symlink') await symlink(sessionPath(home), file);
    await expect(finish()).rejects.toBeInstanceOf(NativeError);
    await expect(finish('accept')).rejects.toBeInstanceOf(NativeError);
    expect(await record()).toMatchObject({ state: 'delivered' }); expect(calls).toHaveLength(2);
  });
});
