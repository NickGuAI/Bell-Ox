import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendIndependent, sendOldBlue, setupIndependent, type TurnRunner } from './sessions.js';
import { registerCodexDesktop } from './desktop.js';
import { nativeSessionRunner } from './provider.js';
import { ensureNativeRoleMemory, loadNativeRoleMemory } from './roleMemory.js';
import { NativeError, readSession, sessionPath, writeSession } from './store.js';
import { guardNativeLaunch } from './resource.js';
import { refreshIndexedTopicCache } from '../memory/topicCache.js';
import { nativeEvidenceInstructions, nativeWorkInstructions } from './onboarding.js';

vi.mock('./desktop.js', () => ({ registerCodexDesktop: vi.fn() }));
vi.mock('./provider.js', () => ({ nativeSessionRunner: vi.fn() }));
vi.mock('./roleMemory.js', () => ({ ensureNativeRoleMemory: vi.fn(), loadNativeRoleMemory: vi.fn() }));
vi.mock('./resource.js', () => ({ guardNativeLaunch: vi.fn() }));
vi.mock('../memory/topicCache.js', () => ({ refreshIndexedTopicCache: vi.fn() }));

describe('persistent native roles', () => {
  let root: string;
  let home: string;
  let path: string;
  let codex: ReturnType<typeof vi.fn<TurnRunner>>;
  let claude: ReturnType<typeof vi.fn<TurnRunner>>;
  let memoryRevision: number;
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(guardNativeLaunch).mockReset().mockResolvedValue({ allowed: true } as Awaited<ReturnType<typeof guardNativeLaunch>>);
    vi.mocked(refreshIndexedTopicCache).mockReset().mockResolvedValue(undefined);
    root = await mkdtemp(join(tmpdir(), 'oxbell-native-roles-'));
    home = join(root, 'oxbell'); path = join(root, 'workspace'); await mkdir(path);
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
      roleId: session.projectId ?? 'oldblue', working: { text: '' }, longTerm: { text: '' },
    } as Awaited<ReturnType<typeof loadNativeRoleMemory>>));
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it.each(['codex', 'claude'] as const)('refreshes indexed page copies before a %s turn and refuses a failed refresh', async provider => {
    const setup = await setupIndependent({ home, path, projectId: 'sample', provider });
    const runner = provider === 'codex' ? codex : claude;
    const before = runner.mock.calls.length;
    vi.mocked(refreshIndexedTopicCache).mockImplementation(async () => {
      expect(runner.mock.calls).toHaveLength(before);
      throw new NativeError('memory-topic-unavailable', 'The indexed page is unavailable.');
    });
    await expect(sendIndependent({ home, projectId: 'sample', prompt: 'Read the indexed retry details.' }))
      .rejects.toMatchObject({ code: 'memory-topic-unavailable' });
    expect(runner.mock.calls).toHaveLength(before);
    expect((await readSession(home, 'sample'))?.threadId).toBe(setup.pm!.session.threadId);
  });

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

  it('refuses a direct store write that changes a saved provider and keeps the record unchanged', async () => {
    const result = await setupIndependent({ home });
    const before = await readFile(sessionPath(home), 'utf8');
    vi.mocked(ensureNativeRoleMemory).mockClear();
    await expect(writeSession(home, { ...result.oldblue.session, provider: 'claude' }))
      .rejects.toMatchObject({ code: 'provider-mismatch' });
    expect(await readFile(sessionPath(home), 'utf8')).toBe(before);
    expect(ensureNativeRoleMemory).not.toHaveBeenCalled();
    expect(codex).toHaveBeenCalledOnce();
    expect(claude).not.toHaveBeenCalled();
  });

  it.each([
    { expectedThreadId: 'another-thread' },
    { expectedPath: '/another/workspace' },
    { expectedProvider: 'claude' as const },
  ])('rejects stale trusted binding %j before memory, admission or any runner', async expected => {
    const result = await setupIndependent({ home, path, projectId: 'sample' });
    const injected = vi.fn<TurnRunner>();
    vi.mocked(guardNativeLaunch).mockClear();
    vi.mocked(loadNativeRoleMemory).mockClear();
    vi.mocked(nativeSessionRunner).mockClear();
    await expect(sendIndependent({ home, projectId: 'sample', prompt: 'result', ...expected }, injected))
      .rejects.toMatchObject({ code: 'owner-mismatch' });
    expect(injected).not.toHaveBeenCalled();
    expect(nativeSessionRunner).not.toHaveBeenCalled();
    expect(loadNativeRoleMemory).not.toHaveBeenCalled();
    expect(guardNativeLaunch).not.toHaveBeenCalled();
    expect(await readSession(home, 'sample')).toEqual(result.pm!.session);
  });

  it.each(['codex', 'claude'] as const)('delivers to the bound %s PM and keeps routing fields out of its input', async provider => {
    const result = await setupIndependent({ home, path, projectId: 'sample', provider });
    const prompt = '{"expectedThreadId":"other","expectedPath":"/other","expectedProvider":"wrong"}';
    await sendIndependent({ home, projectId: 'sample', prompt, expectedThreadId: result.pm!.session.threadId,
      expectedPath: path, expectedProvider: provider });
    expect(provider === 'codex' ? codex : claude).toHaveBeenLastCalledWith({
      cwd: path, threadId: result.pm!.session.threadId, prompt: `${nativeEvidenceInstructions}\n\n${nativeWorkInstructions('pm')}\n\n${prompt}`, context: 'Memory pm:sample revision 1',
    });
  });

  it('treats an absent saved provider as Codex for a trusted delivery binding', async () => {
    const result = await setupIndependent({ home, path, projectId: 'sample' });
    const legacy = { ...result.pm!.session };
    delete legacy.provider;
    // Seed the old on-disk format: writeSession intentionally adds a provider.
    await writeFile(sessionPath(home, 'sample'), JSON.stringify(legacy));
    expect(await readSession(home, 'sample')).toEqual(legacy);
    await expect(sendIndependent({ home, projectId: 'sample', prompt: 'result', expectedThreadId: legacy.threadId,
      expectedPath: path, expectedProvider: 'claude' })).rejects.toMatchObject({ code: 'owner-mismatch' });
    await expect(sendIndependent({ home, projectId: 'sample', prompt: 'result', expectedThreadId: legacy.threadId,
      expectedPath: path, expectedProvider: 'codex' })).resolves.toMatchObject({ threadId: legacy.threadId });
  });

  it('admits exactly once per creation, registration or resume, including on setup retry', async () => {
    const events: string[] = [];
    vi.mocked(guardNativeLaunch).mockImplementation(async actualHome => {
      expect(actualHome).toBe(home); events.push('guard');
      return { allowed: true } as Awaited<ReturnType<typeof guardNativeLaunch>>;
    });
    codex.mockImplementation(async input => { events.push(input.threadId ? 'resume' : 'create');
      return { threadId: input.threadId ?? `session-${events.length}`, text: 'Ready' }; });
    vi.mocked(registerCodexDesktop).mockImplementation(async session => {
      events.push('desktop'); return { threadId: session.threadId, name: 'role', history: 'listed', desktopVerified: false };
    });
    await setupIndependent({ home, path, projectId: 'sample' });
    expect(events).toEqual(['guard', 'create', 'guard', 'desktop', 'guard', 'create', 'guard', 'desktop']);
    events.length = 0;
    await setupIndependent({ home, path, projectId: 'sample' });
    expect(events).toEqual(['guard', 'desktop', 'guard', 'desktop']);
    events.length = 0;
    await sendOldBlue({ home, prompt: 'Continue' });
    await sendIndependent({ home, projectId: 'sample', prompt: 'Continue' });
    expect(events).toEqual(['guard', 'resume', 'guard', 'resume']);
  });

  it.each(['codex', 'claude'] as const)('blocks %s creation before an injected runner and leaves no session', async provider => {
    const run = vi.fn<TurnRunner>();
    vi.mocked(guardNativeLaunch).mockRejectedValueOnce(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'Busy host'));
    await expect(setupIndependent({ home, provider }, run)).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_EXCEEDED' });
    expect(run).not.toHaveBeenCalled();
    expect(await readSession(home)).toBeUndefined();
    expect(registerCodexDesktop).not.toHaveBeenCalled();
  });

  it('admits a new PM separately after OldBlue and preserves OldBlue if it is denied', async () => {
    const run = vi.fn<TurnRunner>(async () => ({ threadId: 'oldblue-only', text: 'Ready' }));
    vi.mocked(guardNativeLaunch).mockResolvedValueOnce({ allowed: true } as Awaited<ReturnType<typeof guardNativeLaunch>>)
      .mockRejectedValueOnce(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'Busy host'));
    await expect(setupIndependent({ home, path, projectId: 'sample' }, run)).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_EXCEEDED' });
    expect(run).toHaveBeenCalledOnce();
    expect(await readSession(home)).toMatchObject({ threadId: 'oldblue-only' });
    expect(await readSession(home, 'sample')).toBeUndefined();
  });

  it.each(['oldblue', 'pm'] as const)('rejects a denied %s resume and preserves the original record', async role => {
    const result = await setupIndependent({ home, path, projectId: 'sample' });
    const run = vi.fn<TurnRunner>();
    const saved = role === 'pm' ? result.pm!.session : result.oldblue.session;
    vi.mocked(guardNativeLaunch).mockRejectedValueOnce(new NativeError('resource-config', 'Invalid config'));
    await expect(role === 'pm' ? sendIndependent({ home, projectId: 'sample', prompt: 'result' }, run)
      : sendOldBlue({ home, prompt: 'result' }, run)).rejects.toMatchObject({ code: 'resource-config' });
    expect(run).not.toHaveBeenCalled();
    expect(await readSession(home, role === 'pm' ? 'sample' : undefined)).toEqual(saved);
  });

  it('does not hide denied desktop admission and retries using the saved identity', async () => {
    vi.mocked(guardNativeLaunch).mockResolvedValueOnce({ allowed: true } as Awaited<ReturnType<typeof guardNativeLaunch>>)
      .mockRejectedValueOnce(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'Busy host'));
    await expect(setupIndependent({ home })).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_EXCEEDED' });
    const saved = await readSession(home);
    expect(saved).toBeDefined();
    expect(registerCodexDesktop).not.toHaveBeenCalled();
    const retry = await setupIndependent({ home });
    expect(retry.oldblue.session).toEqual(saved);
    expect(codex).toHaveBeenCalledOnce();
    expect(registerCodexDesktop).toHaveBeenCalledOnce();
  });

  it('holds the PM lock through admission and releases it after a denied launch', async () => {
    await setupIndependent({ home, path, projectId: 'sample' });
    let entered!: () => void;
    let deny!: (error: Error) => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    vi.mocked(guardNativeLaunch).mockImplementationOnce(() => { entered(); return new Promise((_resolve, reject) => { deny = reject; }); });
    const first = sendIndependent({ home, projectId: 'sample', prompt: 'first' });
    const rejected = expect(first).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_EXCEEDED' });
    await started;
    await expect(sendIndependent({ home, projectId: 'sample', prompt: 'second' })).rejects.toMatchObject({ code: 'busy' });
    deny(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'Busy host')); await rejected;
    await expect(sendIndependent({ home, projectId: 'sample', prompt: 'retry' })).resolves.toMatchObject({ text: 'Ready' });
  });

  it.each(['provider-mismatch', 'desktop-thread-mismatch'])('does not mask %s as optional desktop metadata', async code => {
    vi.mocked(registerCodexDesktop).mockRejectedValueOnce(new NativeError(code, 'Wrong binding'));
    await expect(setupIndependent({ home })).rejects.toMatchObject({ code });
    expect(await readSession(home)).toBeDefined();
    expect(codex).toHaveBeenCalledOnce();
  });

  it('keeps pre-provider-field records on Codex even when OldBlue is Claude', async () => {
    await setupIndependent({ home, provider: 'claude' });
    const first = await setupIndependent({ home, path, projectId: 'sample', provider: 'codex' });
    const legacy = { ...first.pm!.session };
    delete legacy.provider;
    // Model a pre-provider-field PM without changing either role's identity.
    await writeFile(sessionPath(home, 'sample'), JSON.stringify(legacy));
    codex.mockClear(); claude.mockClear();
    const repeat = await setupIndependent({ home, path, projectId: 'sample' });
    expect(repeat.pm?.session).toEqual(legacy);
    expect(repeat.oldblue.session).toEqual(first.oldblue.session);
    expect(repeat.oldblue.session.provider).toBe('claude');
    expect(codex).not.toHaveBeenCalled();
    expect(claude).not.toHaveBeenCalled();
    await sendIndependent({ home, projectId: 'sample', prompt: 'Continue legacy' });
    expect(codex).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: legacy.threadId }));
    expect(codex).toHaveBeenCalledOnce();
    expect(claude).not.toHaveBeenCalled();
    expect(await readSession(home, 'sample')).toMatchObject({ ...legacy, provider: 'codex', updatedAt: expect.any(String) });
  });

  it.each(['codex', 'claude'] as const)('loads current own-role memory on every %s create and exact resume', async provider => {
    const first = await setupIndependent({ home, provider });
    const project = await setupIndependent({ home, path, projectId: 'sample' });
    const run = provider === 'codex' ? codex : claude;
    expect(run.mock.calls[0][0].context).toContain('Memory oldblue:coordinator revision 1');
    expect(run.mock.calls[1][0].context).toContain('Memory pm:sample revision 1');
    memoryRevision = 2;
    await expect(sendOldBlue({ home, prompt: 'coordinator message' })).resolves.toEqual({ threadId: first.oldblue.session.threadId, text: 'Ready' });
    expect(run).toHaveBeenLastCalledWith({ cwd: first.oldblue.session.path,
      threadId: first.oldblue.session.threadId, context: 'Memory oldblue:coordinator revision 2', prompt: `${nativeEvidenceInstructions}\n\n${nativeWorkInstructions('oldblue')}\n\ncoordinator message` });
    await sendIndependent({ home, projectId: 'sample', prompt: 'project message' });
    expect(run).toHaveBeenLastCalledWith({ cwd: path,
      threadId: project.pm!.session.threadId, context: 'Memory pm:sample revision 2', prompt: `${nativeEvidenceInstructions}\n\n${nativeWorkInstructions('pm')}\n\nproject message` });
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
