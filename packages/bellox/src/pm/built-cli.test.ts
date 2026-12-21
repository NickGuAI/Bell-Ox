import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hubWatchMethods, hubWatchReaders, runHubWatchDriver, type HubWatchDependencies } from '../commands/hubWatch';
import { rolePaths } from '../memory/roles';
import { readProjectManager, readProjectManagers } from './records';
import { BuiltCliFixture, PROJECT_ID, PROJECT_NAME, SESSION_ID } from './testing/builtCliFixture';

let fixture: BuiltCliFixture;

beforeEach(async () => {
  // setupIdentity is called in-process; the CLI itself gets a minimal env.
  vi.stubEnv('NO_PROXY', '127.0.0.1,localhost,::1');
  fixture = new BuiltCliFixture();
  await fixture.start();
});

afterEach(async () => {
  try {
    expect(fixture.unexpected).toEqual([]);
    expect(await fixture.networkAttempts()).toBe('');
    // Only the explicit watcher case can post, through its isolated stand-in.
    for (const call of await fixture.calls()) {
      expect(['people get_user_profile', 'docs read_doc', 'docs update_doc',
        ...(fixture.repliesEnabled ? ['drive add_comment_reply'] : [])]).toContain(call.slice(0, 2).join(' '));
      if (!fixture.repliesEnabled) expect(call.join(' ')).not.toMatch(/add_comment_reply/);
      expect(call.join(' ')).not.toMatch(/insertComment|createComment|resolveComment/);
    }
  } finally {
    await fixture.close();
    vi.unstubAllEnvs();
  }
});

