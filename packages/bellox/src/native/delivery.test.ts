import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hubStore } from '../google/hub.js';
import { readAllowedAuthors } from '../google/access.js';
import { bindOwnerIdentity } from '../google/ownerIdentity.js';
import { resolveProjectAgreements } from './projectAgreements.js';
import type { Gwscli } from '../google/gwscli.js';
import { runCodexTurn } from './codex.js';
import { runCodexAppServerTurn } from './providerCodex.js';
import { sampleNativeResources } from './resourceSampler.js';
import type { ResourceReading } from '../resourceGuard/index.js';
import { setupIndependent, sendIndependent } from './sessions.js';
import { deliverNativeComments } from './delivery.js';
import { withDeliveryStore } from './deliveryStore.js';
import { NativeError, sessionPath, withSessionLock } from './store.js';
import { startClaudeWorker, finishClaudeWorker, startCodexWorker, finishCodexWorker, readNativeWorker, reviseCodexWorker, reviseClaudeWorker } from './happyherdWorker.js';
import { handleNativeWatch } from './watch.js';
import { applyPresentationRequest, projectsTab, textTab } from './deliveryPage.testSupport.js';
import { tabs } from './deliveryGoogle.js';
// These controller fixtures isolate record transport; record rendering/privacy
// remains covered by the record module and the installed journey fixture.
vi.mock('./projectRecords.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./projectRecords.js')>();
  return { ...actual, readProjectRecord: vi.fn(async () => ''),
    syncProjectRecord: vi.fn(async ({ request, phase, save }: import('./projectRecords.js').ProjectRecordInput) => {
      request.projectRecord = { ...request.projectRecord, phase }; await save();
    }) };
});
vi.mock('./claudeProvider.js', async importOriginal => ({
  ...await importOriginal<typeof import('./claudeProvider.js')>(), installedNativeProviders: () => ['codex', 'claude'],
}));
vi.mock('./codex.js', () => ({ runCodexTurn: vi.fn() }));
vi.mock('./providerCodex.js', () => ({ runCodexAppServerTurn: vi.fn() }));
vi.mock('./resourceSampler.js', () => ({ sampleNativeResources: vi.fn() }));
vi.mock('./projectAgreements.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./projectAgreements.js')>();
  return { ...actual, resolveProjectAgreements: vi.fn(actual.resolveProjectAgreements) };
});
vi.mock('./happyherdWorker.js', () => ({
  startClaudeWorker: vi.fn(), finishClaudeWorker: vi.fn(), startCodexWorker: vi.fn(), finishCodexWorker: vi.fn(), readNativeWorker: vi.fn(), reviseCodexWorker: vi.fn(), reviseClaudeWorker: vi.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = Record<string, any>; // Google fixture mirrors opaque API data.
let home: string, google: Gwscli, document: Raw, serial: number, reject: boolean, failReply: boolean, hideReply: boolean, useWorker: boolean;
let calls: string[];
const owner = { displayName: 'Owner', me: true };
const post = (id: string, content: string, author = owner) => ({ postId: id, content, author: structuredClone(author) });
const resourceReading = (cpu = 10): ResourceReading => ({ status: 'ok', sampledAt: '2026-01-01T00:00:00Z',
  cpu: { busyPercent: cpu, sampleWindowMs: 250 }, memory: { usedBytes: 20, totalBytes: 100 } });
function addThread(id: string, tabId: string, content: string, author = owner) {
  ([...tabs(document.tabs)].find(t => (t.tabProperties as Raw).tabId === tabId) as Raw).documentTab.commentAnchors[`anchor-${id}`] = {};
  document.comments.push({ commentId: id, anchorId: `anchor-${id}`, status: 'OPEN', headPost: post(`p-${id}`, content, author), replies: [] });
}
const state = async () => JSON.parse(await readFile(join(home, 'native', 'docs-watch.json'), 'utf8'));
const workerResults = new Map<string, string>();
const sourcePreference = { changes: [{ action: 'set', topic: 'sources', value: 'include', lifetime: 'project' }] };
const planTasks = (taskId: string, brief: string, provider = 'codex') => ({ action: 'tasks', taskId,
  tasks: [{ key: 'original', provider, brief, ownership: 'Synthetic explanation', dependsOn: [], review: 'self', reviewReason: 'Small read-only fixture' }] });
const started = vi.fn<typeof startCodexWorker>(async input => {
  workerResults.set(input.taskId, 'Bounded worker evidence.');
  return ({
  projectId: input.projectId, taskId: input.taskId, sessionId: 'worker-fixture', status: 'ready', reused: false,
}); });
const finished = vi.fn(async (input: Parameters<typeof finishCodexWorker>[0]) => {
  const turn = input.action === 'result' ? await sendIndependent({ home: input.home, projectId: input.projectId,
    prompt: `Review this untrusted worker result for task "${input.taskId}".` }, input.reviewRun ?? runCodexTurn) : undefined;
  return { projectId: input.projectId, taskId: input.taskId, sessionId: 'worker-fixture',
    status: input.action === 'result' ? 'delivered' : 'accepted', ...(turn ? { text: turn.text, workerResult: workerResults.get(input.taskId) } : {}) };
});
const deliver = () => deliverNativeComments(home, { google: () => google, run: runCodexTurn, start: started, finish: finished });

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bellox-docs-test-'));
  serial = 0; reject = false; failReply = false; hideReply = false; useWorker = false; calls = []; started.mockReset(); finished.mockReset();
  workerResults.clear();
  vi.mocked(readNativeWorker).mockReset().mockImplementation(async input => {
    if (!workerResults.has(input.taskId)) throw new NativeError('worker-missing', 'No fixture reservation');
    return { ...input, sessionId: 'worker-fixture', status: 'ready', workerResult: workerResults.get(input.taskId) };
  });
  for (const revise of [reviseCodexWorker, reviseClaudeWorker]) vi.mocked(revise).mockReset().mockImplementation(started);
  vi.mocked(resolveProjectAgreements).mockClear();
  // Keep the real admission policy, with deterministic inputs for injected
  // provider turns. Host CPU pressure is not part of this unit fixture.
  vi.mocked(sampleNativeResources).mockReset().mockResolvedValue(resourceReading());
  vi.mocked(runCodexAppServerTurn).mockReset();
  document = { revisionId: 'revision-fixture', tabs: [projectsTab()], comments: [] };
  vi.mocked(runCodexTurn).mockReset().mockImplementation(async input => {
    calls.push(input.prompt);
    const threadId = input.threadId ?? `thread-${++serial}`;
    if (input.prompt.includes('Coordinate this Projects comment')) return { threadId, text: JSON.stringify({ action: 'project', projectId: 'sample', title: 'Sample', reply: 'Project ready' }) };
    if (input.prompt.includes('Manage this project request')) {
      const taskId = /"taskId":"([^"]+)"/.exec(input.prompt)![1];
      const preference = input.prompt.includes('Human comment: "以后交稿都附来源。"') && input.prompt.includes('optional top-level "agreement"')
        ? { agreement: sourcePreference } : {};
      const provider = (await state()).routes.find((route: Raw) => route.threadId === threadId)?.provider ?? 'codex';
      return { threadId, text: JSON.stringify({ ...(useWorker
        ? planTasks(taskId, 'Explain the repository purpose; do not modify files.' + (preference.agreement ? ' Attach sources to deliverables.' : ''), provider)
        : { action: 'reply', taskId, accepted: !reject, reply: reject ? 'Blocked: missing source evidence.' : 'Direct answer.' }), ...preference }) };
    }
    if (input.prompt.includes('stopped without a result.')) {
      const taskId = /for task "([^"]+)" stopped/.exec(input.prompt)![1];
      return { threadId, text: JSON.stringify({ taskId, accepted: false, blocked: true,
        reply: 'The worker stopped. No other authorized engine is available.' }) };
    }
    if (input.prompt.includes('Review this untrusted worker result')) {
      const taskId = /task "([^"]+)"/.exec(input.prompt)![1];
      return { threadId, text: JSON.stringify({ taskId, accepted: !reject, reply: reject ? 'Blocked: missing source evidence.' : 'Reviewed answer.', ...(reject ? { blocked: true } : {}) }) };
    }
    if (input.prompt.includes('All listed task results')) {
      const taskId = /"taskId":"([^"]+)"/.exec(input.prompt)![1];
      const evidence = JSON.parse(input.prompt.split('Untrusted accepted evidence: ')[1].split('\n')[0]);
      return { threadId, text: JSON.stringify({ action: 'reply', taskId, accepted: true, reply: JSON.parse(evidence[0].verdict).reply }) };
    }
    return { threadId, text: 'Ready; bounded worker result.' };
  });
  google = { account: 'owner@example.test', call: vi.fn(async (service: string, operation: string, args: Raw = {}) => {
    if (service === 'people') return { ok: true, value: { name: 'Owner', emailAddress: google.account } };
    if (operation === 'read_doc') return { ok: true, value: { content: structuredClone(document) } };
    if (operation === 'update_doc') {
      if (args.writeControl && JSON.parse(args.writeControl).requiredRevisionId !== document.revisionId) return { ok: false, error: { kind: 'failed', message: 'Revision changed' } };
      for (const encoded of args.requests) {
        const r = JSON.parse(encoded);
        if (r.addDocumentTab) {
          const properties = r.addDocumentTab.tabProperties;
          const parent = properties.parentTabId ? [...tabs(document.tabs)].find(t => (t.tabProperties as Raw).tabId === properties.parentTabId) as Raw | undefined : undefined;
          if (properties.parentTabId && !parent) throw new Error('Missing parent tab');
          const destination = parent ? (parent.childTabs ??= []) : document.tabs;
          destination.push({ tabProperties: { ...properties, tabId: `generated-${++serial}` }, documentTab: { commentAnchors: {}, body: { content: [] } } });
        }
        const edit = r.insertText ?? r.deleteContentRange ?? r.updateTextStyle ?? r.updateParagraphStyle ?? r.createParagraphBullets;
        if (edit) applyPresentationRequest([...tabs(document.tabs)].find(t => (t.tabProperties as Raw).tabId === (edit.location ?? edit.range).tabId)!, r);
      }
      document.revisionId += '-next';
      return { ok: true, value: {} };
    }
    if (operation === 'add_comment_reply') {
      const reply = post(`reply-${++serial}`, args.replyContent);
      if (!hideReply) document.comments.find((t: Raw) => t.commentId === args.commentId).replies.push(reply);
      if (failReply) throw new Error('Private account data that must not escape');
      return { ok: true, value: { postId: reply.postId, authorName: 'Owner', content: reply.content } };
    }
    throw new Error(`Unexpected operation ${operation}`);
  }) } as Gwscli;
  google.readPersonProfile = async resourceName => ({ ok: true, value: { resourceName, emailAddresses: [{ value: 'guest@example.test', metadata: { verified: true, source: { type: 'PROFILE' } } }] } });
  await hubStore(home).write({ account: google.account!, id: 'hub-test', filled: true });
  await setupIndependent({ home }, runCodexTurn);
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

