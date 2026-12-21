import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupIndependent, type TurnRunner } from './sessions.js';
import { registerCodexDesktop } from './desktop.js';
import { runCodexTurn } from './codex.js';
import { NativeError, readSession } from './store.js';

vi.mock('./desktop.js', () => ({ registerCodexDesktop: vi.fn() }));
vi.mock('./codex.js', () => ({ runCodexTurn: vi.fn() }));

describe('setup desktop identity registration', () => {
  let root: string;
  let home: string;
  let path: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'bellox-desktop-test-'));
    home = join(root, 'bellox'); path = join(root, 'workspace'); await mkdir(path);
    let n = 0;
    vi.mocked(runCodexTurn).mockReset().mockImplementation(async input => ({ threadId: input.threadId ?? `thread-${++n}`, text: 'Ready' }));
    vi.mocked(registerCodexDesktop).mockReset().mockImplementation(async session => ({
      threadId: session.threadId, name: session.role === 'oldblue' ? 'OldBlue' : `PM: ${session.projectId}`,
      history: 'listed', desktopVerified: false,
    }));
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('wires default setup to names, preserves IDs on repeat, and adds only one PM for a second project', async () => {
    const first = await setupIndependent({ home, path, projectId: 'sample' });
    const repeat = await setupIndependent({ home, path, projectId: 'sample' });
    const second = await setupIndependent({ home, path, projectId: 'other' });
    expect(repeat.oldblue.session).toEqual(first.oldblue.session);
    expect(repeat.pm?.session).toEqual(first.pm?.session);
    expect(repeat.pm?.created).toBe(false);
    expect(second.oldblue.session).toEqual(first.oldblue.session);
    expect(second.pm?.session.threadId).not.toBe(first.pm?.session.threadId);
    expect(runCodexTurn).toHaveBeenCalledTimes(3);
    expect(registerCodexDesktop).toHaveBeenCalledTimes(6);
    expect(first.oldblue.desktop).toMatchObject({ name: 'OldBlue', desktopVerified: false });
    expect(first.pm?.desktop).toMatchObject({ name: 'PM: sample' });
    expect(first.cowork.status).toBe('blocked');
  });

  it('saves the ID before registration fails and retries naming without recreating it', async () => {
    vi.mocked(registerCodexDesktop).mockRejectedValueOnce(new NativeError('desktop-unavailable', 'unsupported'));
    await expect(setupIndependent({ home })).rejects.toMatchObject({ code: 'desktop-unavailable' });
    const saved = await readSession(home);
    expect(saved?.threadId).toBe('thread-1');
    const retry = await setupIndependent({ home });
    expect(retry.oldblue.session).toEqual(saved);
    expect(retry.oldblue.created).toBe(false);
    expect(runCodexTurn).toHaveBeenCalledTimes(1);
  });

  it('retains both IDs when PM naming fails after OldBlue has succeeded', async () => {
    vi.mocked(registerCodexDesktop).mockImplementationOnce(async session => ({ threadId: session.threadId, name: 'OldBlue', history: 'listed', desktopVerified: false }))
      .mockRejectedValueOnce(new NativeError('desktop-unavailable', 'unsupported'));
    await expect(setupIndependent({ home, path, projectId: 'sample' })).rejects.toMatchObject({ code: 'desktop-unavailable' });
    const saved = await readSession(home, 'sample');
    const retry = await setupIndependent({ home, path, projectId: 'sample' });
    expect(retry.pm?.session).toEqual(saved);
    expect(retry.pm?.created).toBe(false);
    expect(runCodexTurn).toHaveBeenCalledTimes(2);
  });

  it('does not treat hidden CLI sessions as desktop visibility or create replacements', async () => {
    vi.mocked(registerCodexDesktop).mockImplementation(async session => ({ threadId: session.threadId, name: 'OldBlue', history: 'not-listed', desktopVerified: false }));
    const result = await setupIndependent({ home });
    expect(result.oldblue.desktop?.history).toBe('not-listed');
    expect(result.oldblue.desktop?.desktopVerified).toBe(false);
    await setupIndependent({ home });
    expect(runCodexTurn).toHaveBeenCalledTimes(1);
  });

  it('keeps injected runner callers isolated unless they explicitly supply a registrar', async () => {
    const run: TurnRunner = async () => ({ threadId: 'synthetic', text: 'Ready' });
    await setupIndependent({ home }, run);
    expect(registerCodexDesktop).not.toHaveBeenCalled();
    await setupIndependent({ home }, run, registerCodexDesktop);
    expect(registerCodexDesktop).toHaveBeenCalledTimes(1);
  });
});
