import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerCodexDesktop } from './desktop.js';
import type { NativeSession } from './store.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
const session: NativeSession = {
  schemaVersion: 1, role: 'pm', projectId: 'sample', path: '/synthetic/workspace',
  threadId: '00000000-0000-0000-0000-000000000001',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};
const thread = { id: session.threadId, cwd: session.path, name: 'PM: sample' };

describe('Codex desktop metadata', () => {
  let child: ReturnType<typeof fakeProvider>;
  let sent: Array<{ id?: number; method: string; params: Record<string, unknown> }>;
  function fakeProvider() {
    return Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    });
  }
  beforeEach(() => {
    vi.useFakeTimers();
    child = fakeProvider();
    sent = [];
    child.stdin.on('data', chunk => sent.push(JSON.parse(chunk.toString())));
    vi.mocked(spawn).mockReset().mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  });
  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  function reply(result: unknown) {
    child.stdout.write(JSON.stringify({ id: sent.at(-1)!.id, result }) + '\n');
  }
  function close() { child.emit('close', 0, null); }
  function initialized() { reply({ userAgent: 'synthetic' }); }

  it('rejects a Claude binding before starting a Codex process', async () => {
    await expect(registerCodexDesktop({ ...session, provider: 'claude' })).rejects.toMatchObject({ code: 'provider-mismatch' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('rejects an invalid saved provider rather than assuming Codex', async () => {
    await expect(registerCodexDesktop({ ...session, provider: 'unknown' } as unknown as NativeSession))
      .rejects.toMatchObject({ code: 'invalid-record' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('names an existing thread, verifies it, and checks default history without creating a turn', async () => {
    const done = vi.fn();
    const result = registerCodexDesktop(session).then(done);
    expect(spawn).toHaveBeenCalledWith('codex', ['app-server', '--listen', 'stdio://'], {
      cwd: session.path, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
    });
    initialized();
    reply({ thread: { ...thread, name: null } });
    expect(sent.at(-1)).toMatchObject({ method: 'thread/name/set', params: { threadId: session.threadId, name: 'PM: sample' } });
    reply({});
    reply({ thread });
    reply({ data: [thread], nextCursor: null });
    expect(child.stdin.writableEnded).toBe(true);
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    close();
    await result;
    expect(done).toHaveBeenCalledWith({ threadId: session.threadId, name: 'PM: sample', history: 'listed', desktopVerified: false });
    expect(sent.map(item => item.method)).toEqual(['initialize', 'initialized', 'thread/read', 'thread/name/set', 'thread/read', 'thread/list']);
    expect(sent.filter(item => item.method === 'thread/read').every(item => item.params.includeTurns === false)).toBe(true);
    expect(sent.at(-1)!.params).not.toHaveProperty('sourceKinds');
  });

  it('does not relabel or recreate a named thread on repeat; reports filtered exec history honestly', async () => {
    const result = registerCodexDesktop(session);
    initialized();
    reply({ thread });
    reply({ data: [], nextCursor: null });
    close();
    await expect(result).resolves.toMatchObject({ history: 'not-listed', desktopVerified: false });
    expect(sent.map(item => item.method)).toEqual(['initialize', 'initialized', 'thread/read', 'thread/list']);
  });

  it('looks through paginated results rather than treating the first page as absent', async () => {
    const result = registerCodexDesktop(session);
    initialized(); reply({ thread });
    reply({ data: [], nextCursor: 'page-2' });
    expect(sent.at(-1)!.params.cursor).toBe('page-2');
    reply({ data: [thread], nextCursor: null }); close();
    await expect(result).resolves.toMatchObject({ history: 'listed' });
  });

  it('refuses a looping history cursor without claiming absence', async () => {
    const result = registerCodexDesktop(session);
    initialized(); reply({ thread });
    reply({ data: [], nextCursor: 'loop' }); reply({ data: [], nextCursor: 'loop' });
    await expect(result).rejects.toMatchObject({ code: 'desktop-history-incomplete' });
  });

  it.each([{ ...thread, id: 'another' }, { ...thread, cwd: '/elsewhere' }])('checks thread ownership before naming', async wrong => {
    const result = registerCodexDesktop(session);
    initialized(); reply({ thread: wrong });
    await expect(result).rejects.toMatchObject({ code: 'desktop-thread-mismatch' });
    expect(sent.some(item => item.method === 'thread/name/set')).toBe(false);
  });

  it('rejects a name which was acknowledged but not persisted', async () => {
    const result = registerCodexDesktop(session);
    initialized(); reply({ thread: { ...thread, name: null } }); reply({});
    reply({ thread: { ...thread, name: null } });
    await expect(result).rejects.toMatchObject({ code: 'desktop-name-mismatch' });
  });

  it('checks matching history metadata, not just a successful list response', async () => {
    const result = registerCodexDesktop(session);
    initialized(); reply({ thread }); reply({ data: [{ ...thread, name: 'wrong' }], nextCursor: null });
    await expect(result).rejects.toMatchObject({ code: 'desktop-thread-mismatch' });
  });

  it('sanitizes unsupported API errors and never falls back to a new session', async () => {
    const result = registerCodexDesktop(session);
    initialized();
    child.stdout.write(JSON.stringify({ id: sent.at(-1)!.id, error: { code: -32601, message: 'synthetic private account detail' } }) + '\n');
    await expect(result).rejects.toMatchObject({ code: 'desktop-unsupported', message: expect.not.stringContaining('private account') });
    expect(sent.some(item => item.method === 'thread/start')).toBe(false);
  });

  it.each(['not-json\n', 'null\n', '{"id":999,"result":{}}\n'])('rejects malformed or unrelated replies (%#)', async output => {
    const result = registerCodexDesktop(session);
    child.stdout.write(output);
    await expect(result).rejects.toMatchObject({ code: 'desktop-protocol' });
  });

  it('ignores notifications and decodes split UTF-8 JSON lines', async () => {
    const result = registerCodexDesktop(session);
    child.stdout.write('{"method":"notice","params":{}}\n');
    initialized();
    const data = Buffer.from(JSON.stringify({ id: sent.at(-1)!.id, result: { thread: { ...thread, preview: '你好' } } }) + '\r\n');
    for (const byte of data) child.stdout.write(Buffer.from([byte]));
    reply({ data: [thread], nextCursor: null }); close();
    await expect(result).resolves.toMatchObject({ history: 'listed' });
  });

  it('rejects incomplete process exit', async () => {
    const result = registerCodexDesktop(session);
    initialized(); close();
    await expect(result).rejects.toMatchObject({ code: 'desktop-incomplete' });
  });

  it('does not accept verified metadata followed by a failing process exit', async () => {
    const result = registerCodexDesktop(session);
    initialized(); reply({ thread }); reply({ data: [thread], nextCursor: null });
    child.emit('close', 1, null);
    await expect(result).rejects.toMatchObject({ code: 'desktop-unavailable' });
  });

  it.each(['stdin', 'stdout', 'stderr'] as const)('handles %s stream errors', async stream => {
    const result = registerCodexDesktop(session);
    child[stream].emit('error', new Error('synthetic private error'));
    await expect(result).rejects.toMatchObject({ code: 'desktop-unavailable' });
  });

  it('bounds diagnostics and stops a stalled child', async () => {
    const result = registerCodexDesktop(session);
    child.stderr.write('x'.repeat(4 * 1024 * 1024 + 1));
    await expect(result).rejects.toMatchObject({ code: 'desktop-output-limit' });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('times out even after metadata is verified if the child fails to close', async () => {
    const result = registerCodexDesktop(session);
    const rejected = expect(result).rejects.toMatchObject({ code: 'desktop-timeout' });
    initialized(); reply({ thread }); reply({ data: [thread], nextCursor: null });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    expect(child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed).toBe(true);
  });
});