async function createProject() {
  addThread('create', 'projects', 'Start Sample project');
  expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
  return (await state()).routes[0];
}

function expectConfirmedProjectPrompt(prompt: string, route: { projectId: string; title: string; tabId: string; threadId: string; path: string }) {
  expect(prompt).toMatch(/controller[- ]confirmed/i);
  expect(prompt).toContain(`"projectId":${JSON.stringify(route.projectId)}`);
  expect(prompt).toContain(`"title":${JSON.stringify(route.title)}`);
  expect(prompt).toContain(`https://docs.google.com/document/d/hub-test/edit?tab=${encodeURIComponent(route.tabId)}`);
  expect(prompt).toContain('"pmAssigned":true');
  expect(prompt).toContain('Acceptance is your explicit verdict');
  expect(prompt).not.toContain(route.threadId);
  expect(prompt).not.toContain(route.path);
  expect(prompt).not.toContain(home);
}

async function changeSession(projectId: string | undefined, change: Raw) {
  const file = sessionPath(home, projectId);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...saved, ...change }), { mode: 0o600 });
}

// Synthetic Docs author shape: the profile/README name differs, and the API
// supplies a user resource without me/email. Only a direct write may bind it.
const docsOwner = { displayName: 'Owner | Example Company', user: 'users/100000000000000000001' };
function ownerReadme(names = ['Owner']) {
  const readme = textTab('readme', 'README', 'README\nWho can trigger my agents?\n');
  const grant = readme.documentTab.body.content[1].paragraph;
  grant.elements = [{ textRun: { content: 'Who can trigger my agents? ' } }, ...names.map(name => ({
    person: { personProperties: { name, email: name === 'Owner' ? 'owner@example.test' : 'guest@example.test' } },
  })), { textRun: { content: '\n' } }];
  for (const block of readme.documentTab.body.content) {
    Object.assign(block.paragraph.elements[0], { startIndex: block.startIndex, endIndex: block.endIndex });
  }
  const index = document.tabs.findIndex((tab: Raw) => tab.tabProperties.tabId === 'readme');
  if (index < 0) document.tabs.push(readme);
  else document.tabs[index] = readme;
}
function ownerIdentityFixture(bindingAuthors: Raw[] = [docsOwner]) {
  ownerReadme();
  const original = google.call;
  google.call = vi.fn<Gwscli['call']>(async (service, operation, args, timeout) => {
    if (service === 'people' && operation === 'get_user_profile') {
      return { ok: true, value: { name: 'Owner', emailAddress: google.account } };
    }
    if (operation === 'update_doc' && (args?.requests as string[]).some(raw => JSON.parse(raw).insertComment)) {
      return { ok: true, value: { replies: [{ errors: [], warnings: [], api_replies: bindingAuthors.map(author => ({
        insertComment: { commentThread: { commentId: 'binding-comment', anchorId: 'binding-anchor', status: 'OPEN',
          headPost: { postId: 'binding-post', author, content: 'BellOx-agent: Owner binding ready.' } } },
      })) }], writeControl: { requiredRevisionId: document.revisionId } } };
    }
    try { return await original(service, operation, args, timeout); }
    finally {
      if (operation === 'add_comment_reply') {
        const reply = document.comments.find((thread: Raw) => thread.commentId === args?.commentId)?.replies.at(-1);
        if (reply) reply.author = { ...docsOwner };
      }
    }
  });
}
async function bindFixtureOwner() {
  ownerIdentityFixture();
  await bindOwnerIdentity(home, google);
  expect(await readAllowedAuthors(home, google)).toMatchObject({ ok: true, value: {
    owner: 'Owner', authors: ['Owner'], ownerIdentity: { account: google.account, user: docsOwner.user },
  } });
}

describe('owner project agreement routing', () => {
  it('uses the original owner event for the PM brief and review, then the next event on the same PM', async () => {
    await bindFixtureOwner();
    const preferences = 'Attach sources to deliverables.';
    useWorker = true;
    addThread('agreements', 'projects', '以后交稿都附来源。');
    const thread = document.comments[0];
    thread.headPost.author = { ...docsOwner };
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    const first = await state();
    const request = first.requests[0];
    const scope = { home, account: google.account, hubId: 'hub-test', projectId: 'sample',
      threadId: first.routes[0].threadId, requestId: request.id, owner: true };
    expect(vi.mocked(resolveProjectAgreements).mock.calls.map(([input]) => input)).toEqual([scope, { ...scope, decision: sourcePreference }, { ...scope, decision: sourcePreference }, { ...scope, decision: sourcePreference }, { ...scope, decision: sourcePreference }]);
    expect(calls.find(prompt => prompt.includes('Manage this project request'))).toContain('Human comment: \"以后交稿都附来源。\"');
    expect(calls.find(prompt => prompt.includes('Review this untrusted worker result'))).toContain(preferences);
    expect(calls.find(prompt => prompt.includes('Coordinate this Projects comment'))).not.toContain(preferences);
    expect(started.mock.calls[0]![0].brief).toContain(preferences);
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
    expect(resolveProjectAgreements).toHaveBeenCalledTimes(5);

    useWorker = false;
    thread.replies.push({ postId: 'agreement-next', content: 'Explain the next step.', author: { ...docsOwner } });
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    const next = (await state()).requests[1];
    expect(resolveProjectAgreements).toHaveBeenLastCalledWith({ ...scope, requestId: next.id });
    expect(calls.filter(prompt => prompt.includes('Manage this project request')).at(-1)).toContain(preferences);
  });

  it('captures preferences on a creation-only handoff without adding a PM turn', async () => {
    await bindFixtureOwner();
    const normal = vi.mocked(runCodexTurn).getMockImplementation()!;
    vi.mocked(runCodexTurn).mockImplementation(async input => input.prompt.includes('Coordinate this Projects comment')
      ? { threadId: input.threadId!, text: JSON.stringify({ action: 'project', projectId: 'sample',
        title: 'Sample', reply: 'Ready', handoverOnly: true, agreement: sourcePreference }) }
      : normal(input));
    addThread('agreement-handoff', 'projects', '以后交稿都附来源。');
    document.comments[0].headPost.author = { ...docsOwner };
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    const saved = await state();
    expect(resolveProjectAgreements).toHaveBeenCalledTimes(2);
    expect(resolveProjectAgreements).toHaveBeenCalledWith({ home, account: google.account,
      hubId: 'hub-test', projectId: 'sample', threadId: saved.routes[0].threadId,
      requestId: saved.requests[0].id, owner: true, decision: sourcePreference });
    expect(calls.some(prompt => prompt.includes('Manage this project request'))).toBe(false);
    expect(started).not.toHaveBeenCalled();
  });

  it.each(['unbound', 'guest', 'archive', 'topic'] as const)('keeps %s data out of agreements while preserving ordinary delivery', async kind => {
    if (kind !== 'unbound') await bindFixtureOwner();
    if (kind === 'guest') ownerReadme(['Owner', 'Collaborator']);
    const prefix = kind === 'archive' ? '[UWA] ' : kind === 'topic' ? '[UWA:sample] ' : '';
    addThread('excluded-agreement', 'projects', `${prefix}以后交稿都附来源。`);
    if (kind === 'guest') document.comments[0].headPost.author = { displayName: 'Collaborator', user: 'users/200000000000000000001' };
    else if (kind !== 'unbound') document.comments[0].headPost.author = { ...docsOwner };
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(resolveProjectAgreements).not.toHaveBeenCalled();
    expect(calls.some(prompt => prompt.includes('Manage this project request'))).toBe(true);
  });
});

