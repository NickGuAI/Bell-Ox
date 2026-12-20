import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGwscli } from '@/google/gwscli';
import { writeProjectManager } from '@/pm/records';
import { ensureHubWatchAutomation } from './hubWatchRuntime';
import { handleHubWatchCommand, HUB_WATCH_HELP, hubWatchMethods, hubWatchReaders, runHubWatchDriver, type HubWatchDependencies } from './hubWatch';

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'bellox-hub-watch-'));
  roots.push(home);
  const document = {
    tabs: [{ tabProperties: { tabId: 'tab-project', title: 'Project' }, documentTab: {
      body: { content: [] }, commentAnchors: { 'anchor-question': {}, 'anchor-denied': {} },
    } }],
    comments: [
      { commentId: 'thread-question', anchorId: 'anchor-question', status: 'OPEN', headPost: {
        postId: 'post-question', content: 'Please explain the result.', author: { displayName: 'Owner' }, createTime: '2026-01-01T00:00:00Z',
      } },
      { commentId: 'thread-denied', anchorId: 'anchor-denied', status: 'OPEN', headPost: {
        postId: 'post-denied', content: 'Forbidden instruction.', author: { displayName: 'Stranger' }, createTime: '2026-01-01T00:00:01Z',
      } },
    ],
  };
  await writeFile(join(home, 'scenario.json'), JSON.stringify({
    'people get_user_profile': { stdout: { emailAddress: 'owner@example.invalid', name: 'Owner' } },
    'docs read_doc': { stdout: { content: document } },
    'drive add_comment_reply': { stdout: { postId: 'post-answer', authorName: 'Owner', content: 'The result is ready.' } },
  }));
  let token = '';
  const send = vi.fn<HubWatchDependencies['send']>(async request => {
    token = /<bellox-hub-reply id="([^"]+)">/.exec(request.text)![1];
    return { schemaVersion: 1, type: 'session-message', success: true, status: 'queued',
      sessionId: request.sessionId, messageId: request.messageId, seq: 10 };
  });
  const inspect: HubWatchDependencies['inspect'] = vi.fn(async () => ({ messages: [
    { seq: 11, key: 'session:agent:answer', role: 'Assistant' as const,
      text: `<bellox-hub-reply id="${token}">The result is ready.</bellox-hub-reply>` },
  ] }));
  const deps: HubWatchDependencies = {
    readers: {
      readHub: vi.fn(async () => ({ id: 'hub-fixture', account: 'owner@example.invalid', filled: true })),
      readAllowedAuthors: vi.fn(async () => ['Owner']),
      readProjectManagers: vi.fn(async () => [{ id: 'pm-fixture', sessionId: 'session-fixture', hubTabId: 'tab-project',
        hubAccount: 'owner@example.invalid', hubDocumentId: 'hub-fixture' }]),
    },
    google: account => createGwscli({ account, executable: fileURLToPath(new URL('../google/testing/fake-gwscli.mjs', import.meta.url)),
      env: { ...process.env, FAKE_GWSCLI_DIR: home }, timeoutMs: 3000 }),
    send, inspect, schedule: ensureHubWatchAutomation,
  };
  const calls = async () => (await readFile(join(home, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
  return { home, deps, calls };
}

describe('Hub watch command and runtime bridge', () => {
  it('sends only an allowed comment to the recorded PM, replies in its thread, and does neither twice', async () => {
    const { home, deps, calls } = await fixture();
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const audit = vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = (folder: string, once: boolean) => runHubWatchDriver(folder, once, hubWatchMethods(folder, deps));
    expect(await handleHubWatchCommand(['--once', '--json'], home, run)).toBe(0);
    const first = JSON.parse(output.mock.calls.at(-1)![0]);
    expect(first).toMatchObject({ sent: 1, posted: 1, pending: 0, errors: [] });
    expect(first.ignored).toContainEqual({ commentId: 'thread-denied', postId: 'post-denied', reason: 'author-not-allowed' });
    expect(JSON.parse(audit.mock.calls.at(-1)![0]).ignored).toEqual(first.ignored);
    expect(audit.mock.calls.flat().join('')).not.toContain('Forbidden instruction.');
    expect(await handleHubWatchCommand(['--once', '--json'], home, run)).toBe(0);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.send).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-fixture', text: expect.stringContaining('Please explain the result.') }));
    expect(vi.mocked(deps.send).mock.calls[0][0].text).not.toContain('Forbidden instruction.');
    const replies = (await calls()).filter(args => args[1] === 'add_comment_reply');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain('--fileId=hub-fixture');
    expect(replies[0]).toContain('--commentId=thread-question');
    expect(replies[0].some(arg => arg.startsWith('--replyContent=The result is ready.'))).toBe(true);
  }, 20_000); // Runs the packaged Python watcher and a real stand-in gwscli process.

  it('registers through the locked schedule path without reading a Hub or starting an agent', async () => {
    const { home } = await fixture();
    const call = vi.fn(async (method: string) => {
      expect(method).toBe('schedule');
      return { reused: false, automation: { id: 'schedule-fixture' } };
    });
    await expect(runHubWatchDriver(home, false, call)).resolves.toMatchObject({ automation: { id: 'schedule-fixture' } });
    expect(call).toHaveBeenCalledExactlyOnceWith('schedule', {});
  });

  it('keeps the lock until a pending write drains after the Node deadline', async () => {
    const { home } = await fixture();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let entered!: () => void;
    let finish!: () => void;
    const writing = new Promise<void>(resolve => { entered = resolve; });
    const release = new Promise<void>(resolve => { finish = resolve; });
    const first = runHubWatchDriver(home, false, async () => {
      entered();
      await release;
      return { automation: { id: 'schedule-fixture' } };
    });
    const rejected = expect(first).rejects.toThrow('did not finish in time');
    try {
      await writing;
      await vi.advanceTimersByTimeAsync(60_000);
      const secondCall = vi.fn();
      await expect(runHubWatchDriver(home, false, secondCall)).resolves.toMatchObject({ skipped: 'already-running' });
      expect(secondCall).not.toHaveBeenCalled();
    } finally {
      finish();
      await rejected;
    }
  });

  it('refuses ambiguous PM tabs before Google or session calls', async () => {
    const { home, deps } = await fixture();
    deps.readers.readProjectManagers = async () => [
      { id: 'one', sessionId: 'session-one', hubTabId: 'same-tab', hubAccount: 'owner@example.invalid', hubDocumentId: 'hub-fixture' },
      { id: 'two', sessionId: 'session-two', hubTabId: 'same-tab', hubAccount: 'owner@example.invalid', hubDocumentId: 'hub-fixture' },
    ];
    deps.google = vi.fn(deps.google);
    await expect(hubWatchMethods(home, deps)('snapshot', {})).rejects.toThrow('same Hub tab');
    expect(deps.google).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('uses only managers registered for the current Hub and account', async () => {
    const { home, deps } = await fixture();
    deps.readers.readProjectManagers = async () => [
      { id: 'other-doc', sessionId: 'session-one', hubTabId: 'tab-project', hubAccount: 'owner@example.invalid', hubDocumentId: 'old-hub' },
      { id: 'other-account', sessionId: 'session-two', hubTabId: 'tab-project', hubAccount: 'other@example.invalid', hubDocumentId: 'hub-fixture' },
    ];
    await expect(hubWatchMethods(home, deps)('snapshot', {})).resolves.toMatchObject({ projectManagers: [] });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('routes through the shared PM reader and excludes every inactive lifecycle state', async () => {
    const { home, deps } = await fixture();
    for (const status of ['active', 'creating', 'removing', 'removed'] as const) {
      const id = `project-${status}`;
      await writeProjectManager(home, {
        schemaVersion: 1, id, projectId: id, projectName: 'Fixture Project',
        sessionId: `session-${status}`, provider: 'codex', path: home, memoryRoleId: id,
        hubAccount: 'owner@example.invalid', hubDocumentId: 'hub-fixture', hubTabId: 'tab-project',
        hubTabUrl: 'https://example.invalid/hub', status,
        createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
      });
    }
    deps.readers.readProjectManagers = hubWatchReaders.readProjectManagers;
    await expect(runHubWatchDriver(home, true, hubWatchMethods(home, deps))).resolves.toMatchObject({
      sent: 1, posted: 1, pending: 0, errors: [],
    });
    expect(deps.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'session-active' }));
  });

  it.each([
    [undefined, 'not-created'],
    [{ id: 'hub-fixture', account: 'owner@example.invalid', filled: false }, 'incomplete'],
  ] as const)('reports an unavailable Hub without reading authors/PMs or doing external work (%s)', async (saved, reason) => {
    const { home, deps } = await fixture();
    deps.readers.readHub = vi.fn(async () => saved);
    deps.google = vi.fn(deps.google);
    deps.schedule = vi.fn();
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const audit = vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = (folder: string, once: boolean) => runHubWatchDriver(folder, once, hubWatchMethods(folder, deps));
    for (const args of [['--once', '--json'], ['--json']]) {
      expect(await handleHubWatchCommand(args, home, run)).toBe(0);
      expect(JSON.parse(output.mock.calls.at(-1)![0])).toMatchObject({
        sent: 0, posted: 0, pending: 0, skipped: 'no-hub', reason,
        message: expect.stringContaining('No Hub yet'),
      });
      expect(audit).toHaveBeenLastCalledWith(expect.stringContaining('No Hub yet'));
    }
    expect(deps.readers.readAllowedAuthors).not.toHaveBeenCalled();
    expect(deps.readers.readProjectManagers).not.toHaveBeenCalled();
    expect(deps.google).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.inspect).not.toHaveBeenCalled();
    expect(deps.schedule).not.toHaveBeenCalled();
  });

  it('shows local help and rejects unsupported flags without running the watcher', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const run = vi.fn();
    expect(await handleHubWatchCommand(['--help'], '/home-fixture', run)).toBe(0);
    expect(output).toHaveBeenCalledWith(HUB_WATCH_HELP);
    expect(await handleHubWatchCommand(['--unknown', '--json'], '/home-fixture', run)).toBe(1);
    expect(run).not.toHaveBeenCalled();
    expect(JSON.parse(output.mock.calls.at(-1)![0])).toHaveProperty('error');
  });

  it('returns a failing status for a pass that retained unconfirmed work', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = { sent: 0, posted: 0, pending: 1, ignored: [], errors: [{ reason: 'send-unconfirmed' }] };
    expect(await handleHubWatchCommand(['--once', '--json'], '/home-fixture', async () => result)).toBe(1);
    expect(JSON.parse(output.mock.calls.at(-1)![0])).toEqual(result);
  });
});
