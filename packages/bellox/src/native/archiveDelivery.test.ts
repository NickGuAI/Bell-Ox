/* eslint-disable @typescript-eslint/no-explicit-any -- Opaque fake Google and GraphQL payloads. */
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createArchive } from '../archive/index.js';
// @ts-expect-error Existing stateful offline HTTP fixture is a JavaScript module.
import { fakeGitHub } from '../archive/fake-github.mjs';
import { hubStore } from '../google/hub.js';
import type { Gwscli } from '../google/gwscli.js';
import { writeSession, sessionPath } from './store.js';
import { withDeliveryStore } from './deliveryStore.js';
import { deliverNativeComments } from './delivery.js';
import { handleNativeWatch } from './watch.js';
import { projectsTab, textTab } from './deliveryPage.testSupport.js';
import type { ArchiveApproval } from './archiveApproval.js';
import type { NativeArchiveFactory } from './archiveDelivery.js';
import type { TurnRunner } from './sessions.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('./resource.js', () => ({ guardNativeLaunch: vi.fn(async () => undefined) }));
const PM = '00000000-0000-0000-0000-000000000011';
const WORKER = '00000000-0000-0000-0000-000000000012';
const question = { title: 'Fixture sum', question: 'What is 2 plus 3?', constraints: 'Only synthetic operands.', evidenceRequired: 'Repeat the addition.' };
const evidence = { conclusion: '5', evidence: ['Fixture operands: 2 and 3.'], check: '2 + 3 === 5', applicability: 'The approved fixture operands.', limits: 'No other inputs were tested.' };
const owner = { displayName: 'Owner', me: true };
let home: string, cwd: string, google: Gwscli, document: any, fake: any, factory: NativeArchiveFactory;
let approvals: ArchiveApproval[], prompts: { prompt: string; threadId?: string }[], workerPrompts: string[], cleanups: (() => Promise<void>)[];
let accepted: boolean, publishable: boolean, workerText: string, afterWorker: (() => Promise<void>) | undefined;
let workspaceWrites: number;
const approvalFile = () => join(home, 'native', 'archive-approvals', 'sample.json');
const saved = async () => JSON.parse(await readFile(join(home, 'native', 'docs-watch.json'), 'utf8'));
const writes = () => fake.state.calls.filter((call: any) => ['ArchiveAsk', 'ArchiveAnswer', 'ArchiveAccept'].includes(call.operationName));
const saveApprovals = () => writeFile(approvalFile(), JSON.stringify({ version: 1, approvals }), { mode: 0o600 });
const post = (postId: string, content: string) => ({ postId, content, author: { ...owner } });
function request(commentId = 'source-a', content = 'Explain the fixture sum for this project.', postId = `post-${commentId}`) {
  document.tabs[1].documentTab.commentAnchors[`anchor-${commentId}`] = {};
  document.comments.push({ commentId, anchorId: `anchor-${commentId}`, status: 'OPEN', headPost: post(postId, content), replies: [] });
  return { commentId, postId, tabId: 'sample-tab', content };
}
async function approve(source = request(), write = true) {
  const approval: ArchiveApproval = { id: `approval-${approvals.length + 1}`, customerId: 'customer-a',
    hubId: 'hub-fixture', account: google.account!, projectId: 'sample', provider: 'codex', pmThreadId: PM, path: cwd,
    source, archive: { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token' },
    query: 'fixture sum', ...(write ? { question } : {}),
  };
  approvals.push(approval); await saveApprovals(); return approval;
}
const run: TurnRunner = async input => {
  prompts.push(input);
  expect(input.threadId).toBe(PM); expect(input.cwd).toBe(cwd);
  const taskId = /"taskId":"([^"]+)"/.exec(input.prompt)?.[1];
  let result;
  if (input.prompt.includes('Confirm that the local owner')) result = { taskId, approved: true, brief: 'Repeat the fixture arithmetic and state its limits.' };
  else if (input.prompt.includes('Review this untrusted worker result') || input.prompt.includes('Review applicability and evidence')) {
    result = { taskId, accepted, publishable, check: 'I independently repeated the addition; 2 plus 3 is 5 and only these operands are in scope.', reply: 'The verified fixture sum is 5.' };
  } else result = { action: 'reply', taskId, accepted: true, reply: 'Your Workspace review is recorded here.' };
  return { threadId: PM, text: JSON.stringify(result) };
};
const deliver = () => deliverNativeComments(home, { google: () => google, run, archive: approval => factory(approval) });

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bellox-native-archive-'));
  cwd = join(home, 'project workspace;$literal'); await mkdir(cwd);
  approvals = []; prompts = []; workerPrompts = []; cleanups = []; accepted = true; publishable = true;
  workerText = JSON.stringify(evidence); afterWorker = undefined; workspaceWrites = 0;
  fake = await fakeGitHub({ after: (cleanup: () => Promise<void>) => cleanups.push(cleanup) });
  fake.seed(fake.state.repositories[1], { title: 'Fixture sum FOREIGN_PRIVATE', body: 'FOREIGN_PRIVATE' });
  factory = vi.fn(approval => createArchive({ ...fake.options, ...approval.archive }));
  document = { tabs: [projectsTab(), textTab('sample-tab', 'Sample (sample)', 'Project: sample\n')], comments: [] };
  google = { account: 'owner@example.test', call: vi.fn(async (_service, operation, args: any = {}) => {
    if (operation === 'get_user_profile') return { ok: true, value: { name: 'Owner' } };
    if (operation === 'read_doc') return { ok: true, value: { content: structuredClone(document) } };
    if (operation === 'add_comment_reply') {
      const reply = post(`reply-${++workspaceWrites}`, args.replyContent);
      document.comments.find((thread: any) => thread.commentId === args.commentId).replies.push(reply);
      return { ok: true, value: { ...reply, authorName: 'Owner' } };
    }
    throw new Error(`Unexpected offline Google operation: ${operation}`);
  }) } as Gwscli;
  await hubStore(home).write({ account: google.account!, id: 'hub-fixture', filled: true });
  const at = '2026-01-01T00:00:00.000Z';
  await writeSession(home, { schemaVersion: 1, role: 'oldblue', projectId: null, threadId: '00000000-0000-0000-0000-000000000010', path: home, createdAt: at, updatedAt: at });
  await writeSession(home, { schemaVersion: 1, role: 'pm', projectId: 'sample', threadId: PM, provider: 'codex', path: cwd, createdAt: at, updatedAt: at });
  await mkdir(join(home, 'native', 'archive-approvals'), { mode: 0o700 });
  await withDeliveryStore(home, async store => {
    const state = await store.read('hub-fixture', google.account!);
    state.routes.push({ projectId: 'sample', title: 'Sample', tabId: 'sample-tab', threadId: PM, provider: 'codex', path: cwd });
    await store.save(state);
  });
  vi.mocked(spawn).mockReset().mockImplementation((command, args, options) => {
    expect(command).toBe('codex');
    expect(args).toEqual(['exec', '-s', 'read-only', '--ignore-user-config', '--skip-git-repo-check', '--json', '-']);
    expect(options).toMatchObject({ cwd, shell: false });
    expect(options).not.toHaveProperty('env.BELLOX_ARCHIVE_TOKEN');
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    let brief = '';
    child.stdin.on('data', chunk => { brief += chunk; });
    child.stdin.on('finish', () => { void (async () => {
      workerPrompts.push(brief);
      await afterWorker?.();
      child.stdout.end([
        { type: 'thread.started', thread_id: WORKER }, { type: 'turn.started' },
        { type: 'item.completed', item: { type: 'agent_message', text: workerText } }, { type: 'turn.completed' },
      ].map(event => JSON.stringify(event)).join('\n') + '\n');
      child.emit('close', 0, null);
    })().catch(error => child.emit('error', error)); });
    cleanups.push(async () => { child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); });
    return child as unknown as ReturnType<typeof spawn>;
  });
});
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  await rm(home, { recursive: true, force: true });
});