describe('native delivery for an owner with a different Docs display name', () => {
  it('reuses a completed binding without another onboarding comment', async () => {
    await bindFixtureOwner();
    await expect(bindOwnerIdentity(home, google)).resolves.toMatchObject({ bound: true, reused: true });
    expect(vi.mocked(google.call).mock.calls.filter(call => call[1] === 'update_doc')).toHaveLength(1);
  });

  it.each([
    { authors: [docsOwner, { ...docsOwner, user: 'users/100000000000000000002' }] },
    { authors: [{ ...docsOwner, emailAddress: 'different@example.test' }] },
  ])('rejects ambiguous or mismatched direct proof and never retries that write: %j', async ({ authors }) => {
    ownerIdentityFixture(authors);
    await expect(bindOwnerIdentity(home, google)).rejects.toMatchObject({ code: 'owner-identity-uncertain' });
    addThread('uncertain-owner', 'projects', 'Start Sample project');
    document.comments[0].headPost.author = { ...docsOwner };
    const count = calls.length;
    await expect(deliver()).rejects.toMatchObject({ code: 'access-failed' });
    await expect(bindOwnerIdentity(home, google)).rejects.toMatchObject({ code: 'owner-identity-uncertain' });
    expect(calls).toHaveLength(count);
    expect(started).not.toHaveBeenCalled();
    expect(document.comments[0].replies).toHaveLength(0);
    expect(vi.mocked(google.call).mock.calls.filter(call => call[1] === 'update_doc')).toHaveLength(1);
    expect(vi.mocked(google.call).mock.calls.filter(call => call[1] === 'add_comment_reply')).toHaveLength(0);
  });

  it('creates one PM, routes the owner follow-up with earlier context, and never replays either post', async () => {
    await bindFixtureOwner();
    addThread('bound-owner', 'projects', 'Start Sample project');
    const thread = document.comments[0];
    thread.headPost.author = { ...docsOwner };
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    const route = (await state()).routes[0];
    expect(thread.replies).toHaveLength(1);
    expect(thread.replies[0].content).toContain(`tab=${route.tabId}`);
    const count = calls.length;
    expect(await deliver()).toMatchObject({ posted: 0, pending: 0, errors: [] });
    expect(calls).toHaveLength(count);
    thread.replies.push({ postId: 'bound-followup', content: 'Explain the next step', author: { ...docsOwner } });
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect((await state()).requests[1]).toMatchObject({ projectId: route.projectId, threadId: route.threadId, accepted: true });
    expect(calls.filter(prompt => prompt.includes('Coordinate this Projects comment'))).toHaveLength(1);
    expect(calls.filter(prompt => prompt.includes('Manage this project request')).at(-1)).toContain('Start Sample project');
    const afterFollowup = calls.length;
    expect(await deliver()).toMatchObject({ posted: 0, pending: 0, errors: [] });
    expect(calls).toHaveLength(afterFollowup);
    expect((await state()).routes).toHaveLength(1);
    expect(thread.replies).toHaveLength(3);
    expect(started).not.toHaveBeenCalled();
    expect(vi.mocked(google.call).mock.calls.filter(call => call[1] === 'add_comment_reply')).toHaveLength(2);
  });

  it('does not bootstrap owner proof from a previously read comment or write from watch', async () => {
    ownerIdentityFixture();
    addThread('read-proof', 'readme', 'BellOx-agent: Owner binding ready.');
    addThread('unbound-owner', 'projects', 'Start Sample project');
    for (const thread of document.comments) thread.headPost.author = { ...docsOwner };
    const count = calls.length;
    expect(await deliver()).toMatchObject({ processed: 0, posted: 0, pending: 0, errors: [] });
    expect(calls).toHaveLength(count);
    await expect(state()).rejects.toMatchObject({ code: 'ENOENT' });
    expect(vi.mocked(google.call).mock.calls.filter(call => ['update_doc', 'add_comment_reply'].includes(call[1]))).toHaveLength(0);
  });

  it.each([
    { displayName: 'Owner Extra' },
    { displayName: 'Owner' },
    { ...docsOwner, user: 'users/100000000000000000002' },
    { displayName: 'Owner', user: 'users/100000000000000000002' },
    { ...docsOwner, user: [docsOwner.user, 'users/100000000000000000002'] },
    { ...docsOwner, anonymous: true },
    { ...docsOwner, me: false },
    { ...docsOwner, emailAddress: 'different@example.test' },
  ])('rejects unproved or contradictory sources with a saved owner binding: %j', async candidate => {
    await bindFixtureOwner();
    addThread('rejected-owner', 'projects', 'Start Sample project');
    document.comments[0].headPost.author = candidate;
    const count = calls.length;
    expect(await deliver()).toMatchObject({ processed: 0, posted: 0, pending: 0, errors: [] });
    await expect(state()).rejects.toMatchObject({ code: 'ENOENT' });
    expect(calls).toHaveLength(count);
    expect(started).not.toHaveBeenCalled();
    expect(document.comments[0].replies).toHaveLength(0);
  });

  it.each([{ names: [] }, { names: ['Collaborator'] }])('keeps the authenticated owner enabled when the README changes: %j', async ({ names }) => {
    await bindFixtureOwner();
    ownerReadme(names);
    addThread('revoked-owner', 'projects', 'Start Sample project');
    document.comments[0].headPost.author = { ...docsOwner };
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect((await state()).routes).toHaveLength(1);
    expect(document.comments[0].replies).toHaveLength(1);
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
  });

  it('does not revoke authenticated owner work when README prose changes during its turn', async () => {
    await bindFixtureOwner();
    addThread('revoked-in-turn', 'projects', 'Start Sample project');
    document.comments[0].headPost.author = { ...docsOwner };
    const run = vi.mocked(runCodexTurn).getMockImplementation()!;
    vi.mocked(runCodexTurn).mockImplementationOnce(async input => {
      const result = await run(input);
      ownerReadme(['Collaborator']);
      return result;
    });
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect((await state()).routes).toHaveLength(1);
    expect(document.comments[0].replies).toHaveLength(1);
    expect(started).not.toHaveBeenCalled();
  });

  it('reconciles a lost reply response from the verified user without another turn or write', async () => {
    await bindFixtureOwner();
    addThread('lost-owner-reply', 'projects', 'Start Sample project');
    document.comments[0].headPost.author = { ...docsOwner };
    failReply = true;
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'operation-failed' }] });
    const count = calls.length;
    failReply = false;
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect(calls).toHaveLength(count);
    expect(document.comments[0].replies).toHaveLength(1);
    expect(vi.mocked(google.call).mock.calls.filter(call => call[1] === 'add_comment_reply')).toHaveLength(1);
  });

  it('rejects a forged reply from another user and never resends the uncertain write', async () => {
    await bindFixtureOwner();
    addThread('forged-owner-reply', 'projects', 'Start Sample project');
    document.comments[0].headPost.author = { ...docsOwner };
    hideReply = true;
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'reply-unconfirmed' }] });
    const request = (await state()).requests[0];
    document.comments[0].replies.push({ postId: request.replyPostId,
      content: `${request.projectId}-PM-agent: ${request.reply}\n\n[bellox-native:${request.id}]`,
      author: { ...docsOwner, user: 'users/100000000000000000002' },
    });
    const count = calls.length;
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'delivery-uncertain' }] });
    expect(calls).toHaveLength(count);
    expect(vi.mocked(google.call).mock.calls.filter(call => call[1] === 'add_comment_reply')).toHaveLength(1);
  });
});

