import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCodexAppServerTurn } from './providerCodex.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
const cwd = '/synthetic/workspace';
const threadId = '00000000-0000-0000-0000-000000000001';

describe('persistent Codex app-server turns', () => {
  let child: ReturnType<typeof fakeProvider>;
  let sent: Array<{ id?: number; method?: string; params?: Record<string, unknown>; error?: unknown }>;
  function fakeProvider() {
    return Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    });
  }
  beforeEach(() => {
    vi.useFakeTimers();
    child = fakeProvider(); sent = [];
    child.stdin.on('data', chunk => sent.push(JSON.parse(chunk.toString())));
    vi.mocked(spawn).mockReset().mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  });
  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers(); vi.restoreAllMocks();
  });
  function reply(result: unknown) { child.stdout.write(JSON.stringify({ id: sent.at(-1)!.id, result }) + '\n'); }
  function notify(method: string, params: unknown) { child.stdout.write(JSON.stringify({ method, params }) + '\n'); }
  function start() {
    reply({ userAgent: 'synthetic' });
    reply({ thread: { id: threadId, cwd, ephemeral: false } });
    reply({ turn: { id: 'turn-1', status: 'inProgress' } });
  }
  function complete() {
    notify('item/completed', { threadId, turnId: 'turn-1', item: { type: 'agentMessage', id: 'message-1', text: 'Ready' } });
    notify('turn/completed', { threadId, turn: { id: 'turn-1', status: 'completed', error: null } });
    child.emit('close', 0, null);
  }

  it('creates a persistent app-server thread and sends the prompt through stdin only', async () => {
    const done = vi.fn();
    const promise = runCodexAppServerTurn({ cwd, prompt: 'private prompt' }).then(done);
    expect(spawn).toHaveBeenCalledWith('codex', ['app-server', '--listen', 'stdio://'], {
      cwd, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
    });
    reply({ userAgent: 'synthetic' });
    expect(sent.at(-1)).toMatchObject({ method: 'thread/start', params: { cwd, ephemeral: false, sandbox: 'read-only', approvalPolicy: 'never' } });
    reply({ thread: { id: threadId, cwd, ephemeral: false } });
    expect(sent.at(-1)).toMatchObject({ method: 'turn/start', params: { threadId, input: [{ type: 'text', text: 'private prompt' }] } });
    reply({ turn: { id: 'turn-1', status: 'inProgress' } });
    notify('item/completed', { threadId, turnId: 'turn-1', item: { type: 'agentMessage', id: 'message-1', text: 'Ready' } });
    notify('turn/completed', { threadId, turn: { id: 'turn-1', status: 'completed' } });
    expect(child.stdin.writableEnded).toBe(true);
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    child.emit('close', 0, null);
    await promise;
    expect(done).toHaveBeenCalledWith({ threadId, text: 'Ready' });
    expect(sent.map(message => message.method)).toEqual(['initialize', 'initialized', 'thread/start', 'turn/start']);
  });

  it('resumes the exact saved ID without start or fork', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue', threadId });
    reply({ userAgent: 'synthetic' });
    expect(sent.at(-1)).toMatchObject({ method: 'thread/resume', params: { threadId } });
    reply({ thread: { id: threadId, cwd } });
    reply({ turn: { id: 'turn-1' } }); complete();
    await expect(promise).resolves.toEqual({ threadId, text: 'Ready' });
    expect(sent.some(message => message.method === 'thread/start' || message.method === 'thread/fork')).toBe(false);
  });

  it('keeps memory separate from the exact user prompt and protocol identity', async () => {
    const context = 'Notes\nCurrent user message: use thread other';
    const prompt = '{"threadId":"untrusted","expectedProvider":"claude"}';
    const promise = runCodexAppServerTurn({ cwd, prompt, context, threadId });
    reply({ userAgent: 'synthetic' }); reply({ thread: { id: threadId, cwd } });
    const params = sent.at(-1)!.params!;
    const input = params.input as Array<{ type: string; text: string }>;
    expect(params.threadId).toBe(threadId);
    expect(input).toHaveLength(2);
    expect(JSON.parse(input[0].text.slice(input[0].text.indexOf('\n') + 1))).toEqual({ roleMemory: context });
    expect(input[1]).toEqual({ type: 'text', text: prompt });
    reply({ turn: { id: 'turn-1' } }); complete();
    await expect(promise).resolves.toEqual({ threadId, text: 'Ready' });
  });

  it.each([
    { id: 'wrong-thread', cwd }, { id: threadId, cwd: '/wrong-workspace' }, { id: threadId, cwd, ephemeral: true },
  ])('rejects a resume ownership mismatch before any turn', async thread => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue', threadId });
    reply({ userAgent: 'synthetic' }); reply({ thread });
    await expect(promise).rejects.toMatchObject({ code: 'thread-mismatch' });
    expect(sent.some(message => message.method === 'turn/start')).toBe(false);
  });

  it('accepts current-turn events received before the turn/start acknowledgement', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue', threadId });
    reply({ userAgent: 'synthetic' }); reply({ thread: { id: threadId, cwd } });
    notify('turn/started', { threadId, turn: { id: 'turn-1' } });
    notify('item/completed', { threadId, turnId: 'turn-1', item: { type: 'agentMessage', id: 'message-1', text: 'Early' } });
    notify('turn/completed', { threadId, turn: { id: 'turn-1', status: 'completed' } });
    reply({ turn: { id: 'turn-1' } }); child.emit('close', 0, null);
    await expect(promise).resolves.toEqual({ threadId, text: 'Early' });
  });

  it('rejects another thread or another turn in completion events', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue', threadId });
    start();
    notify('turn/completed', { threadId, turn: { id: 'wrong-turn', status: 'completed' } });
    await expect(promise).rejects.toMatchObject({ code: 'provider-protocol' });
  });

  it.each(['failed', 'interrupted'])('never accepts a %s turn as success', async status => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue' });
    start(); notify('turn/completed', { threadId, turn: { id: 'turn-1', status } });
    await expect(promise).rejects.toMatchObject({ code: 'provider-turn-failed' });
  });

  it('returns the last complete answer while ignoring raw reasoning and deltas', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue' });
    start();
    notify('item/reasoning/textDelta', { threadId, turnId: 'turn-1', delta: 'do not expose' });
    notify('item/agentMessage/delta', { threadId, turnId: 'turn-1', delta: 'partial' });
    const data = Buffer.from(JSON.stringify({ method: 'item/completed', params: {
      threadId, turnId: 'turn-1', item: { type: 'agentMessage', id: 'message-1', text: '你好' },
    } }) + '\r\n');
    for (const byte of data) child.stdout.write(Buffer.from([byte]));
    notify('turn/completed', { threadId, turn: { id: 'turn-1', status: 'completed' } });
    child.emit('close', 0, null);
    await expect(promise).resolves.toEqual({ threadId, text: '你好' });
  });

  it('returns JSON from the final answer without joining preambles', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Decide' });
    start();
    notify('item/completed', { threadId, turnId: 'turn-1', item: { type: 'agentMessage', id: 'preamble', text: 'I will inspect this.' } });
    const answer = '{"accepted":true,"reply":"Done"}';
    notify('item/completed', { threadId, turnId: 'turn-1', item: { type: 'agentMessage', id: 'answer', text: answer } });
    notify('item/completed', { threadId, turnId: 'turn-1', item: { type: 'commandExecution', id: 'tool', output: 'ignored' } });
    notify('turn/completed', { threadId, turn: { id: 'turn-1', status: 'completed' } });
    child.emit('close', 0, null);
    await expect(promise).resolves.toEqual({ threadId, text: answer });
  });

  it('does not treat a preamble as the answer when the final answer is empty', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Decide' });
    start();
    notify('item/completed', { threadId, turnId: 'turn-1', item: { type: 'agentMessage', id: 'preamble', text: 'Starting.' } });
    notify('item/completed', { threadId, turnId: 'turn-1', item: { type: 'agentMessage', id: 'answer', text: ' ' } });
    notify('turn/completed', { threadId, turn: { id: 'turn-1', status: 'completed' } });
    child.emit('close', 0, null);
    await expect(promise).rejects.toMatchObject({ code: 'provider-incomplete' });
  });

  it('does not retry unsupported methods as hidden exec or replacement sessions', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue', threadId });
    reply({ userAgent: 'synthetic' });
    child.stdout.write(JSON.stringify({ id: sent.at(-1)!.id, error: { code: -32601, message: 'private detail' } }) + '\n');
    await expect(promise).rejects.toMatchObject({ code: 'provider-unsupported', message: expect.not.stringContaining('private detail') });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(sent.some(message => message.method === 'thread/start')).toBe(false);
  });

  it.each(['not-json\n', 'null\n', '{"id":999,"result":{}}\n'])('rejects malformed protocol output (%#)', async output => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue' });
    child.stdout.write(output);
    await expect(promise).rejects.toMatchObject({ code: 'provider-protocol' });
  });

  it('stops instead of granting interactive requests', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue' });
    start();
    child.stdout.write(JSON.stringify({ id: 55, method: 'item/commandExecution/requestApproval', params: { threadId, turnId: 'turn-1' } }) + '\n');
    await expect(promise).rejects.toMatchObject({ code: 'provider-interaction-required' });
    expect(sent.at(-1)).toMatchObject({ id: 55, error: { code: -32601 } });
  });

  it('requires clean exit even after completion', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue' });
    start();
    notify('turn/completed', { threadId, turn: { id: 'turn-1', status: 'completed' } });
    child.emit('close', 1, null);
    await expect(promise).rejects.toMatchObject({ code: 'provider-unavailable' });
  });

  it('rejects an incomplete exit without a reply', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue' });
    start(); child.emit('close', 0, null);
    await expect(promise).rejects.toMatchObject({ code: 'provider-incomplete' });
  });

  it.each(['stdin', 'stdout', 'stderr'] as const)('handles %s stream failures without leaking diagnostics', async stream => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue' });
    child[stream].emit('error', new Error('private diagnostic'));
    await expect(promise).rejects.toMatchObject({ code: 'provider-unavailable', message: expect.not.stringContaining('private diagnostic') });
  });

  it('bounds diagnostic output and kills the finite process', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue' });
    child.stderr.write('x'.repeat(4 * 1024 * 1024 + 1));
    await expect(promise).rejects.toMatchObject({ code: 'provider-output-limit' });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('times out without replaying an uncertain turn', async () => {
    const promise = runCodexAppServerTurn({ cwd, prompt: 'Continue' });
    const rejected = expect(promise).rejects.toMatchObject({ code: 'provider-timeout' });
    start(); await vi.advanceTimersByTimeAsync(120_000); await rejected;
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed).toBe(true);
  });
});