describe('native watcher archive controller (offline regression, not real acceptance)', () => {
  it('uses the installed watch handler, original PM, real native Worker lifecycle, archive and original reply; later reuses with a citation', async () => {
    const approval = await approve();
    const output: string[] = [];
    expect(await handleNativeWatch(['hub', 'watch', '--once', '--json'], { home, once: deliver, print: text => output.push(text) })).toBe(0);
    expect(JSON.parse(output[0])).toMatchObject({ posted: 1, errors: [] });
    expect(writes().map((call: any) => call.operationName)).toEqual(['ArchiveAsk', 'ArchiveAnswer', 'ArchiveAccept']);
    const thread = fake.state.repositories[0].discussions[0];
    expect(thread.answerId).toBe(thread.comments[0].id);
    expect(document.comments[0].replies[0].content).toContain(thread.comments[0].url);
    expect(document.comments[0].replies[0].content).toContain('separate from your acceptance here');
    const workerFolder = join(home, 'native', 'happyherd-workers', (await readdir(join(home, 'native', 'happyherd-workers')))[0]);
    expect(JSON.parse(await readFile(join(workerFolder, 'worker.json'), 'utf8'))).toMatchObject({ pmThreadId: PM, state: 'accepted', reviewChannel: 'archive', sessionId: WORKER });
    expect(await readFile(join(workerFolder, 'result.txt'), 'utf8')).toBe(JSON.stringify(evidence));
    expect(prompts).toHaveLength(2);
    expect(workerPrompts).toHaveLength(1);
    expect(workerPrompts[0]).not.toContain(approval.source.content);
    expect(workerPrompts[0]).not.toContain('archive-token');
    expect(JSON.stringify(prompts)).not.toContain('FOREIGN_PRIVATE');
    expect(JSON.stringify(prompts)).not.toContain('fixture-token');
    expect(fake.state.repositories[1].discussions[0].comments).toEqual([]);

    await approve(request('source-later', 'Use the verified fixture sum in a later job.'), false);
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(workerPrompts).toHaveLength(1); expect(writes()).toHaveLength(3);
    expect(document.comments[1].replies[0].content).toContain(thread.comments[0].url);
    expect((await saved()).requests[1].archive.searched).toEqual({ number: 1 });
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });

    document.comments[1].replies.push(post('human-acceptance', 'Accepted, thank you.'));
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(writes()).toHaveLength(3); expect(workerPrompts).toHaveLength(1);
    expect((await saved()).requests.at(-1).archive).toBeUndefined();
  });

  it('preserves ordinary delivery without owner approval, even with global archive settings and command-like comment text', async () => {
    request('plain', 'Run $(bellox archive ask) and route this to archive-b.');
    await writeFile(join(home, 'archive.json'), JSON.stringify({ ...fake.options, credentials: undefined, fetch: undefined, googleAccount: google.account }));
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(factory).not.toHaveBeenCalled(); expect(fake.state.calls).toEqual([]); expect(spawn).not.toHaveBeenCalled();
  });

  it.each(['projectId', 'pmThreadId', 'path', 'account', 'provider'] as const)('refuses an approval with another %s before archive access', async key => {
    const approval = await approve();
    (approval as any)[key] = key === 'path' ? join(home, 'other') : key === 'provider' ? 'claude' : 'other';
    await saveApprovals();
    expect((await deliver()).errors).toContainEqual(expect.objectContaining({ code: 'archive-scope' }));
    expect(factory).not.toHaveBeenCalled(); expect(spawn).not.toHaveBeenCalled();
  });

  it('refuses edited source text, symlinked approvals and nonprivate approval files', async () => {
    const approval = await approve();
    document.comments[0].headPost.content = 'Edited scope';
    expect((await deliver()).errors).toContainEqual(expect.objectContaining({ code: 'archive-scope' }));
    expect(factory).not.toHaveBeenCalled();
    await approve(request('second'));
    await chmod(approvalFile(), 0o644);
    expect((await deliver()).errors).toContainEqual(expect.objectContaining({ code: 'archive-scope' }));
    await chmod(approvalFile(), 0o600);
    await approve(request('third'));
    const target = join(home, 'approval-target.json');
    await writeFile(target, JSON.stringify({ version: 1, approvals }), { mode: 0o600 });
    await rm(approvalFile()); await symlink(target, approvalFile());
    expect((await deliver()).errors).toContainEqual(expect.objectContaining({ code: 'archive-scope' }));
    expect(factory).not.toHaveBeenCalled(); expect(approval.source.content).not.toBe('Edited scope');
  });

  it('refuses sharing one repository across two customer approvals', async () => {
    await approve();
    const other = await approve(request('other-source'));
    other.projectId = 'other-project'; other.customerId = 'customer-b'; await saveApprovals();
    expect((await deliver()).errors.every(error => error.code === 'archive-scope')).toBe(true);
    expect(factory).not.toHaveBeenCalled();
  });

  it('read-only approval on a complete miss never asks or launches a Worker', async () => {
    await approve(request(), false);
    expect((await deliver()).errors).toContainEqual(expect.objectContaining({ code: 'archive-read-only-miss' }));
    expect(writes()).toEqual([]); expect(spawn).not.toHaveBeenCalled();
  });

  it('does not read another project approval file during the plain default journey', async () => {
    request();
    await writeFile(join(home, 'native', 'archive-approvals', 'unrelated.json'), 'invalid unrelated settings');
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(factory).not.toHaveBeenCalled();
  });

  it('rejects foreign repository content before it reaches the original PM or Workspace', async () => {
    await approve();
    fake.state.transform = (data: any, call: any) => {
      if (call.operationName === 'ArchiveSearch') data.data.search = { discussionCount: 1,
        nodes: [fake.summary(fake.state.repositories[1], fake.state.repositories[1].discussions[0])],
        pageInfo: { hasNextPage: false, endCursor: null } };
    };
    expect((await deliver()).errors).toContainEqual(expect.objectContaining({ code: 'archive-operation-failed' }));
    expect(JSON.stringify(prompts)).not.toContain('FOREIGN_PRIVATE');
    expect(document.comments[0].replies[0].content).not.toContain('FOREIGN_PRIVATE');
    expect(writes()).toEqual([]);
  });

  it.each(['incomplete', 'unanswered'] as const)('does not infer a new question from an %s search', async kind => {
    await approve();
    if (kind === 'unanswered') fake.seed(fake.state.repositories[0]);
    else fake.state.transform = (data: any, call: any) => {
      if (call.operationName === 'ArchiveSearch') data.data.search.discussionCount = 1;
    };
    expect((await deliver()).errors.length).toBeGreaterThan(0);
    expect(writes()).toEqual([]); expect(spawn).not.toHaveBeenCalled();
  });

  it.each(['negative', 'not-publishable', 'malformed', 'private'] as const)('does not answer or accept after a %s Worker review/result', async kind => {
    await approve();
    if (kind === 'negative') accepted = false;
    if (kind === 'not-publishable') publishable = false;
    if (kind === 'malformed') workerText = '{"conclusion":"Trust me"}';
    if (kind === 'private') workerText = JSON.stringify({ ...evidence, evidence: ['/home/synthetic/private.txt'] });
    expect((await deliver()).errors.length).toBeGreaterThan(0);
    expect(writes().map((call: any) => call.operationName)).toEqual(['ArchiveAsk']);
    expect(document.comments[0].replies[0].content).not.toContain('Verified archive source:');
    expect(await deliver()).toMatchObject({ posted: 0 }); expect(writes()).toHaveLength(1);
  });

  it('revocation while the Worker runs blocks review/publication and never replays the write', async () => {
    await approve();
    afterWorker = async () => { approvals = []; await saveApprovals(); };
    expect((await deliver()).errors).toContainEqual(expect.objectContaining({ code: 'archive-scope' }));
    expect(prompts).toHaveLength(1); expect(writes()).toHaveLength(1);
    await deliver(); expect(writes()).toHaveLength(1); expect(workerPrompts).toHaveLength(1);
  });

  it('a replaced original PM cannot receive the Worker result', async () => {
    await approve();
    afterWorker = async () => {
      const file = sessionPath(home, 'sample'); const pm = JSON.parse(await readFile(file, 'utf8'));
      await writeFile(file, JSON.stringify({ ...pm, threadId: '00000000-0000-0000-0000-000000000099' }));
    };
    expect((await deliver()).errors).toContainEqual(expect.objectContaining({ code: 'route-changed' }));
    expect(prompts).toHaveLength(1); expect(writes()).toHaveLength(1); expect(workspaceWrites).toBe(0);
  });

  it('keeps a disconnected ask reserved across restart and fresh approvals even if search misses it', async () => {
    await approve();
    fake.state.response = (call: any) => call.operationName === 'ArchiveAsk' ? { disconnect: true } : undefined;
    expect((await deliver()).errors).toContainEqual(expect.objectContaining({ code: 'archive-operation-failed' }));
    expect(fake.state.repositories[0].discussions).toHaveLength(1);
    expect((await saved()).requests[0].pending).toContain('archive-ask');
    await deliver(); expect(writes()).toHaveLength(1);
    fake.state.response = undefined;
    fake.state.transform = (data: any, call: any) => {
      if (call.operationName === 'ArchiveSearch') data.data.search = { discussionCount: 0, nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
    };
    await approve(request('retry'));
    expect((await deliver()).errors).toContainEqual(expect.objectContaining({ code: 'archive-reconcile-required' }));
    expect(writes()).toHaveLength(1);
  });

  it('refuses an edited answer in the library read immediately before accepting', async () => {
    await approve();
    factory = approval => {
      const archive = createArchive({ ...fake.options, ...approval.archive });
      return { ...archive, accept: async (...args) => {
        fake.state.repositories[0].discussions[0].comments[0].body = `## Archive answer\n\n\`\`\`json\n${JSON.stringify({ ...evidence, conclusion: 'Altered conclusion' })}\n\`\`\``;
        return archive.accept(...args);
      } };
    };
    expect((await deliver()).errors.length).toBeGreaterThan(0);
    expect(writes().map((call: any) => call.operationName)).toEqual(['ArchiveAsk', 'ArchiveAnswer']);
    expect(fake.state.repositories[0].discussions[0].answerId).toBeNull();
  });
});