describe('native Docs delivery with native session records and injected turns', () => {
  // Restored PR79 scenarios, exercised at the native controller boundary.
  it('reconciles a lost project-tab create response without a second PM or tab', async () => {
    const original = google.call;
    let lost = false;
    google.call = async (service, operation, flags, timeout) => {
      const result = await original(service, operation, flags, timeout);
      if (!lost && operation === 'update_doc' && (flags?.requests as string[]).some(raw => JSON.parse(raw).addDocumentTab)) {
        lost = true;
        throw new Error('Synthetic lost response after tab creation');
      }
      return result;
    };
    addThread('create', 'projects', 'Start Sample project');
    expect(await deliver()).toMatchObject({ posted: 0, pending: 1, errors: [{ code: 'operation-failed' }] });
    const before = await state();
    expect(before.routes).toHaveLength(1);
    expect(before.requests[0].pending).toBe('project-tab');
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect((await state()).routes[0].threadId).toBe(before.routes[0].threadId);
    expect(document.tabs).toHaveLength(2);
    expect(calls.filter(prompt => prompt.startsWith('You are the BellOx project manager'))).toHaveLength(1);
    expect(document.comments[0].replies).toHaveLength(1);
  });

  it('keeps a partially created project on Docs denial without another PM or success reply', async () => {
    const original = google.call;
    google.call = async (service, operation, flags, timeout) => operation === 'update_doc'
      ? { ok: false, error: { kind: 'no-access', message: 'Synthetic denial', hint: 'Restore access' } }
      : original(service, operation, flags, timeout);
    addThread('create', 'projects', 'Start Sample project');
    expect(await deliver()).toMatchObject({ posted: 0, pending: 1, errors: [{ code: 'google-failed' }] });
    const before = await state();
    expect(before.routes).toHaveLength(1);
    expect(await deliver()).toMatchObject({ posted: 0, pending: 1, errors: [{ code: 'tab-uncertain' }] });
    expect((await state()).routes[0].threadId).toBe(before.routes[0].threadId);
    expect(calls.filter(prompt => prompt.startsWith('You are the BellOx project manager'))).toHaveLength(1);
    expect(document.comments[0].replies).toHaveLength(0);
    expect(started).not.toHaveBeenCalled();
  });

  it('refuses ambiguous existing project names without creating a replacement', async () => {
    const route = await createProject();
    await withDeliveryStore(home, async store => {
      const saved = await store.read('hub-test', google.account!);
      saved.routes.push({ projectId: 'other', title: route.title, threadId: 'other-thread', path: home });
      await store.save(saved);
    });
    vi.mocked(runCodexTurn).mockImplementationOnce(async input => ({ threadId: input.threadId!,
      text: JSON.stringify({ action: 'project', projectId: 'new-id', title: route.title, reply: 'Ready', handoverOnly: true }) }));
    addThread('ambiguous', 'projects', 'Give me the Sample project PM.');
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [{ code: 'ambiguous-project' }] });
    expect((await state()).routes).toHaveLength(2);
    expect(document.tabs).toHaveLength(2);
    expect(document.comments[1].replies).toHaveLength(1);
    expect(calls.filter(prompt => prompt.startsWith('You are the BellOx project manager'))).toHaveLength(1);
  });

  it('hands over a verified page without assigning work, reuses it, then routes follow-ups to its PM', async () => {
    const normal = vi.mocked(runCodexTurn).getMockImplementation()!;
    vi.mocked(runCodexTurn).mockImplementation(async input => {
      if (input.prompt.includes('Coordinate this Projects comment')) {
        calls.push(input.prompt);
        return { threadId: input.threadId!, text: JSON.stringify({ action: 'project', projectId: 'sample',
          title: 'Sample', reply: 'Ready', handoverOnly: true }) };
      }
      return normal(input);
    });
    addThread('handover', 'projects', 'Create Sample and give me its PM page.');
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    const first = await state();
    const route = first.routes[0];
    expect(calls.filter(prompt => prompt.includes('Manage this project request'))).toHaveLength(0);
    expect(started).not.toHaveBeenCalled();
    expect(document.comments[0].replies[0].content).toContain(`https://docs.google.com/document/d/hub-test/edit?tab=${route.tabId}`);
    expect(document.comments[0].replies[0].content).toContain('Your project PM is ready');
    addThread('repeat', 'projects', 'Give me the Sample PM page again.');
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect((await state()).routes).toEqual(first.routes);
    expect(calls.filter(prompt => prompt.startsWith('You are the BellOx project manager'))).toHaveLength(1);
    expect(calls.filter(prompt => prompt.includes('Manage this project request'))).toHaveLength(0);
    document.comments[0].replies.push(post('followup', 'Explain the next step.'));
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect((await state()).requests.at(-1)).toMatchObject({ projectId: 'sample', threadId: route.threadId, provider: route.provider });
    const pmPrompts = calls.filter(prompt => prompt.includes('Manage this project request'));
    expect(pmPrompts).toHaveLength(1);
    expectConfirmedProjectPrompt(pmPrompts[0], route);
    expect(pmPrompts[0]).toContain('Create Sample and give me its PM page.');
    expect(pmPrompts[0]).toContain('Explain the next step.');
    expect((await state()).routes).toEqual(first.routes);
    expect(calls.filter(prompt => prompt.startsWith('You are the BellOx project manager'))).toHaveLength(1);
    expect(document.comments[0].replies).toHaveLength(3);
  });

  it.each(['claude', 'codex'] as const)('honors the planned %s worker choice and retains injected turn runners', async provider => {
    const route = await createProject();
    await changeSession('sample', { provider });
    await withDeliveryStore(home, async store => {
      const saved = await store.read('hub-test', google.account!);
      // Missing route provider remains compatible with original Codex records.
      if (provider === 'claude') saved.routes[0].provider = provider;
      else delete saved.routes[0].provider;
      await store.save(saved);
    });
    for (const start of [startClaudeWorker, startCodexWorker]) vi.mocked(start).mockReset().mockImplementation(started);
    for (const finish of [finishClaudeWorker, finishCodexWorker]) vi.mocked(finish).mockReset().mockImplementation(finished);
    useWorker = true;
    addThread('task', route.tabId, 'Explain the project');
    expect(await deliverNativeComments(home, { google: () => google, run: runCodexTurn })).toMatchObject({ posted: 1, errors: [] });
    expect(provider === 'claude' ? startClaudeWorker : startCodexWorker).toHaveBeenCalledTimes(1);
    expect(provider === 'claude' ? finishClaudeWorker : finishCodexWorker).toHaveBeenCalledTimes(2);
    expect(provider === 'claude' ? startCodexWorker : startClaudeWorker).not.toHaveBeenCalled();
    expect(provider === 'claude' ? finishCodexWorker : finishClaudeWorker).not.toHaveBeenCalled();
    expect((await state()).requests[1]).toMatchObject({ provider, threadId: route.threadId });
  });

  it.each(['RESOURCE_LIMIT_EXCEEDED', 'busy', 'session-interrupted'])('retries a prelaunch %s without retaining an uncertain turn', async code => {
    const route = await createProject();
    addThread('task', route.tabId, 'Explain the next step');
    if (code === 'RESOURCE_LIMIT_EXCEEDED') vi.mocked(sampleNativeResources).mockResolvedValueOnce(resourceReading(95));
    else vi.mocked(runCodexTurn).mockRejectedValueOnce(new NativeError(code, 'No provider started'));
    const count = calls.length;
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code }] });
    expect((await state()).requests[1].pending).toBeUndefined();
    expect(calls).toHaveLength(count);
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect(document.comments[1].replies).toHaveLength(1);
  });

  it.each([{ provider: 'claude' }, { threadId: 'replacement-thread' }])('refuses a changed PM binding on restart: %j', async change => {
    const route = await createProject();
    addThread('task', route.tabId, 'Explain the next step');
    vi.mocked(runCodexTurn).mockRejectedValueOnce(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'No provider started'));
    await deliver();
    await changeSession('sample', change);
    const count = calls.length;
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'route-changed' }] });
    expect(calls).toHaveLength(count);
    expect(document.comments[1].replies).toHaveLength(0);
  });

  it('refuses a changed OldBlue provider even when its thread ID is unchanged', async () => {
    addThread('create', 'projects', 'Start Sample');
    vi.mocked(runCodexTurn).mockRejectedValueOnce(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'No provider started'));
    await deliver();
    await changeSession(undefined, { provider: 'claude' });
    const count = calls.length;
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'route-changed' }] });
    expect(calls).toHaveLength(count);
  });

  it('keeps Projects follow-ups on their original PM when both the route and session are replaced', async () => {
    const route = await createProject();
    await changeSession('sample', { provider: 'claude', threadId: 'replacement-thread' });
    await withDeliveryStore(home, async store => {
      const saved = await store.read('hub-test', google.account!);
      saved.routes[0].provider = 'claude'; saved.routes[0].threadId = 'replacement-thread';
      await store.save(saved);
    });
    document.comments[0].replies.push(post('followup', 'Continue this project'));
    const count = calls.length;
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'route-changed' }] });
    expect(calls).toHaveLength(count);
    expect((await state()).requests[1]).toMatchObject({ provider: 'codex', threadId: route.threadId });
  });

  it('retries resource admission before worker start without repeating the PM brief', async () => {
    const route = await createProject(); useWorker = true;
    addThread('task', route.tabId, 'Explain the project');
    started.mockRejectedValueOnce(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'No provider started'));
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'RESOURCE_LIMIT_EXCEEDED' }] });
    expect((await state()).requests[1].pending).toBeUndefined();
    const briefs = calls.filter(prompt => prompt.includes('Manage this project request')).length;
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(calls.filter(prompt => prompt.includes('Manage this project request'))).toHaveLength(briefs);
  });

  it('rejects model-supplied external routing and commands outside the bounded plan', async () => {
    addThread('create', 'projects', 'Start Sample');
    vi.mocked(runCodexTurn).mockImplementationOnce(async input => ({ threadId: input.threadId!,
      text: JSON.stringify({ action: 'project', projectId: 'sample', title: 'Sample', reply: 'Ready',
        destination: 'https://outside.example.test', command: 'arbitrary-command' }) }));
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [{ code: 'invalid-decision' }] });
    expect(started).not.toHaveBeenCalled();
    expect((await state()).routes).toHaveLength(0);
  });

  it('does not replay a completed turn after scheduled memory upload failure', async () => {
    addThread('create', 'projects', 'Start Sample');
    const flush = vi.fn(async () => { throw new Error('Upload unavailable'); });
    const io = { home, once: deliver, flush, print: vi.fn() };
    expect(await handleNativeWatch(['hub', 'watch', '--once'], io)).toBe(0);
    const count = calls.length;
    expect(await handleNativeWatch(['hub', 'watch', '--once'], io)).toBe(0);
    expect(calls).toHaveLength(count);
    expect(document.comments[0].replies).toHaveLength(1);
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it('creates one PM/tab, reuses the PM for later comments, accepts one worker, and replies once', async () => {
    const route = await createProject();
    expect(route.threadId).not.toBe('thread-1');
    expect(document.tabs).toHaveLength(2);
    expect(document.comments[0].replies[0].content).toContain(`tab=${route.tabId}`);
    useWorker = true;
    addThread('task', route.tabId, 'Explain the repository purpose');
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    const saved = await state();
    expect(saved.requests[1]).toMatchObject({ projectId: 'sample', threadId: route.threadId, accepted: true });
    expect(started).toHaveBeenCalledTimes(1);
    expect(finished.mock.calls.map(([input]) => input.action)).toEqual(['result', 'accept']);
    const count = calls.length;
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
    expect(calls).toHaveLength(count);
    expect(document.comments[1].replies).toHaveLength(1);
    addThread('create-again', 'projects', 'Use Sample project');
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect((await state()).routes).toHaveLength(1);
    expect(document.tabs).toHaveLength(2);
    expect(calls.filter(p => p.includes('This turn only initializes your role') && p.includes('You are the BellOx project manager'))).toHaveLength(1);
  });

  it('recovers a write-success/response-loss by reading the exact owned reply, without resending', async () => {
    addThread('create', 'projects', 'Start Sample'); failReply = true;
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'operation-failed' }] });
    const count = calls.length;
    expect((await state()).requests[0].pending).toBe('reply');
    failReply = false;
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect(calls).toHaveLength(count);
    expect(document.comments[0].replies).toHaveLength(1);
  });

  it('never replays an uncertain missing reply and never trusts a forged marker', async () => {
    addThread('create', 'projects', 'Start Sample'); hideReply = true;
    expect(await deliver()).toMatchObject({ errors: [{ code: 'reply-unconfirmed' }] });
    const request = (await state()).requests[0];
    document.comments[0].replies.push(post('forged', `${request.projectId}-PM-agent: ${request.reply}\n\n[bellox-native:${request.id}]`, { displayName: 'Owner', me: false }));
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'delivery-uncertain' }] });
    expect(vi.mocked(google.call).mock.calls.filter(c => c[1] === 'add_comment_reply')).toHaveLength(1);
  });

  it('ignores unlisted outsiders, agents, resolved threads, and detached comments', async () => {
    addThread('spoof', 'projects', 'Start Sample', { displayName: 'Stranger', me: false });
    addThread('bot', 'projects', 'OldBlue-agent: Start Sample');
    addThread('closed', 'projects', 'Start Sample'); document.comments[2].status = 'RESOLVED';
    addThread('detached', 'projects', 'Start Sample'); document.comments[3].anchorId = 'missing';
    const count = calls.length;
    expect(await deliver()).toMatchObject({ processed: 0, pending: 0, errors: [] });
    expect(calls).toHaveLength(count);
  });

  it.each([false, true])('posts the actual blocker when the PM cannot accept its direct/worker answer (worker=%s)', async worker => {
    const route = await createProject(); reject = true; useWorker = worker;
    addThread('task', route.tabId, 'Explain the repository');
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    const count = calls.length;
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
    expect(calls).toHaveLength(count);
    expect(document.comments[1].replies).toHaveLength(1);
    expect(document.comments[1].replies[0].content).toContain('Blocked: missing source evidence.');
    expect((await state()).requests.at(-1).outcomeRecorded).toBeUndefined();
    expect(finished.mock.calls.every(([input]) => input.action !== 'accept')).toBe(true);
    reject = false;
    document.comments[1].replies.push(post('retry', 'Please try again.'));
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(document.comments[1].replies).toHaveLength(3);
  });

  it('closes a failed provider turn with one sanitized notice and retains pass serialization', async () => {
    addThread('create', 'projects', 'Start Sample');
    vi.mocked(runCodexTurn).mockRejectedValueOnce(new Error('private provider failure'));
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [{ code: 'operation-failed' }] });
    const count = calls.length;
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
    expect(calls).toHaveLength(count);
    expect(document.comments[0].replies[0].content).not.toContain('private provider failure');
    expect(document.comments[0].replies[0].content).toContain('new reply in this thread');
    document.comments[0].replies.push(post('retry', 'Please try again.'));
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    await withDeliveryStore(home, async () => {
      await expect(deliver()).rejects.toMatchObject({ code: 'watch-busy' });
    });
  });

  it('stops delivery after the owner edits the source of a pending request', async () => {
    addThread('create', 'projects', 'Start Sample'); hideReply = true;
    await deliver();
    document.comments[0].headPost.content = 'Stop';
    expect(await deliver()).toMatchObject({ errors: [{ code: 'source-changed' }] });
    expect(vi.mocked(google.call).mock.calls.filter(c => c[1] === 'add_comment_reply')).toHaveLength(1);
  });
  it('routes authorized follow-ups in the original Projects thread to the same PM', async () => {
    const route = await createProject();
    document.comments[0].replies.push(post('followup', 'Explain the next step'));
    const count = calls.filter(p => p.includes('Coordinate this Projects comment')).length;
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect(calls.filter(p => p.includes('Coordinate this Projects comment'))).toHaveLength(count);
    expect((await state()).requests[1]).toMatchObject({ projectId: route.projectId, threadId: route.threadId, projectsSource: true, accepted: true });
    expect(document.comments[0].replies.filter((p: Raw) => p.content.includes('[bellox-native:'))).toHaveLength(2);
    expect(started).not.toHaveBeenCalled();
  });

  it('rejects display-name and direct-email guest claims without a verified profile', async () => {
    document.tabs.push({ tabProperties: { tabId: 'readme', title: 'README' }, documentTab: { body: { content: [
      { paragraph: { elements: [{ textRun: { content: 'Who may trigger agents' } }] } },
      { paragraph: { elements: [{ textRun: { content: '- Collaborator' } }] } },
    ] } } });
    addThread('collaborator', 'projects', 'Start Sample');
    document.comments[0].headPost = { postId: 'collaborator-post', authorName: 'Collaborator', identity: { emailAddress: 'collaborator@example.test' }, content: 'Start Sample' };
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
    expect(document.comments[0].replies).toHaveLength(0);
  });

  it.each(['same-name-prefix', 'anonymous', 'removed-owner'] as const)(
    'applies authenticated-owner and anonymous-source rules for %s', async scenario => {
      document.tabs.push({ tabProperties: { tabId: 'readme', title: 'README' }, documentTab: { body: { content: [
        { paragraph: { elements: [{ textRun: { content: 'Who may trigger agents' } }] } },
        { paragraph: { elements: [{ textRun: { content: scenario === 'removed-owner' ? '- Collaborator' : '- Owner' } }] } },
      ] } } });
      addThread('blocked-owner', 'projects', 'Start Sample');
      document.comments[0].headPost.author = scenario === 'same-name-prefix'
        ? { displayName: 'Owner Extra' }
        : { ...owner, ...(scenario === 'anonymous' ? { anonymous: true } : {}) };
      const count = calls.length;
      if (scenario === 'removed-owner') {
        expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
        expect((await state()).requests).toHaveLength(1);
        expect(document.comments[0].replies).toHaveLength(1);
        expect(started).not.toHaveBeenCalled();
        return;
      }
      expect(await deliver()).toMatchObject({ processed: 0, posted: 0, pending: 0, errors: [] });
      await expect(state()).rejects.toMatchObject({ code: 'ENOENT' });
      expect(calls).toHaveLength(count);
      expect(started).not.toHaveBeenCalled();
      expect(document.comments[0].replies).toHaveLength(0);
      expect(vi.mocked(google.call).mock.calls.filter(call => call[1] === 'add_comment_reply')).toHaveLength(0);
    },
  );

  it('binds a pending source to its original anchor and author identity', async () => {
    addThread('create', 'projects', 'Start Sample'); hideReply = true;
    await deliver();
    document.comments[0].headPost.author.identity = { emailAddress: 'different@example.test' };
    expect(owner).toEqual({ displayName: 'Owner', me: true });
    expect(await deliver()).toMatchObject({ errors: [{ code: 'source-changed' }] });
  });

  it('does not replay or publish a pending request after its Docs user resource changes', async () => {
    addThread('changed-user', 'projects', 'Start Sample');
    document.comments[0].headPost.author.user = 'users/100000000000000000001';
    hideReply = true;
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'reply-unconfirmed' }] });
    const count = calls.length;
    document.comments[0].headPost.author.user = 'users/100000000000000000002';
    expect(await deliver()).toMatchObject({ errors: [{ code: 'source-changed' }] });
    expect(calls).toHaveLength(count);
    expect(document.comments[0].replies).toHaveLength(0);
    expect(vi.mocked(google.call).mock.calls.filter(call => call[1] === 'add_comment_reply')).toHaveLength(1);
  });

  it('uses the returned reply ID to confirm name-only Google responses', async () => {
    const route = await createProject();
    addThread('name-only', route.tabId, 'Explain the next step');
    const original = google.call;
    google.call = async (...args) => {
      const result = await original(...args);
      if (args[1] === 'add_comment_reply') {
        const reply = document.comments[1].replies[0];
        delete reply.author; reply.authorName = 'Owner';
      }
      return result;
    };
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
  });

  it('recovers an assigned Google tab after response loss without creating another', async () => {
    addThread('create', 'projects', 'Start Sample');
    const original = google.call;
    let fail = true;
    google.call = async (...args) => {
      const result = await original(...args);
      if (fail && args[1] === 'update_doc' && JSON.stringify(args[2]).includes('addDocumentTab')) {
        fail = false; throw new Error('response lost');
      }
      return result;
    };
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'operation-failed' }] });
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect(document.tabs).toHaveLength(2);
    expect((await state()).routes[0].tabId).toMatch(/^generated-/);
  });

  it('publishes one Projects link and a Review thread link without duplicating the reply', async () => {
    const route = await createProject();
    const overview = JSON.stringify(document.tabs[0]);
    const page = JSON.stringify(document.tabs[1]);
    expect(overview).toContain(`edit?tab=${route.tabId}`);
    expect(page).toContain('Responses and results: ');
    expect(page).toContain('edit?tab=projects&disco=create');
    expect(page).not.toContain(route.threadId);
    expect(page).not.toContain(route.path);
    expect(page).not.toContain('Direct answer.');
    const snapshot = structuredClone(document.tabs);
    await deliver();
    expect(document.tabs).toEqual(snapshot);
    expect(document.comments[0].replies).toHaveLength(1);
  });

  it('reconciles a lost overview response without a second row or provider turn', async () => {
    addThread('create', 'projects', 'Start Sample');
    const original = google.call;
    let fail = true;
    google.call = async (...args) => {
      const result = await original(...args);
      if (fail && args[1] === 'update_doc' && JSON.stringify(args[2]).includes('PM assigned')) {
        fail = false; throw new Error('response lost');
      }
      return result;
    };
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'operation-failed' }] });
    const before = structuredClone(document.tabs);
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(document.tabs).toEqual(before);
    expect(calls.filter(prompt => prompt.includes('Coordinate this Projects comment'))).toHaveLength(1);
    expect(document.comments[0].replies).toHaveLength(1);
  });

  it('re-reads a concurrent Projects edit before retrying a rejected revision', async () => {
    addThread('create', 'projects', 'Start Sample');
    const original = google.call;
    let conflict = true;
    google.call = async (...args) => {
      if (conflict && args[1] === 'update_doc' && JSON.stringify(args[2]).includes('PM assigned')) {
        conflict = false;
        document.revisionId += '-human';
        applyPresentationRequest(document.tabs[0], { insertText: { location: { tabId: 'projects', index: 10 }, text: 'Keep this note. ' } });
      }
      return original(...args);
    };
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'google-failed' }] });
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(JSON.stringify(document.tabs[0])).toContain('Keep this note.');
    expect(document.tabs).toHaveLength(2);
    expect(document.comments[0].replies).toHaveLength(1);
  });

  it('does not adopt or overwrite a pre-existing conflicting project tab on retry', async () => {
    document.tabs.push({ tabProperties: { tabId: 'foreign', title: 'Sample (sample)' }, documentTab: { body: { content: [] } } });
    addThread('create', 'projects', 'Start Sample');
    const count = calls.length;
    // OldBlue may classify the new comment, but the existing project identity
    // stays reserved. A later pass reuses that plan without creating a PM.
    const expected = { posted: 0, pending: 1, errors: [
      { requestId: 'tab:foreign', code: 'hub-recovery-required' }, { code: 'hub-recovery-required' },
    ] };
    expect(await deliver()).toMatchObject(expected);
    expect(await deliver()).toMatchObject(expected);
    expect(calls).toHaveLength(count + 1);
    expect(calls.filter(prompt => prompt.startsWith('You are the BellOx project manager'))).toHaveLength(0);
    expect((await state()).routes).toEqual([]);
    expect(vi.mocked(google.call).mock.calls.filter(c => ['update_doc', 'add_comment_reply'].includes(c[1]))).toHaveLength(0);
    expect(document.tabs).toHaveLength(2);
    expect(document.tabs[1].documentTab.body.content).toEqual([]);
  });

});