describe('built bellox pm CLI with account, daemon and Google stand-ins', () => {
  it.each([false, true])('posts one scripted PM reply and ignores it on the next poll; already marked=%s', async (marked) => {
    const created = await fixture.create();
    expect(created.code, created.stdout + created.stderr).toBe(0);
    await fixture.enableWatchReply();
    const deps: HubWatchDependencies = {
      readers: hubWatchReaders, google: () => fixture.watchGoogle(),
      send: request => fixture.replyFromProvider(request, marked),
      inspect: async () => fixture.inspectWatchReply(),
      schedule: async () => { throw new Error('This test must never schedule a job'); },
    };
    const first = await runHubWatchDriver(fixture.home, true, hubWatchMethods(fixture.home, deps));
    expect(first).toMatchObject({ sent: 1, posted: 1, pending: 0, errors: [] });
    const documentPath = join(fixture.google, 'document.json');
    const document = JSON.parse(await readFile(documentPath, 'utf8'));
    const thread = document.comments[0];
    expect(thread.headPost.content).toBe('Please explain "Reviewer-agent:" in the output.');
    expect(thread.replies).toHaveLength(1);
    const reply = thread.replies[0].content;
    expect(reply).toMatch(/^Fixture-Project-PM-agent: The quoted marker is ordinary human text\./);
    expect(reply.match(/Fixture-Project-PM-agent:/g)).toHaveLength(1);
    // Prove the leading marker, without the trailing journal suffix, prevents a loop.
    thread.replies[0].content = reply.split('\n\n[bellox-hub:')[0];
    await writeFile(documentPath, JSON.stringify(document));
    const second = await runHubWatchDriver(fixture.home, true, hubWatchMethods(fixture.home, deps));
    expect(second).toMatchObject({ sent: 0, posted: 0, pending: 0, errors: [], ignored: expect.arrayContaining([
      { commentId: 'fixture-thread', postId: 'fixture-agent-reply', reason: 'agent-reply' },
    ]) });
    expect(fixture.watchSends).toBe(1);
    expect((await fixture.calls()).filter(call => call[1] === 'add_comment_reply')).toHaveLength(1);
  }, 60_000);

  it.each(['gemini', 'grok', 'dsh', 'agy'])('rejects unsupported %s through the built CLI before PM effects', async (provider) => {
    const refused = await fixture.json(['create', '--project', PROJECT_ID, '--path', fixture.workspace, '--provider', provider]);
    expect(refused.code).toBe(1);
    expect(refused.report).toMatchObject({ code: 'unsupported-provider' });
    expect(fixture.requests.map(request => request.path)).toEqual(['/v1/auth']);
    expect(fixture.launches).toBe(0);
    expect(await fixture.calls()).toEqual([]);
    await expect(stat(join(fixture.home, 'pm'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(rolePaths(fixture.home, PROJECT_ID).root)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 30_000);

  it('advertises and routes create, list, show and remove; archives the session and keeps its memory', async () => {
    const help = await fixture.run(['--help']);
    expect(help.code, help.stderr).toBe(0);
    expect(help.stdout).toContain('bellox pm');
    const pmHelp = await fixture.run(['pm', '--legacy', '--help']);
    expect(pmHelp.code, pmHelp.stderr).toBe(0);
    for (const command of ['list', 'create', 'show', 'remove']) expect(pmHelp.stdout).toContain(`bellox pm ${command}`);
    expect(pmHelp.stdout).toContain('bellox pm list --legacy [--json]');
    expect(pmHelp.stdout).toContain('bellox pm show <pm-id> --legacy [--json]');

    const empty = await fixture.json(['list', '--legacy']);
    expect(empty.code, empty.stderr).toBe(0);
    expect(empty.report).toMatchObject({ type: 'pm-list', projectManagers: [] });
    const created = await fixture.create();
    expect(created.code, created.stdout + created.stderr).toBe(0);
    expect(created.report).toMatchObject({ type: 'pm-created', created: true, projectManager: {
      id: PROJECT_ID, projectId: PROJECT_ID, projectName: PROJECT_NAME, memoryRoleId: PROJECT_ID,
      sessionId: SESSION_ID, status: 'active', hubAccount: 'owner@example.com', hubDocumentId: 'fixture-hub',
    } });
    expect(fixture.launches).toBe(1);
    expect(fixture.provider?.exitCode).toBeNull();
    const active = await readProjectManager(fixture.home, PROJECT_ID);
    expect(await readProjectManagers(fixture.home)).toEqual([active]);
    expect(await hubWatchReaders.readProjectManagers(fixture.home)).toEqual([active]);
    expect((await fixture.json(['list', '--legacy'])).report.projectManagers).toEqual([active]);

    const docRead = await fixture.watchGoogle().call('docs', 'read_doc', { documentId: 'fixture-hub' });
    expect(docRead).toMatchObject({ ok: true, value: { content: { documentId: 'fixture-hub', tabs: [
      { documentTab: { body: { content: [
        { paragraph: { elements: [{ textRun: { content: 'PM: Fixture Project PM, session fixture-session.\n' } }] } },
        { paragraph: { elements: [{ textRun: { content: 'Project: fixture-project\n' } }] } },
        { paragraph: { elements: [{ textRun: { content: '\n' } }] } },
        { paragraph: { elements: [{ textRun: { content: 'Add a comment here to give this project manager a task.\n' } }] } },
        { paragraph: { elements: [{ textRun: { content: '' } }] } },
      ] } } },
    ] } } });

    const paths = rolePaths(fixture.home, PROJECT_ID);
    const instructions = await readFile(paths.roleFile, 'utf8');
    expect(instructions).toContain('  name: Fixture Project PM');
    expect(instructions).toContain('Your exact reply label is "Fixture-Project-PM-agent:"');
    const memory = [
      [paths.observations, '{"note":"Preserve the user decision"}\n'],
      [paths.working, 'Working memory from this Project.\n'],
      [paths.longTerm, 'Long-term Project decision.\n'],
    ] as const;
    await Promise.all(memory.map(([file, text]) => writeFile(file, text)));
    const googleCalls = await fixture.calls();
    const reused = await fixture.create();
    expect(reused.code, reused.stdout + reused.stderr).toBe(0);
    expect(reused.report).toMatchObject({ type: 'pm-created', created: false, projectManager: active });
    expect(fixture.launches).toBe(1);
    expect(await fixture.calls()).toEqual(googleCalls);

    const shown = await fixture.json(['show', PROJECT_ID, '--legacy']);
    expect(shown.code, shown.stdout + shown.stderr).toBe(0);
    expect(shown.report).toMatchObject({ type: 'pm-show', projectManager: active,
      session: { id: SESSION_ID, active: true, providerRunning: true, projectId: PROJECT_ID,
        metadata: { commanderName: 'Fixture Project PM', isSuperSession: true } },
      memory: { id: PROJECT_ID, working: { text: memory[1][1] }, longTerm: { text: memory[2][1] } },
      lastTask: { seq: 2, createdAt: 200, text: 'Latest fixture task' }, lastTaskWindow: 100 });

    const removed = await fixture.json(['remove', PROJECT_ID]);
    expect(removed.code, removed.stdout + removed.stderr).toBe(0);
    expect(removed.report).toMatchObject({ type: 'pm-removed', memoryKept: true,
      projectManager: { id: PROJECT_ID, sessionId: SESSION_ID, status: 'removed' } });
    expect(fixture.provider?.exitCode !== null || fixture.provider?.signalCode !== null).toBe(true);
    expect(fixture.rpcs.map(rpc => rpc.method)).toEqual([
      'fixture-machine:happyherd-side-chat-close-all', 'fixture-session:killSession',
    ]);
    expect(await readProjectManagers(fixture.home)).toEqual([]);
    expect(await hubWatchReaders.readProjectManagers(fixture.home)).toEqual([]);
    expect((await fixture.json(['list', '--legacy'])).report.projectManagers).toEqual([]);
    expect(await readProjectManager(fixture.home, PROJECT_ID)).toMatchObject({ status: 'removed', sessionId: SESSION_ID });
    for (const [file, text] of memory) expect(await readFile(file, 'utf8')).toBe(text);
    expect(await readFile(paths.roleFile, 'utf8')).toBe(instructions);
    const document = JSON.parse(await readFile(join(fixture.google, 'document.json'), 'utf8'));
    expect(document.tabs).toHaveLength(1);
    expect(document.tabs[0].tabProperties).toMatchObject({ tabId: active!.hubTabId, title: 'Archived: Fixture Project PM' });
    const archivedText = document.tabs[0].documentTab.body.content
      .flatMap((block: { paragraph: { elements: { textRun: { content: string } }[] } }) => block.paragraph.elements)
      .map((element: { textRun: { content: string } }) => element.textRun.content).join('');
    expect(archivedText)
      .toMatch(/^Archived PM: Fixture Project PM, session fixture-session\.\nProject: fixture-project\n/);
    const shownAfterRemoval = await fixture.json(['show', PROJECT_ID, '--legacy']);
    expect(shownAfterRemoval.report).toMatchObject({ projectManager: { status: 'removed' },
      session: { active: false, providerRunning: false, metadata: { lifecycleState: 'archived' } },
      memory: { working: { text: memory[1][1] }, longTerm: { text: memory[2][1] } } });
    const callsAfterRemoval = await fixture.calls();
    expect((await fixture.json(['remove', PROJECT_ID])).report.memoryKept).toBe(true);
    expect(fixture.rpcs).toHaveLength(2);
    expect(await fixture.calls()).toEqual(callsAfterRemoval);
  }, 90_000);

  it('refuses a Project permission denial before starting a provider or touching Google', async () => {
    fixture.denyProject = true;
    const refused = await fixture.create();
    expect(refused.code).toBe(1);
    expect(refused.report.error).toMatch(/403|Forbidden|permission|access/i);
    expect(fixture.launches).toBe(0);
    expect(fixture.requests.some(request => request.path === '/create-session')).toBe(false);
    expect(await fixture.calls()).toEqual([]);
    expect(await readProjectManager(fixture.home, PROJECT_ID)).toBeUndefined();
    await expect(stat(rolePaths(fixture.home, PROJECT_ID).root)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 30_000);

  it('keeps a created session removable after Docs access is refused and never duplicates it', async () => {
    await writeFile(join(fixture.google, 'denied'), 'fixture permission denied');
    const refused = await fixture.create();
    expect(refused.code).toBe(1);
    expect(refused.report).toMatchObject({ code: 'incomplete' });
    expect(refused.report.error).toContain('PERMISSION_DENIED');
    expect(refused.report.error).toContain(`bellox pm remove ${PROJECT_ID}`);
    expect(fixture.launches).toBe(1);
    expect(await readProjectManager(fixture.home, PROJECT_ID)).toMatchObject({ status: 'creating', sessionId: SESSION_ID });
    expect(await readProjectManagers(fixture.home)).toEqual([]);
    const second = await fixture.create();
    expect(second.code).toBe(1);
    expect(second.report.code).toBe('incomplete');
    expect(fixture.launches).toBe(1);
    expect((await fixture.calls()).some(call => call[1] === 'update_doc')).toBe(false);
    const paths = rolePaths(fixture.home, PROJECT_ID);
    await writeFile(paths.working, 'Retain partial-create memory.\n');
    await unlink(join(fixture.google, 'denied'));
    const removed = await fixture.json(['remove', PROJECT_ID]);
    expect(removed.code, removed.stdout + removed.stderr).toBe(0);
    expect(removed.report).toMatchObject({ memoryKept: true, projectManager: { status: 'removed', sessionId: SESSION_ID } });
    expect(fixture.provider?.exitCode !== null || fixture.provider?.signalCode !== null).toBe(true);
    expect(await readFile(paths.working, 'utf8')).toBe('Retain partial-create memory.\n');
    expect(await readProjectManagers(fixture.home)).toEqual([]);
  }, 60_000);

  it('uses the shared Hub reader and reports a damaged record before creating a session', async () => {
    const file = join(fixture.home, 'google', 'hub.json');
    await writeFile(file, '{"id":"incomplete-fixture"}');
    const refused = await fixture.create();
    expect(refused.code).toBe(1);
    expect(refused.report).toMatchObject({ code: 'damaged-record' });
    expect(refused.report.hint).toContain('bellox hub ensure');
    expect(refused.report.hint).toContain(file);
    expect(await readFile(file, 'utf8')).toBe('{"id":"incomplete-fixture"}');
    expect(fixture.launches).toBe(0);
    expect(fixture.requests.map(request => request.path)).toEqual(['/v1/auth']);
    expect(await fixture.calls()).toEqual([]);
  }, 30_000);
});
