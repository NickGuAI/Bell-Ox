import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleIndependentCommand, MAX_STDIN_BYTES, readStdin } from './command.js';
import { setupIndependent, sendIndependent, type TurnRunner } from './sessions.js';
import { readSession, sessionPath, withSessionLock } from './store.js';
import { nativeEvidenceInstructions, nativeWorkInstructions } from './onboarding.js';

vi.mock('./resource.js', () => ({ guardNativeLaunch: vi.fn(async () => ({ allowed: true })) }));

let root: string;
let home: string;
let path: string;
let turn: ReturnType<typeof vi.fn<TurnRunner>>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bellox-native-test-'));
  home = join(root, 'home');
  path = join(root, 'workspace');
  await mkdir(path);
  let serial = 0;
  turn = vi.fn<TurnRunner>(async input => ({ threadId: input.threadId ?? `thread-${++serial}`, text: 'Ready' }));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function invoke(args: string[], input = 'A project task') {
  const lines: string[] = [];
  const readStdin = vi.fn(async () => input);
  const done = handleIndependentCommand(args, { home, run: turn, readStdin,
    print: line => lines.push(line), error: line => lines.push(line) });
  return { done, lines, readStdin };
}

describe('independent CLI', () => {
  it('creates distinct roles, retries without new turns, and resumes the same PM from stdin', async () => {
    const args = ['setup', '--independent', '--project', 'project-a', '--path', path, '--json'];
    const first = invoke(args);
    expect(await first.done).toBe(0);
    const result = JSON.parse(first.lines[0]);
    expect(first.lines).toHaveLength(1);
    expect(result.oldblue.session.threadId).not.toBe(result.pm.session.threadId);
    expect(result.pm.session).toMatchObject({ role: 'pm', projectId: 'project-a', path });
    expect(turn.mock.calls[0][0].prompt).toContain('You are OldBlue');
    expect(turn.mock.calls[1][0].prompt).toContain('project manager for project "project-a"');
    expect(turn.mock.calls[0][0].cwd).not.toBe(path);
    const retry = invoke(args);
    expect(await retry.done).toBe(0);
    expect(JSON.parse(retry.lines[0])).toMatchObject({ oldblue: { created: false }, pm: { created: false } });
    expect(turn).toHaveBeenCalledTimes(2);
    const send = invoke(['pm', 'send', '--independent', '--project', 'project-a', '--json'], 'Keep this\nmessage exactly.');
    expect(await send.done).toBe(0);
    expect(send.readStdin).toHaveBeenCalledOnce();
    expect(turn.mock.calls[2][0]).toMatchObject({ cwd: path, threadId: result.pm.session.threadId, prompt: `${nativeEvidenceInstructions}\n\n${nativeWorkInstructions('pm')}\n\nKeep this\nmessage exactly.`, context: expect.any(String) });
    expect(JSON.parse(send.lines[0])).toMatchObject({ type: 'independent-pm-turn', threadId: result.pm.session.threadId, text: 'Ready' });
    expect((await stat(join(home, 'native'))).mode & 0o777).toBe(0o700);
    expect((await stat(sessionPath(home, 'project-a'))).mode & 0o777).toBe(0o600);
    expect(await readFile(sessionPath(home, 'project-a'), 'utf8')).not.toContain('Keep this');
  });

  it('keeps OldBlue-only setup useful and reuses it after a failed PM creation', async () => {
    const first = invoke(['setup', '--independent', '--json']);
    expect(await first.done).toBe(0);
    expect(JSON.parse(first.lines[0]).pm).toBeNull();
    turn.mockRejectedValueOnce(new Error('private provider diagnostics'));
    const failed = invoke(['setup', '--independent', '--project', 'project-a', '--path', path, '--json']);
    expect(await failed.done).toBe(1);
    expect(failed.lines.join('')).not.toContain('private provider diagnostics');
    expect(await readSession(home)).toMatchObject({ threadId: 'thread-1' });
    expect(await readSession(home, 'project-a')).toBeUndefined();
    const retried = await setupIndependent({ home, projectId: 'project-a', path }, turn);
    expect(retried.oldblue.created).toBe(false);
    expect(retried.pm?.created).toBe(true);
    expect(turn).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['setup', '--independent', '--project', '../escape', '--path', '/unused'],
    ['setup', '--independent', '--project', 'a'],
    ['setup', '--independent', '--project', 'a', '--path', 'relative'],
    ['setup', '--independent', '--path', '/unused'],
    ['setup', '--independent', '--provider', 'unknown'],
    ['pm', 'send', '--project', 'a', '--provider', 'claude'],
    ['setup', '--independent', '--independent'],
    ['pm', 'send', '--independent'],
    ['pm', 'send', '--independent', '--project', 'a', '--path', '/unused'],
    ['setup', '--independent', '--project', 'a', '--project', 'b'],
  ])('rejects invalid scope or arguments: %j', async (...args) => {
    const call = invoke([...args, '--json']);
    expect(await call.done).toBe(2);
    expect(turn).not.toHaveBeenCalled();
    expect(call.lines).toHaveLength(1);
  });

  it('shows help without state, stdin or provider access', async () => {
    const call = invoke(['pm', 'send', '--independent', '--help', '--json']);
    expect(await call.done).toBe(0);
    expect(JSON.parse(call.lines[0]).help).toContain('stdin');
    expect(call.readStdin).not.toHaveBeenCalled();
    expect(turn).not.toHaveBeenCalled();
    await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('accepts the default PM send spelling and resumes its saved thread', async () => {
    await setupIndependent({ home, projectId: 'a', path }, turn);
    const saved = await readSession(home, 'a');
    const call = invoke(['pm', 'send', '--project', 'a', '--json'], 'Continue');
    expect(await call.done).toBe(0);
    expect(JSON.parse(call.lines[0])).toMatchObject({ threadId: saved!.threadId, text: 'Ready' });
    expect(turn).toHaveBeenLastCalledWith({ cwd: path, threadId: saved!.threadId, prompt: `${nativeEvidenceInstructions}\n\n${nativeWorkInstructions('pm')}\n\nContinue`, context: expect.any(String) });
  });

  it('forwards the setup engine and preserves it when the next setup omits a choice', async () => {
    const first = invoke(['setup', '--independent', '--provider', 'claude', '--json']);
    expect(await first.done).toBe(0);
    expect(JSON.parse(first.lines[0]).oldblue.session).toMatchObject({ provider: 'claude' });
    const next = invoke(['setup', '--independent', '--json']);
    expect(await next.done).toBe(0);
    expect(JSON.parse(next.lines[0]).oldblue).toMatchObject({ created: false, session: { provider: 'claude' } });
    expect(turn).toHaveBeenCalledOnce();
  });

  it('refuses a missing workspace, changed workspace, empty message, and unknown PM', async () => {
    await expect(setupIndependent({ home, projectId: 'a', path: join(root, 'missing') }, turn)).rejects.toMatchObject({ code: 'invalid-workspace' });
    await setupIndependent({ home, projectId: 'a', path }, turn);
    await expect(setupIndependent({ home, projectId: 'a', path: root }, turn)).rejects.toMatchObject({ code: 'workspace-mismatch' });
    await expect(sendIndependent({ home, projectId: 'a', prompt: ' \n' }, turn)).rejects.toMatchObject({ code: 'usage' });
    await expect(sendIndependent({ home, projectId: 'unknown', prompt: 'hello' }, turn)).rejects.toMatchObject({ code: 'setup-required' });
    expect(turn).toHaveBeenCalledTimes(2);
  });

  it('rejects concurrent setup and same-PM turns while allowing other PMs', async () => {
    await setupIndependent({ home, projectId: 'a', path }, turn);
    await setupIndependent({ home, projectId: 'b', path }, turn);
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    turn.mockImplementationOnce(async input => { entered(); await gate; return { threadId: input.threadId!, text: 'done' }; });
    const running = sendIndependent({ home, projectId: 'a', prompt: 'first' }, turn);
    await started;
    try {
      await expect(sendIndependent({ home, projectId: 'a', prompt: 'second' }, turn)).rejects.toMatchObject({ code: 'busy' });
      await expect(setupIndependent({ home, projectId: 'a', path }, turn)).rejects.toMatchObject({ code: 'busy' });
      expect((await sendIndependent({ home, projectId: 'b', prompt: 'other project' }, turn)).threadId).toBe('thread-3');
    } finally { release(); await running; }
    expect((await sendIndependent({ home, projectId: 'a', prompt: 'after lock release' }, turn)).threadId).toBe('thread-2');
  });

  it('guards concurrent first creation and releases locks on errors', async () => {
    await withSessionLock(home, undefined, async () => {
      await expect(setupIndependent({ home }, turn)).rejects.toMatchObject({ code: 'busy' });
    });
    expect(turn).not.toHaveBeenCalled();
    turn.mockRejectedValueOnce(new Error('failure'));
    await expect(setupIndependent({ home }, turn)).rejects.toThrow('failure');
    await expect(setupIndependent({ home }, turn)).resolves.toMatchObject({ oldblue: { created: true } });
  });

  it('keeps malformed, wrong-role and symlinked records unchanged', async () => {
    await setupIndependent({ home, projectId: 'a', path }, turn);
    const file = sessionPath(home, 'a');
    await writeFile(file, '{broken');
    await expect(setupIndependent({ home, projectId: 'a', path }, turn)).rejects.toMatchObject({ code: 'invalid-record' });
    expect(await readFile(file, 'utf8')).toBe('{broken');
    const oldblue = await readSession(home);
    await writeFile(file, JSON.stringify(oldblue));
    await expect(sendIndependent({ home, projectId: 'a', prompt: 'task' }, turn)).rejects.toMatchObject({ code: 'invalid-record' });
    await rm(file);
    await symlink(sessionPath(home), file);
    await expect(sendIndependent({ home, projectId: 'a', prompt: 'task' }, turn)).rejects.toMatchObject({ code: 'unsafe-path' });
    expect(await readSession(home)).toEqual(oldblue);
    expect(turn).toHaveBeenCalledTimes(2);
  });

  it('rejects wrong thread IDs without changing a saved PM or aliasing OldBlue', async () => {
    await setupIndependent({ home, projectId: 'a', path }, turn);
    const saved = await readSession(home, 'a');
    turn.mockResolvedValueOnce({ threadId: 'different', text: 'unexpected' });
    await expect(sendIndependent({ home, projectId: 'a', prompt: 'task' }, turn)).rejects.toMatchObject({ code: 'thread-mismatch' });
    expect(await readSession(home, 'a')).toEqual(saved);
    turn.mockResolvedValueOnce({ threadId: 'thread-1', text: 'unexpected' });
    await expect(setupIndependent({ home, projectId: 'b', path }, turn)).rejects.toMatchObject({ code: 'thread-mismatch' });
    expect(await readSession(home, 'b')).toBeUndefined();
  });

  it('bounds streamed stdin by bytes and stops consuming on overflow', async () => {
    const atLimit = Buffer.alloc(MAX_STDIN_BYTES, 'x');
    expect(await readStdin((async function* () { yield atLimit; })())).toHaveLength(MAX_STDIN_BYTES);
    let consumedAfterOverflow = false;
    await expect(readStdin((async function* () {
      yield atLimit;
      yield 'é';
      consumedAfterOverflow = true;
    })())).rejects.toMatchObject({ code: 'usage' });
    expect(consumedAfterOverflow).toBe(false);
    const call = invoke(['pm', 'send', '--independent', '--project', 'a', '--json'], 'é'.repeat(MAX_STDIN_BYTES));
    expect(await call.done).toBe(2);
    expect(turn).not.toHaveBeenCalled();
    expect(JSON.parse(call.lines[0]).error).toContain('1 MiB');
  });
});
