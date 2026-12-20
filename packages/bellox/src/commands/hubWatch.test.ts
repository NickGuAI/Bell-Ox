import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGwscli } from '@/google/gwscli';
import { hubStore } from '@/google/hub';
import { writeProjectManager } from '@/pm/records';
import { ensureHubWatchAutomation } from './hubWatchRuntime';
import { handleHubWatchCommand, HUB_WATCH_HELP, hubWatchMethods, hubWatchReaders, readHubAllowedAuthors, runHubWatchDriver, type HubWatchDependencies } from './hubWatch';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn), execFile: vi.fn(() => {
    throw new Error('Hub watch must never invoke a child CLI for allowed authors.');
  }) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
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
        postId: 'post-question', content: 'Please explain Reviewer-agent: in the output.', author: { displayName: 'Owner' }, createTime: '2026-01-01T00:00:00Z',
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
      readAllowedAuthors: vi.fn(async () => ({ ok: true, value: { authors: ['Owner'], owner: 'Owner', source: 'readme' } })),
      readProjectManagers: vi.fn(async () => [{ id: 'pm-fixture', projectName: 'Fixture Project', sessionId: 'session-fixture', hubTabId: 'tab-project',
        hubAccount: 'owner@example.invalid', hubDocumentId: 'hub-fixture' }]),
    },
    google: account => createGwscli({ account, executable: fileURLToPath(new URL('../google/testing/fake-gwscli.mjs', import.meta.url)),
      env: { ...process.env, FAKE_GWSCLI_DIR: home }, timeoutMs: 3000 }),
    send, inspect, oldblue: vi.fn(async () => ({ sessionId: 'oldblue-fixture' })), schedule: ensureHubWatchAutomation,
  };
  const calls = async () => (await readFile(join(home, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
  return { home, deps, calls };
}

describe('Hub watch command and runtime bridge', () => {
  it('routes an authorized Projects start comment as text to existing OldBlue and posts exactly once', async () => {
    const { home, deps, calls } = await fixture();
    const scenario = JSON.parse(await readFile(join(home, 'scenario.json'), 'utf8'));
    const document = scenario['docs read_doc'].stdout.content;
    document.tabs[0].tabProperties = { tabId: 'actual-shared-tab', title: 'Projects' };
    const sentinel = join(home, 'should-not-exist');
    const userText = `Start a Project to compare plans. Literal command example: $(touch "${sentinel}")`;
    document.comments[0].headPost.content = userText;
    await writeFile(join(home, 'scenario.json'), JSON.stringify(scenario));
    deps.schedule = vi.fn(async () => { throw new Error('No schedules in a watcher pass'); });
    const run = () => runHubWatchDriver(home, true, hubWatchMethods(home, deps));
    await expect(run()).resolves.toMatchObject({ sent: 1, posted: 1, pending: 0, errors: [] });
    await expect(run()).resolves.toMatchObject({ sent: 0, posted: 0, pending: 0, errors: [] });
    expect(deps.oldblue).toHaveBeenCalledExactlyOnceWith();
    expect(deps.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionId: 'oldblue-fixture', messageId: expect.stringMatching(/^hub-/), text: expect.stringContaining(userText),
    }));
    expect(deps.inspect).toHaveBeenCalledExactlyOnceWith('oldblue-fixture');
    expect(deps.schedule).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
    await expect(readFile(sentinel, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    const replies = (await calls()).filter(args => args[1] === 'add_comment_reply');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain('--fileId=hub-fixture');
    expect(replies[0]).toContain('--commentId=thread-question');
    expect(replies[0].find(arg => arg.startsWith('--replyContent='))).toMatch(/^--replyContent=OldBlue-agent: The result is ready\.\n/);
  }, 20_000);

  it.each(['unauthorized', 'resolved', 'agent', 'unknown-tab', 'duplicate-tab'])(
    'does not resolve OldBlue or perform a send/reply for a %s Projects comment', async (reason) => {
      const { home, deps, calls } = await fixture();
      const scenario = JSON.parse(await readFile(join(home, 'scenario.json'), 'utf8'));
      const document = scenario['docs read_doc'].stdout.content;
      document.tabs[0].tabProperties = { tabId: 'shared-tab', title: 'Projects' };
      document.comments = [document.comments[0]];
      if (reason === 'unauthorized') document.comments[0].headPost.author.displayName = 'Stranger';
      if (reason === 'resolved') document.comments[0].status = 'RESOLVED';
      if (reason === 'agent') document.comments[0].headPost.content = 'OldBlue-agent: Start a Project';
      if (reason === 'unknown-tab') document.comments[0].anchorId = 'unknown';
      if (reason === 'duplicate-tab') document.tabs.push({ tabProperties: { tabId: 'another-tab', title: 'Projects' } });
      await writeFile(join(home, 'scenario.json'), JSON.stringify(scenario));
      await expect(runHubWatchDriver(home, true, hubWatchMethods(home, deps))).resolves.toMatchObject({ sent: 0, posted: 0, pending: 0 });
      expect(deps.oldblue).not.toHaveBeenCalled();
      expect(deps.send).not.toHaveBeenCalled();
      expect(deps.inspect).not.toHaveBeenCalled();
      expect((await calls()).filter(args => args[1] === 'add_comment_reply')).toHaveLength(0);
    });

  it('reports unavailable OldBlue without fallback session creation or forwarding private errors', async () => {
    const { home, deps } = await fixture();
    const scenario = JSON.parse(await readFile(join(home, 'scenario.json'), 'utf8'));
    scenario['docs read_doc'].stdout.content.tabs[0].tabProperties = { tabId: 'shared-tab', title: 'Projects' };
    await writeFile(join(home, 'scenario.json'), JSON.stringify(scenario));
    deps.oldblue = vi.fn(async () => { throw new Error('PRIVATE source error'); });
    const result = await runHubWatchDriver(home, true, hubWatchMethods(home, deps));
    expect(result).toMatchObject({ sent: 0, posted: 0, errors: [{ reason: 'oldblue-unavailable-run-bellox-oldblue-ensure' }] });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.inspect).not.toHaveBeenCalled();
  });

  it.each(['module-missing', 'export-missing', 'read-error', 'malformed', 'thrown'])(
    'sends nothing and never starts the default agent when access is %s', async (failure) => {
      const { home, deps } = await fixture();
      const ownerError = { kind: 'no-owner-name', message: 'The Google profile has no display name.', hint: 'Set the Google profile name.' };
      const load = vi.fn(async () => {
        if (failure === 'module-missing') throw new Error('private-loader-detail');
        if (failure === 'export-missing') return {};
        return { readAllowedAuthors: async () => {
          if (failure === 'thrown') throw new Error('private-reader-detail');
          return failure === 'malformed' ? { authors: ['Owner'] } : { ok: false, error: ownerError };
        } };
      });
      deps.readers.readAllowedAuthors = (folder, google) => readHubAllowedAuthors(folder, google, load);
      deps.schedule = vi.fn();
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      const audit = vi.spyOn(console, 'error').mockImplementation(() => {});
      const run = (folder: string, once: boolean) => runHubWatchDriver(folder, once, hubWatchMethods(folder, deps));
      for (const args of [['--once', '--json'], ['--json']]) {
        expect(await handleHubWatchCommand(args, home, run)).toBe(1);
        const result = JSON.parse(output.mock.calls.at(-1)![0]);
        expect(result).toMatchObject({ kind: failure === 'read-error' ? 'no-owner-name'
          : failure === 'malformed' ? 'invalid-access-result'
          : failure === 'thrown' ? 'access-read-failed' : 'access-reader-unavailable',
        error: expect.any(String), hint: expect.any(String) });
        if (failure === 'read-error') expect(result).toEqual({ kind: ownerError.kind, error: ownerError.message, hint: ownerError.hint });
        expect(audit).toHaveBeenLastCalledWith(`${result.error} ${result.hint}`);
      }
      expect([...output.mock.calls, ...audit.mock.calls].flat().join('')).not.toContain('private-');
      expect(deps.readers.readProjectManagers).not.toHaveBeenCalled();
      expect(deps.send).not.toHaveBeenCalled();
      expect(deps.inspect).not.toHaveBeenCalled();
      expect(deps.schedule).not.toHaveBeenCalled();
      expect(execFile).not.toHaveBeenCalled();
      expect(spawn).toHaveBeenCalledTimes(2);
      for (const [, args] of vi.mocked(spawn).mock.calls) {
        expect(args).toEqual(expect.arrayContaining(['-B', expect.stringMatching(/watch_runtime\.py$/)]));
      }
    });

  it('reports no Hub if it becomes unavailable during author lookup, without any dispatch or schedule', async () => {
    const { home, deps } = await fixture();
    deps.readers.readAllowedAuthors = vi.fn(async () => ({ ok: false, error: {
      kind: 'no-hub', message: 'No Hub yet.', hint: 'Run bellox hub ensure.',
    } }));
    deps.schedule = vi.fn();
    for (const once of [true, false]) {
      await expect(runHubWatchDriver(home, once, hubWatchMethods(home, deps))).resolves.toMatchObject({
        sent: 0, posted: 0, skipped: 'no-hub', reason: 'unavailable', message: expect.stringContaining('bellox hub ensure'),
      });
    }
    expect(deps.readers.readProjectManagers).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.inspect).not.toHaveBeenCalled();
    expect(deps.schedule).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });

  it('keeps an explicitly empty allowed list empty', async () => {
    const { home, deps, calls } = await fixture();
    deps.readers.readAllowedAuthors = async () => ({ ok: true, value: { authors: [], owner: 'Owner', source: 'readme' } });
    await expect(runHubWatchDriver(home, true, hubWatchMethods(home, deps))).resolves.toMatchObject({ sent: 0, posted: 0,
      ignored: [expect.objectContaining({ reason: 'author-not-allowed' }), expect.objectContaining({ reason: 'author-not-allowed' })] });
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.inspect).not.toHaveBeenCalled();
    expect((await calls()).filter(args => args[1] === 'add_comment_reply')).toEqual([]);
  });

  it('rejects an author list read from a different Hub before dispatch or schedule creation', async () => {
    const { home, deps } = await fixture();
    deps.readers.readAllowedAuthors = async () => ({ ok: true, value: { authors: ['Owner'],
      hub: { id: 'other-hub', account: 'owner@example.invalid', filled: true } } });
    deps.schedule = vi.fn();
    const call = hubWatchMethods(home, deps);
    for (const method of ['snapshot', 'schedule']) await expect(call(method, {})).rejects.toThrow('Hub changed');
    await expect(call('send', {})).rejects.toThrow('Read the Hub before relaying');
    expect(deps.readers.readProjectManagers).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.schedule).not.toHaveBeenCalled();
  });

  it('fails closed with the owner reason before scheduling when the author reader fails', async () => {
    const { home, deps } = await fixture();
    deps.readers.readAllowedAuthors = vi.fn(async () => ({ ok: false, error: {
      kind: 'readme-ambiguous', message: 'More than one README tab exists.', hint: 'Keep one README tab.',
    } }));
    deps.schedule = vi.fn(async () => { throw new Error('Schedule creation must not be reached.'); });
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = (folder: string, once: boolean) => runHubWatchDriver(folder, once, hubWatchMethods(folder, deps));
    expect(await handleHubWatchCommand(['--json'], home, run)).toBe(1);
    expect(JSON.parse(output.mock.calls.at(-1)![0])).toMatchObject({
      kind: 'readme-ambiguous', error: 'More than one README tab exists.', hint: 'Keep one README tab.',
    });
    expect(deps.readers.readProjectManagers).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.inspect).not.toHaveBeenCalled();
    expect(deps.schedule).not.toHaveBeenCalled();
  });

  it('sends only an allowed comment to the recorded PM, replies in its thread, and does neither twice', async () => {
    const { home, deps, calls } = await fixture();
    await hubStore(home).write({ id: 'hub-fixture', account: 'owner@example.invalid', filled: true });
    deps.readers.readHub = hubWatchReaders.readHub;
    deps.readers.readAllowedAuthors = vi.fn(hubWatchReaders.readAllowedAuthors);
    const google = deps.google('owner@example.invalid');
    deps.google = vi.fn(() => google);
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const audit = vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = (folder: string, once: boolean) => runHubWatchDriver(folder, once, hubWatchMethods(folder, deps));
    expect(await handleHubWatchCommand(['--once', '--json'], home, run)).toBe(0);
    expect(deps.readers.readAllowedAuthors).toHaveBeenCalledWith(home, google);
    expect(execFile).not.toHaveBeenCalled();
    const first = JSON.parse(output.mock.calls.at(-1)![0]);
    expect(first).toMatchObject({ sent: 1, posted: 1, pending: 0, errors: [] });
    expect(first.ignored).toContainEqual({ commentId: 'thread-denied', postId: 'post-denied', reason: 'author-not-allowed' });
    expect(JSON.parse(audit.mock.calls.at(-1)![0]).ignored).toEqual(first.ignored);
    expect(audit.mock.calls.flat().join('')).not.toContain('Forbidden instruction.');
    const posted = (await calls()).find(args => args[1] === 'add_comment_reply')!;
    const replyContent = posted.find(arg => arg.startsWith('--replyContent='))!.slice('--replyContent='.length);
    expect(replyContent).toMatch(/^Fixture-Project-PM-agent: /);
    const scenario = JSON.parse(await readFile(join(home, 'scenario.json'), 'utf8'));
    scenario['docs read_doc'].stdout.content.comments[0].replies = [{
      postId: 'post-agent-answer', content: replyContent, author: { displayName: 'Owner' }, createTime: '2026-01-01T00:00:02Z',
    }];
    await writeFile(join(home, 'scenario.json'), JSON.stringify(scenario));
    expect(await handleHubWatchCommand(['--once', '--json'], home, run)).toBe(0);
    expect(JSON.parse(output.mock.calls.at(-1)![0]).ignored).toContainEqual({
      commentId: 'thread-question', postId: 'post-agent-answer', reason: 'agent-reply',
    });
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.send).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-fixture', text: expect.stringContaining('Please explain Reviewer-agent: in the output.') }));
    expect(vi.mocked(deps.send).mock.calls[0][0].text).not.toContain('Forbidden instruction.');
    const replies = (await calls()).filter(args => args[1] === 'add_comment_reply');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain('--fileId=hub-fixture');
    expect(replies[0]).toContain('--commentId=thread-question');
    expect(replies[0].some(arg => arg.startsWith('--replyContent=Fixture-Project-PM-agent: The result is ready.'))).toBe(true);
  }, 20_000); // Runs the packaged Python watcher and a real stand-in gwscli process.

  it('recovers a lost reply response when only a guest may trigger, without posting twice', async () => {
    const { home, deps, calls } = await fixture();
    await hubStore(home).write({ id: 'hub-fixture', account: 'owner@example.invalid', filled: true });
    deps.readers.readHub = hubWatchReaders.readHub;
    deps.readers.readAllowedAuthors = hubWatchReaders.readAllowedAuthors;
    const scenario = JSON.parse(await readFile(join(home, 'scenario.json'), 'utf8'));
    const document = scenario['docs read_doc'].stdout.content;
    document.comments[0].headPost.author.displayName = 'Guest';
    document.tabs.push({ tabProperties: { tabId: 'tab-readme', title: 'README' }, documentTab: { body: { content: [
      { paragraph: { elements: [{ textRun: { content: 'Who may trigger agents\n' } }] } },
      { paragraph: { elements: [{ textRun: { content: '- Guest\n' } }] } },
    ] } } });
    scenario['drive add_comment_reply'] = { stderr: 'The reply response was lost.', code: 1 };
    await writeFile(join(home, 'scenario.json'), JSON.stringify(scenario));
    const run = () => runHubWatchDriver(home, true, hubWatchMethods(home, deps));
    await expect(run()).resolves.toMatchObject({ sent: 1, posted: 0, pending: 1,
      errors: [expect.objectContaining({ reason: 'reply-unconfirmed' })] });
    const writes = (await calls()).filter(args => args[1] === 'add_comment_reply');
    expect(writes).toHaveLength(1);
    const content = writes[0].find(arg => arg.startsWith('--replyContent='))!.slice('--replyContent='.length);
    expect(content).toMatch(/^Fixture-Project-PM-agent: /);
    // Google accepted the write; the posting account is not on the README list.
    document.comments[0].replies = [{ postId: 'posted-before-response-loss', content,
      author: { displayName: 'Owner', me: true }, createTime: '2026-01-01T00:00:02Z' }];
    await writeFile(join(home, 'scenario.json'), JSON.stringify(scenario));
    for (let poll = 0; poll < 2; poll++) {
      await expect(run()).resolves.toMatchObject({ sent: 0, posted: 0, pending: 0, errors: [] });
    }
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect((await calls()).filter(args => args[1] === 'add_comment_reply')).toHaveLength(1);
    expect(await hubWatchReaders.readAllowedAuthors(home, deps.google('owner@example.invalid')))
      .toMatchObject({ ok: true, value: { authors: ['Guest'], owner: 'Owner' } });
  }, 20_000); // Runs three Python passes and actual stand-in gwscli processes.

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
      { id: 'one', projectName: 'Fixture Project', sessionId: 'session-one', hubTabId: 'same-tab', hubAccount: 'owner@example.invalid', hubDocumentId: 'hub-fixture' },
      { id: 'two', projectName: 'Fixture Project', sessionId: 'session-two', hubTabId: 'same-tab', hubAccount: 'owner@example.invalid', hubDocumentId: 'hub-fixture' },
    ];
    const google = { account: 'owner@example.invalid', call: vi.fn() };
    deps.google = vi.fn(() => google);
    await expect(hubWatchMethods(home, deps)('snapshot', {})).rejects.toThrow('same Hub tab');
    expect(google.call).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('uses only managers registered for the current Hub and account', async () => {
    const { home, deps } = await fixture();
    deps.readers.readProjectManagers = async () => [
      { id: 'other-doc', projectName: 'Fixture Project', sessionId: 'session-one', hubTabId: 'tab-project', hubAccount: 'owner@example.invalid', hubDocumentId: 'old-hub' },
      { id: 'other-account', projectName: 'Fixture Project', sessionId: 'session-two', hubTabId: 'tab-project', hubAccount: 'other@example.invalid', hubDocumentId: 'hub-fixture' },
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
