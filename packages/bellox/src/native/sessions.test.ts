import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendIndependent, sendOldBlue, setupIndependent, type TurnRunner } from './sessions.js';
import { registerCodexDesktop } from './desktop.js';
import { nativeSessionRunner } from './provider.js';
import { ensureNativeRoleMemory, loadNativeRoleMemory } from './roleMemory.js';
import { NativeError, readSession, writeSession } from './store.js';

vi.mock('./desktop.js', () => ({ registerCodexDesktop: vi.fn() }));
vi.mock('./provider.js', () => ({ nativeSessionRunner: vi.fn() }));
vi.mock('./roleMemory.js', () => ({ ensureNativeRoleMemory: vi.fn(), loadNativeRoleMemory: vi.fn() }));

describe('persistent native roles', () => {
  let root: string;
  let home: string;
  let path: string;
  let codex: ReturnType<typeof vi.fn<TurnRunner>>;
  let claude: ReturnType<typeof vi.fn<TurnRunner>>;
  let memoryRevision: number;
  beforeEach(async () => {
    vi.clearAllMocks();
    root = await mkdtemp(join(tmpdir(), 'bellox-native-roles-'));
    home = join(root, 'bellox'); path = join(root, 'workspace'); await mkdir(path);
    let n = 0;
    codex = vi.fn<TurnRunner>(async input => ({ threadId: input.threadId ?? `codex-${++n}`, text: 'Ready' }));
    claude = vi.fn<TurnRunner>(async input => ({ threadId: input.threadId ?? `claude-${++n}`, text: 'Ready' }));
    vi.mocked(nativeSessionRunner).mockImplementation(provider => provider === 'codex' ? codex : claude);
    vi.mocked(registerCodexDesktop).mockReset().mockImplementation(async session => ({
      threadId: session.threadId, name: session.role === 'oldblue' ? 'OldBlue' : `PM: ${session.projectId}`,
      history: 'listed', desktopVerified: false,
    }));
    memoryRevision = 1;
    vi.mocked(loadNativeRoleMemory).mockImplementation(async (_home, session) => ({
      context: `Memory ${session.role}:${session.projectId ?? 'coordinator'} revision ${memoryRevision}`,
    } as Awaited<ReturnType<typeof loadNativeRoleMemory>>));
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('defaults to Codex, persists selection, and reuses both identities on setup retry', async () => {
    const first = await setupIndependent({ home, path, projectId: 'sample' });
    const repeat = await setupIndependent({ home, path, projectId: 'sample' });
    const other = await setupIndependent({ home, path, projectId: 'other' });
    expect(repeat.oldblue.session).toEqual(first.oldblue.session);
    expect(repeat.pm?.session).toEqual(first.pm?.session);
    expect(repeat.pm?.created).toBe(false);
    expect(other.pm?.session.threadId).not.toBe(first.pm?.session.threadId);
    expect(first.oldblue.session.provider).toBe('codex');
    expect(first.pm?.session.provider).toBe('codex');
    expect(codex).toHaveBeenCalledTimes(3);
    expect(claude).not.toHaveBeenCalled();
    expect(registerCodexDesktop).toHaveBeenCalledTimes(6);
    expect(ensureNativeRoleMemory).toHaveBeenCalledWith(home, first.oldblue.session);
    expect(ensureNativeRoleMemory).toHaveBeenCalledWith(home, first.pm?.session);
  });

  it('inherits Claude from OldBlue for a new PM and never registers it in Codex', async () => {
    await setupIndependent({ home, provider: 'claude' });
    const result = await setupIndependent({ home, path, projectId: 'sample' });
    expect(result.pm?.session.provider).toBe('claude');
    expect(claude).toHaveBeenCalledTimes(2);
    expect(codex).not.toHaveBeenCalled();
    expect(registerCodexDesktop).not.toHaveBeenCalled();
    expect(result.oldblue.desktop).toMatchObject({ history: 'unverified', status: 'unsupported', desktopVerified: false });
    expect(result.pm?.desktop).toMatchObject({ status: 'unsupported' });
  });

  it('allows an explicitly different PM provider without changing OldBlue', async () => {
    const first = await setupIndependent({ home });
    const result = await setupIndependent({ home, path, projectId: 'sample', provider: 'claude' });
    expect(result.oldblue.session).toEqual(first.oldblue.session);
    expect(result.pm?.session.provider).toBe('claude');
    const again = await setupIndependent({ home, path, projectId: 'sample' });
    expect(again.pm?.session).toEqual(result.pm?.session);
    await sendIndependent({ home, projectId: 'sample', prompt: 'Continue' });
    expect(claude).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: result.pm?.session.threadId }));
    expect(codex).toHaveBeenCalledTimes(1);
  });

  it('rejects changing a saved role provider before starting any more turns', async () => {
    await setupIndependent({ home, path, projectId: 'sample' });
    await expect(setupIndependent({ home, provider: 'claude' })).rejects.toThrow();
    await expect(setupIndependent({ home, path, projectId: 'sample', provider: 'claude' })).rejects.toThrow();
    expect(codex).toHaveBeenCalledTimes(2);
    expect(claude).not.toHaveBeenCalled();
  });

  it('keeps pre-provider-field records on Codex even when OldBlue is Claude', async () => {
    const first = await setupIndependent({ home, path, projectId: 'sample' });
    const { provider: _provider, ...legacy } = first.pm!.session;
    await writeSession(home, legacy);
    await writeSession(home, { ...first.oldblue.session, provider: 'claude' });
    const repeat = await setupIndependent({ home, path, projectId: 'sample' });
    expect(repeat.pm?.session).toEqual(legacy);
    await sendIndependent({ home, projectId: 'sample', prompt: 'Continue legacy' });
    expect(codex).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: legacy.threadId }));
    expect(claude).not.toHaveBeenCalled();
  });

  it.each(['codex', 'claude'] as const)('loads current own-role memory on every %s create and exact resume', async provider => {
    const first = await setupIndependent({ home, provider });
    const project = await setupIndependent({ home, path, projectId: 'sample' });
    const run = provider === 'codex' ? codex : claude;
    expect(run.mock.calls[0][0].prompt).toContain('Memory oldblue:coordinator revision 1');
    expect(run.mock.calls[1][0].prompt).toContain('Memory pm:sample revision 1');
    memoryRevision = 2;
    await expect(sendOldBlue({ home, prompt: 'coordinator message' })).resolves.toEqual({ threadId: first.oldblue.session.threadId, text: 'Ready' });
    expect(run).toHaveBeenLastCalledWith({ cwd: first.oldblue.session.path,
      threadId: first.oldblue.session.threadId, prompt: 'Memory oldblue:coordinator revision 2\n\nCurrent user message:\ncoordinator message' });
    await sendIndependent({ home, projectId: 'sample', prompt: 'project message' });
    expect(run).toHaveBeenLastCalledWith({ cwd: path,
      threadId: project.pm!.session.threadId, prompt: 'Memory pm:sample revision 2\n\nCurrent user message:\nproject message' });
  });

  it('keeps injected runners on creation and both sends without contacting real adapters', async () => {
    let n = 0;
    const run = vi.fn<TurnRunner>(async input => ({ threadId: input.threadId ?? `synthetic-${++n}`, text: 'Injected' }));
    await setupIndependent({ home, provider: 'claude' }, run);
    await setupIndependent({ home, path, projectId: 'sample', provider: 'codex' }, run);
    await sendOldBlue({ home, prompt: 'OldBlue' }, run);
    await sendIndependent({ home, projectId: 'sample', prompt: 'PM' }, run);
    expect(run).toHaveBeenCalledTimes(4);
    expect(nativeSessionRunner).not.toHaveBeenCalled();
    expect(registerCodexDesktop).not.toHaveBeenCalled();
    await setupIndependent({ home, path, projectId: 'sample' }, run, registerCodexDesktop);
    expect(registerCodexDesktop).toHaveBeenCalledTimes(1);
  });

  it('compares thread identity within a provider rather than across providers', async () => {
    const run: TurnRunner = async () => ({ threadId: 'same-id', text: 'Ready' });
    await setupIndependent({ home }, run);
    await expect(setupIndependent({ home, path, projectId: 'claude-pm', provider: 'claude' }, run)).resolves.toMatchObject({ pm: { created: true } });
    await expect(setupIndependent({ home, path, projectId: 'codex-pm' }, run)).rejects.toMatchObject({ code: 'thread-mismatch' });
  });

  it('rejects wrong-thread resumes and retains the saved identity', async () => {
    const first = await setupIndependent({ home });
    await expect(sendOldBlue({ home, prompt: 'Continue' }, async () => ({ threadId: 'other', text: 'wrong' })))
      .rejects.toMatchObject({ code: 'thread-mismatch' });
    expect(await readSession(home)).toEqual(first.oldblue.session);
  });

  it('holds the OldBlue lock while the turn is pending', async () => {
    await setupIndependent({ home });
    let finish!: (value: { threadId: string; text: string }) => void;
    let started!: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    const turn = sendOldBlue({ home, prompt: 'first' }, async input => {
      started();
      return new Promise(resolve => { finish = value => resolve({ ...value, threadId: input.threadId! }); });
    });
    await running;
    await expect(sendOldBlue({ home, prompt: 'second' })).rejects.toMatchObject({ code: 'busy' });
    finish({ threadId: 'unused', text: 'done' });
    await turn;
  });

  it('does not create sessions from send or an empty prompt', async () => {
    await expect(sendOldBlue({ home, prompt: 'hello' })).rejects.toMatchObject({ code: 'setup-required' });
    await expect(sendIndependent({ home, projectId: 'sample', prompt: 'hello' })).rejects.toMatchObject({ code: 'setup-required' });
    await expect(sendOldBlue({ home, prompt: ' ' })).rejects.toMatchObject({ code: 'usage' });
    expect(nativeSessionRunner).not.toHaveBeenCalled();
  });

  it.each(['desktop-unavailable', 'desktop-unsupported'])('keeps CLI setup usable when metadata fails with %s', async code => {
    vi.mocked(registerCodexDesktop).mockRejectedValueOnce(new NativeError(code, 'private diagnostic'));
    const first = await setupIndependent({ home });
    expect(first.oldblue.desktop).toMatchObject({ history: 'unverified', desktopVerified: false,
      status: code === 'desktop-unsupported' ? 'unsupported' : 'unavailable' });
    expect(first.oldblue.desktop?.reason).not.toContain('private diagnostic');
    const retry = await setupIndependent({ home });
    expect(retry.oldblue.session).toEqual(first.oldblue.session);
    expect(codex).toHaveBeenCalledTimes(1);
    await expect(sendOldBlue({ home, prompt: 'Still works' })).resolves.toMatchObject({ threadId: first.oldblue.session.threadId });
  });

  it('retains both sessions when PM metadata fails after OldBlue registration', async () => {
    vi.mocked(registerCodexDesktop).mockImplementationOnce(async session => ({ threadId: session.threadId, name: 'OldBlue', history: 'listed', desktopVerified: false }))
      .mockRejectedValueOnce(new NativeError('desktop-unavailable', 'unsupported'));
    const result = await setupIndependent({ home, path, projectId: 'sample' });
    expect(result.pm?.desktop?.status).toBe('unavailable');
    const retry = await setupIndependent({ home, path, projectId: 'sample' });
    expect(retry.pm?.session).toEqual(result.pm?.session);
    expect(codex).toHaveBeenCalledTimes(2);
  });

  it('reports a successfully checked absent thread as not-listed, without replacement', async () => {
    vi.mocked(registerCodexDesktop).mockImplementation(async session => ({ threadId: session.threadId, name: 'OldBlue', history: 'not-listed', desktopVerified: false }));
    const result = await setupIndependent({ home });
    expect(result.oldblue.desktop).toMatchObject({ history: 'not-listed', desktopVerified: false });
    await setupIndependent({ home });
    expect(codex).toHaveBeenCalledTimes(1);
  });
});