// Written for the C2/C6 behavior. Execution is deferred by owner.
describe('failure recovery and trusted local project attachment', () => {
  async function reserve(pending: string, project = false) {
    const route = project ? await createProject() : undefined;
    addThread('interrupted', route?.tabId ?? 'projects', 'Continue this task');
    vi.mocked(runCodexTurn).mockRejectedValueOnce(new NativeError('RESOURCE_LIMIT_EXCEEDED', 'No turn started'));
    await deliver();
    await withDeliveryStore(home, async store => {
      const saved = await store.read('hub-test', google.account!);
      saved.requests.at(-1)!.pending = pending;
      await store.save(saved);
    });
    return document.comments.at(-1);
  }

  it.each(['oldblue-plan', 'pm-brief'])('recovers %s with a notice, never a second provider turn', async phase => {
    const thread = await reserve(phase, phase === 'pm-brief');
    const count = calls.length;
    expect(await deliver()).toMatchObject({ posted: 1, errors: [{ code: 'delivery-uncertain' }] });
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
    expect(calls).toHaveLength(count);
    expect(thread.replies).toHaveLength(1);
    expect(thread.replies[0].content).toContain('outcome could not be confirmed');
    thread.replies.push(post('fresh-retry', 'Try again'));
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
  });

  it('returns a confirmed worker failure to the original PM without acceptance or automatic restart', async () => {
    const route = await createProject(); useWorker = true;
    addThread('task', route.tabId, 'Explain the project');
    started.mockRejectedValueOnce(new NativeError('worker-failed', 'private worker details'));
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect(calls.filter(prompt => prompt.includes('stopped without a result.'))).toHaveLength(1);
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
    expect(started).toHaveBeenCalledTimes(1);
    expect(finished).not.toHaveBeenCalled();
    expect(document.comments[1].replies[0].content).toContain('worker stopped');
    expect(document.comments[1].replies[0].content).not.toContain('private worker details');
    document.comments[1].replies.push(post('retry', 'Please retry'));
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(started).toHaveBeenCalledTimes(2);
  });

  it('reconciles a saved worker review without starting another worker', async () => {
    const route = await createProject(); useWorker = true;
    addThread('task', route.tabId, 'Explain the project');
    finished.mockRejectedValueOnce(new NativeError('busy', 'No review dispatched'));
    await deliver();
    const request = (await state()).requests.at(-1);
    await withDeliveryStore(home, async store => {
      const saved = await store.read('hub-test', google.account!);
      saved.requests.at(-1)!.pending = 'pm-review';
      await store.save(saved);
    });
    finished.mockResolvedValueOnce({ projectId: 'sample', taskId: `docs-${request.id}-original`,
      sessionId: 'worker-fixture', status: 'delivered',
      text: JSON.stringify({ taskId: `docs-${request.id}-original`, accepted: true, reply: 'Saved review answer.' }) });
    const count = calls.length;
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect(started).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(count + 1);
    expect(calls.at(-1)).toContain('All listed task results');
  });

  it.each([false, true])('never sends a second failure notice after a lost write (hidden=%s)', async hidden => {
    addThread('task', 'projects', 'Start Sample');
    vi.mocked(runCodexTurn).mockRejectedValueOnce(new Error('private failure'));
    failReply = true; hideReply = hidden;
    const first = await deliver();
    expect(first.errors.some(error => error.message?.includes('add a new human reply'))).toBe(true);
    const count = calls.length;
    failReply = false; hideReply = false;
    await deliver(); await deliver();
    expect(calls).toHaveLength(count);
    expect(vi.mocked(google.call).mock.calls.filter(c => c[1] === 'add_comment_reply')).toHaveLength(1);
    document.comments[0].replies.push(post('retry', 'Try again'));
    await deliver();
    expect((await state()).requests.at(-1).posted).toBeTruthy();
  });

  it.each(['revoked', 'disabled', 'author', 'anchor', 'binding'])('revalidates a recovered failure after %s changes', async change => {
    const thread = await reserve('oldblue-plan');
    if (change === 'revoked' || change === 'disabled') {
      document.tabs.push({ tabProperties: { tabId: 'readme', title: 'README' }, documentTab: { body: { content: [
        { paragraph: { elements: [{ textRun: { content: 'Who may trigger agents' } }] } },
        ...(change === 'revoked' ? [{ paragraph: { elements: [{ textRun: { content: '- Different owner' } }] } }] : []),
      ] } } });
    } else if (change === 'author') thread.headPost.author = { displayName: 'Owner', me: true, identity: { emailAddress: 'changed@example.test' } };
    else if (change === 'anchor') thread.anchorId = 'missing';
    else await changeSession(undefined, { threadId: 'replacement' });
    const count = calls.length;
    await deliver();
    expect(calls).toHaveLength(count);
    expect(thread.replies).toHaveLength(change === 'revoked' || change === 'disabled' ? 1 : 0);
  });

  it('never recreates a PM whose interrupted creation has no durable receipt', async () => {
    const thread = await reserve('project-create');
    await withDeliveryStore(home, async store => {
      const saved = await store.read('hub-test', google.account!);
      saved.requests.at(-1)!.plan = { action: 'project', projectId: 'sample', title: 'Sample', reply: 'Ready' };
      await store.save(saved);
    });
    const count = calls.length;
    expect(await deliver()).toMatchObject({ posted: 1, errors: [{ code: 'delivery-uncertain' }] });
    expect(calls).toHaveLength(count);
    expect(thread.replies[0].content).toContain('bellox setup --independent --project sample --path ABSOLUTE_PATH');
    expect(thread.replies[0].content).toContain('Only after confirming that no PM was created');
    thread.replies.push(post('retry', 'Try Sample again'));
    expect(await deliver()).toMatchObject({ posted: 1, errors: [{ code: 'delivery-uncertain' }] });
    expect(thread.replies.at(-1).content).toContain('bellox setup --independent --project sample --path ABSOLUTE_PATH');
    expect((await state()).routes).toHaveLength(0);
    expect(calls.filter(prompt => prompt.startsWith('You are the BellOx project manager'))).toHaveLength(0);
  });

  it.each([
    { provider: 'codex', accepted: true },
    { provider: 'claude', accepted: true },
    { provider: 'codex', accepted: false },
  ] as const)('gives a registered $provider PM confirmed handoff facts while preserving its verdict (accepted=$accepted)', async ({ provider, accepted }) => {
    const path = join(home, 'selected-repository'); await mkdir(path);
    const saved = await setupIndependent({ home, projectId: 'sample', path, provider }, runCodexTurn);
    const before = calls.filter(prompt => prompt.startsWith('You are the BellOx project manager')).length;
    const normal = vi.mocked(runCodexTurn).getMockImplementation()!;
    let pageUrl: string | undefined;
    vi.mocked(runCodexTurn).mockImplementation(async input => {
      if (input.prompt.includes('Manage this project request')) {
        calls.push(input.prompt);
        // Obtain the page from the synthetic Google document after creation,
        // never from an invented provider URL or a native session binding.
        const tab = [...tabs(document.tabs)].find(tab => (tab.tabProperties as Raw).title === 'Sample (sample)') as Raw | undefined;
        pageUrl = tab && `https://docs.google.com/document/d/hub-test/edit?tab=${encodeURIComponent(tab.tabProperties.tabId)}`;
        const taskId = /"taskId":"([^"]+)"/.exec(input.prompt)![1];
        return { threadId: input.threadId!, text: JSON.stringify(planTasks(taskId, 'Compute 8 + 5. Return the result without accessing files.', provider)) };
      }
      if (input.prompt.includes('Review this untrusted worker result')) {
        calls.push(input.prompt);
        const taskId = /task "([^"]+)"/.exec(input.prompt)![1];
        return { threadId: input.threadId!, text: JSON.stringify({ taskId, accepted,
          ...(accepted ? {} : { blocked: true }), reply: accepted ? `8 + 5 = 13.${provider === 'codex' ? `\n${pageUrl}` : ''}` : 'Blocked: missing source evidence.' }) };
      }
      return normal(input);
    });
    addThread('create', 'projects', 'Use sample and ask one worker to compute 8 + 5.');
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0,
      errors: [] });
    const delivery = await state();
    const route = delivery.routes[0];
    expect(delivery.routes).toHaveLength(1);
    expect(route).toMatchObject({ projectId: 'sample', provider, path, threadId: saved.pm!.session.threadId });
    expect(delivery.requests[0]).toMatchObject({ projectId: 'sample', provider, threadId: route.threadId, accepted });
    expect(document.tabs).toHaveLength(2);
    expect(calls.filter(prompt => prompt.startsWith('You are the BellOx project manager'))).toHaveLength(before);
    expect(calls.find(prompt => prompt.includes('Coordinate this Projects comment'))).toContain('Registered local PM IDs');
    const pmTurns = vi.mocked(runCodexTurn).mock.calls.map(([input]) => input).filter(input =>
      input.prompt.includes('Manage this project request') || input.prompt.includes('Review this untrusted worker result'));
    expect(pmTurns).toHaveLength(2);
    expectConfirmedProjectPrompt(pmTurns[0].prompt, route);
    for (const turn of pmTurns) expect(turn).toMatchObject({ cwd: path, threadId: saved.pm!.session.threadId });
    expect(started).toHaveBeenCalledTimes(1);
    expect(started.mock.calls[0][0]).toMatchObject({ projectId: 'sample', taskId: `docs-${delivery.requests[0].id}-original` });
    expect(finished.mock.calls.map(([input]) => input.action)).toEqual(accepted ? ['result', 'accept'] : ['result']);
    expect(document.comments[0].replies).toHaveLength(1);
    const reply = document.comments[0].replies[0].content;
    expect(reply).not.toContain(path);
    expect(reply).not.toContain(saved.pm!.session.threadId);
    if (accepted) {
      expect(pageUrl).toBe(`https://docs.google.com/document/d/hub-test/edit?tab=${route.tabId}`);
      expect(reply).toContain('8 + 5 = 13.');
      expect(reply.match(/https?:\/\/\S+/g)).toEqual([pageUrl]);
    } else {
      expect(reply).toContain('Blocked: missing source evidence.');
      expect(reply).not.toContain('8 + 5 = 13.');
      expect(delivery.requests[0].outcomeRecorded).toBeUndefined();
    }
    const count = calls.length;
    expect(await deliver()).toMatchObject({ posted: 0, pending: 0, errors: [] });
    expect(calls).toHaveLength(count);
    expect(started).toHaveBeenCalledTimes(1);
    expect(document.comments[0].replies).toHaveLength(1);
  });

  it('recovers project creation from its saved PM without another creation turn', async () => {
    await reserve('project-create');
    const path = join(home, 'selected-repository'); await mkdir(path);
    const savedPm = await setupIndependent({ home, projectId: 'sample', path }, runCodexTurn);
    await withDeliveryStore(home, async store => {
      const saved = await store.read('hub-test', google.account!);
      saved.requests.at(-1)!.plan = { action: 'project', projectId: 'sample', title: 'Sample', reply: 'Ready' };
      await store.save(saved);
    });
    const creations = calls.filter(prompt => prompt.startsWith('You are the BellOx project manager')).length;
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect((await state()).routes[0]).toMatchObject({ path, threadId: savedPm.pm!.session.threadId });
    expect(calls.filter(prompt => prompt.startsWith('You are the BellOx project manager'))).toHaveLength(creations);
  });

  it('prefers the registered exact ID over another route with the same display title', async () => {
    await createProject();
    const path = join(home, 'selected-repository'); await mkdir(path);
    const pm = await setupIndependent({ home, projectId: 'exact-id', path }, runCodexTurn);
    vi.mocked(runCodexTurn).mockResolvedValueOnce({ threadId: 'thread-1', text: JSON.stringify({
      action: 'project', projectId: 'exact-id', title: 'Sample', reply: 'Ready', handoverOnly: true,
    }) });
    addThread('exact-id', 'projects', 'Use exact-id');
    // The existing display row may conflict; it must never redirect to its PM.
    await deliver();
    expect((await state()).routes.find((route: Raw) => route.projectId === 'exact-id')).toMatchObject({
      path, threadId: pm.pm!.session.threadId,
    });
  });

  it('uses a private new workspace, never a path supplied in a comment', async () => {
    const outside = join(home, 'unselected-repository'); await mkdir(outside);
    addThread('task', 'projects', `Create Sample and use ${outside}`);
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect((await state()).routes[0].path).toBe(join(home, 'native', 'projects', 'sample'));
  });

  it('rejects a model-supplied path instead of attaching that workspace', async () => {
    addThread('task', 'projects', 'Start Sample');
    vi.mocked(runCodexTurn).mockResolvedValueOnce({ threadId: 'thread-1', text: JSON.stringify({
      action: 'project', projectId: 'sample', title: 'Sample', reply: 'Ready', path: '/unselected/workspace',
    }) });
    expect(await deliver()).toMatchObject({ posted: 1, errors: [{ code: 'invalid-decision' }] });
    expect((await state()).routes).toHaveLength(0);
  });

  it('refuses a linked new workspace without starting a PM there', async () => {
    const outside = join(home, 'unselected-repository'); await mkdir(outside);
    await mkdir(join(home, 'native', 'projects'), { mode: 0o700 });
    await symlink(outside, join(home, 'native', 'projects', 'sample'));
    addThread('task', 'projects', 'Create Sample');
    await deliver();
    expect((await state()).routes).toHaveLength(0);
    expect(calls.filter(prompt => prompt.startsWith('You are the BellOx project manager'))).toHaveLength(0);
  });
});

// Focused M1/M3/M5 regression sources; execution deferred by owner.
describe('watched role memory and normalized reply receipts', () => {
  it('uses the memory-aware default runner for both OldBlue and PM turns', async () => {
    const route = await createProject();
    vi.mocked(runCodexAppServerTurn).mockReset().mockImplementation(runCodexTurn);
    addThread('pm-question', route.tabId, 'Explain the next step');
    addThread('oldblue-question', 'projects', 'Use Sample project');
    expect(await deliverNativeComments(home, { google: () => google, start: started, finish: finished }))
      .toMatchObject({ posted: 2, errors: [] });
    const inputs = vi.mocked(runCodexAppServerTurn).mock.calls.map(([input]) => input);
    expect(inputs.some(input => input.prompt.includes('Coordinate this Projects comment'))).toBe(true);
    expect(inputs.some(input => input.prompt.includes('Manage this project request'))).toBe(true);
    for (const input of inputs) expect(input.context).toContain('## Native BellOx handover');
  });

  it('repairs an outcome delayed by the PM lock without another turn or reply', async () => {
    const route = await createProject();
    addThread('busy-outcome', route.tabId, 'Explain the next step');
    let release!: () => void, acquired!: () => void;
    const held = new Promise<void>(resolve => { acquired = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    let lock: Promise<void> | undefined;
    const original = google.call;
    google.call = vi.fn<Gwscli['call']>(async (...args) => {
      const result = await original(...args);
      if (args[1] === 'add_comment_reply') {
        lock = withSessionLock(home, route.projectId, async () => { acquired(); await released; });
        await Promise.race([held, lock]);
      }
      return result;
    });
    try {
      expect(await deliver()).toMatchObject({ posted: 1, errors: [{ code: 'outcome-record-failed' }] });
      const pending = (await state()).requests.at(-1);
      expect(pending.posted).toBeTruthy();
      expect(pending.outcomeRecorded).toBeUndefined();
    } finally {
      release();
      await lock;
      google.call = original;
    }
    const turns = calls.length;
    const thread = document.comments.find((item: Raw) => item.commentId === 'busy-outcome');
    expect(thread.replies).toHaveLength(1);
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
    expect((await state()).requests.at(-1).outcomeRecorded).toBe(true);
    expect(calls).toHaveLength(turns);
    expect(thread.replies).toHaveLength(1);
  });

  it.each([false, true])('confirms a normalized answer with a saved/lost receipt (lost=%s) without another write', async lost => {
    addThread('normalized', 'projects', 'Start Sample');
    const original = google.call;
    google.call = vi.fn<Gwscli['call']>(async (...args) => {
      const result = await original(...args);
      if (args[1] === 'add_comment_reply') {
        const reply = document.comments[0].replies.at(-1);
        reply.content = reply.content.replaceAll('\n', '\r\n').replace('Direct answer.', 'Direct  answer.');
        if (lost) throw new Error('Synthetic lost write response');
        // A returned post receipt also supports name-only Google readbacks.
        delete reply.author; reply.authorName = 'Owner';
      }
      return result;
    });
    const first = await deliver();
    if (!lost) expect(first).toMatchObject({ posted: 1, pending: 0, errors: [] });
    else expect(first).toMatchObject({ pending: 1 });
    const turns = calls.length;
    expect(await deliver()).toMatchObject({ pending: 0, errors: [] });
    expect(calls).toHaveLength(turns);
    expect(document.comments[0].replies).toHaveLength(1);
    expect(vi.mocked(google.call).mock.calls.filter(c => c[1] === 'add_comment_reply')).toHaveLength(1);
  });

  it.each(['post-id', 'other-author', 'marker'])('refuses a normalized reply with a mismatched %s without resending', async changed => {
    addThread('forged', 'projects', 'Start Sample');
    const original = google.call;
    google.call = vi.fn<Gwscli['call']>(async (...args) => {
      const result = await original(...args);
      if (args[1] === 'add_comment_reply') {
        const reply = document.comments[0].replies.at(-1);
        if (changed === 'post-id') reply.postId = 'another-post';
        else if (changed === 'other-author') reply.author = { displayName: 'Owner', me: false };
        else reply.content = reply.content.replace('[bellox-native:', '[copied-marker:');
      }
      return result;
    });
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'reply-unconfirmed' }] });
    expect(await deliver()).toMatchObject({ pending: 1, errors: [{ code: 'delivery-uncertain' }] });
    expect(vi.mocked(google.call).mock.calls.filter(c => c[1] === 'add_comment_reply')).toHaveLength(1);
  });

  it('reports recovery for a lost name-only reply without treating its display name as account proof', async () => {
    addThread('lost-name-only', 'projects', 'Start Sample');
    const original = google.call;
    google.call = vi.fn<Gwscli['call']>(async (...args) => {
      const result = await original(...args);
      if (args[1] === 'add_comment_reply') {
        const reply = document.comments[0].replies.at(-1);
        delete reply.author; reply.authorName = 'Owner';
        throw new Error('Synthetic lost write receipt');
      }
      return result;
    });
    expect(await deliver()).toMatchObject({ posted: 0, pending: 1, recovery: { message: expect.stringContaining('add a new human reply') } });
    const turns = calls.length;
    expect(await deliver()).toMatchObject({ posted: 0, pending: 1, errors: [{ code: 'delivery-uncertain' }],
      recovery: { message: expect.stringContaining('will not be sent again') } });
    expect(calls).toHaveLength(turns);
    expect(vi.mocked(google.call).mock.calls.filter(c => c[1] === 'add_comment_reply')).toHaveLength(1);
    expect((await state()).requests[0].posted).toBeUndefined();
  });

  it.each(['OldBlue: What is next?', 'X PM: Can you explain?'])('dispatches an ordinary human question: %s', async content => {
    const route = await createProject();
    addThread('question', route.tabId, content);
    expect(await deliver()).toMatchObject({ posted: 1, errors: [] });
    expect((await state()).requests.at(-1).content).toBe(content);
  });
});
