import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hubStore } from '../google/hub.js';
import type { Gwscli } from '../google/gwscli.js';
import { deliverNativeComments } from './delivery.js';
import { withDeliveryStore } from './deliveryStore.js';
import { projectsTab, textTab } from './deliveryPage.testSupport.js';
import { projectPage } from './deliveryTemplate.js';
import { projectThreadLink } from './deliveryPage.js';
import type { NativeSession } from './store.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = Record<string, any>;
let home: string, doc: Raw, google: Gwscli;
const owner = { displayName: 'Owner', me: true };
const post = (postId: string, content: string, createdTime?: string) => ({ postId, content, author: owner, createdTime });
const run = vi.fn(async (input: { cwd: string; prompt: string; threadId?: string }) => ({ threadId: input.threadId!, text:
  input.prompt.includes('Coordinate this Projects comment') ? JSON.stringify({ action: 'reply', reply: 'Welcome.' })
    : JSON.stringify({ action: 'reply', taskId: /"taskId":"([^"]+)"/.exec(input.prompt)![1], accepted: true, reply: 'PM answer.' }),
}));
const start = vi.fn(), finish = vi.fn();
const deliver = () => deliverNativeComments(home, { google: () => google, run, start, finish });
const saved = async () => JSON.parse(await readFile(join(home, 'native', 'docs-watch.json'), 'utf8'));
function addThread(id: string, tabId = 'projects') {
  doc.tabs.find((tab: Raw) => tab.tabProperties.tabId === tabId).documentTab.commentAnchors[id] = {};
  const thread = { commentId: id, anchorId: id, status: 'OPEN', headPost: post(`head-${id}`, 'Please help.'), replies: [] as Raw[] };
  doc.comments.push(thread);
  return thread;
}
async function session(projectId?: string): Promise<NativeSession> {
  const value: NativeSession = { schemaVersion: 1, role: projectId ? 'pm' : 'oldblue', projectId: projectId ?? null,
    provider: 'codex', threadId: projectId ? 'saved-pm' : 'saved-oldblue', path: home,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
  await writeFile(join(home, 'native', projectId ? `pm-${projectId}.json` : 'oldblue.json'), JSON.stringify(value), { mode: 0o600 });
  return value;
}
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bellox-intake-'));
  await mkdir(join(home, 'native'), { mode: 0o700 });
  await session();
  await hubStore(home).write({ account: 'owner@example.test', id: 'hub', filled: true });
  doc = { tabs: [projectsTab()], comments: [] };
  run.mockClear(); start.mockClear(); finish.mockClear();
  google = { account: 'owner@example.test', call: vi.fn(async (service: string, operation: string, args: Raw = {}) => {
    if (service === 'people') return { ok: true, value: { name: 'Owner' } };
    if (operation === 'read_doc') return { ok: true, value: { content: structuredClone(doc) } };
    if (operation === 'add_comment_reply') {
      const reply = post(`reply-${doc.comments.length}`, args.replyContent);
      doc.comments.find((thread: Raw) => thread.commentId === args.commentId).replies.push(reply);
      return { ok: true, value: { postId: reply.postId, authorName: 'Owner', content: reply.content } };
    }
    throw new Error(`Unexpected Google operation: ${operation}`);
  }) } as Gwscli;
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe('default CLI delivery intake recovery', () => {
  it('still answers the first comment on a fresh Hub', async () => {
    addThread('first');
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('persists old reply receipts without any provider turn or reply replay', async () => {
    const thread = addThread('old');
    thread.replies.push(post('old-reply', 'OldBlue-agent: Answer.\n[bellox-native:11111111-1111-4111-8111-111111111111]'));
    expect(await deliver()).toMatchObject({ processed: 0, posted: 0, pending: 0, errors: [] });
    expect((await saved()).requests[0]).toMatchObject({ posted: 'old-reply', outcomeRecorded: true });
    thread.replies = [];
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
    expect(run).not.toHaveBeenCalled();
    expect(google.call).not.toHaveBeenCalledWith('docs', 'add_comment_reply', expect.anything());
  });
  it('holds a historical Projects follow-up whose original destination was lost', async () => {
    const thread = addThread('old');
    thread.replies.push(post('old-reply', 'OldBlue-agent: Done.\n[bellox-native:11111111-1111-4111-8111-111111111111]', '2026-01-01T00:01:00Z'),
      post('followup', 'Continue.', '2026-01-01T00:02:00Z'));
    expect(await deliver()).toMatchObject({ errors: [{ code: 'hub-recovery-required' }], recovery: { message: expect.stringContaining('Restore') } });
    expect(run).not.toHaveBeenCalled();
  });
  it('keeps held requests unchanged and creates no duplicate PM for an unbound existing project', async () => {
    doc.tabs.push(textTab('sample-tab', 'Sample (sample)', projectPage('sample', 'Sample')));
    const thread = addThread('held');
    await withDeliveryStore(home, async store => {
      const state = await store.read('hub', 'owner@example.test');
      state.requests.push({ id: '22222222-2222-4222-8222-222222222222', commentId: 'held', postId: thread.headPost.postId,
        tabId: 'projects', content: thread.headPost.content, threadId: 'saved-oldblue', path: home, pending: 'oldblue-plan' });
      await store.save(state);
    });
    const before = await saved();
    expect(await deliver()).toMatchObject({ posted: 0, pending: 1, errors: [{ code: 'hub-recovery-required' }] });
    expect(await saved()).toEqual(before);
    expect(run).not.toHaveBeenCalled(); expect(start).not.toHaveBeenCalled();
  });
  it('recovers a lost tab binding and sends a new page comment to the original local PM', async () => {
    const pm = await session('sample');
    const tab = textTab('sample-tab', 'Sample (sample)', projectPage('sample', 'Sample'));
    tab.documentTab.body.content[0].paragraph.elements[0].textRun.textStyle = { link: { url: projectThreadLink('hub', 'projects', 'origin') } };
    doc.tabs.push(tab);
    await withDeliveryStore(home, async store => {
      const state = await store.read('hub', 'owner@example.test');
      state.requests.push({ id: '22222222-2222-4222-8222-222222222222', commentId: 'origin', postId: 'original', tabId: 'projects',
        content: 'Start Sample', projectId: 'sample', targetProjectId: 'sample', provider: pm.provider, threadId: pm.threadId, path: pm.path,
        plan: { action: 'project', projectId: 'sample', title: 'Sample', reply: 'Ready' }, posted: 'old-reply', outcomeRecorded: true });
      await store.save(state);
    });
    addThread('new-task', 'sample-tab');
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toMatchObject({ cwd: home, threadId: 'saved-pm' });
    expect((await saved()).routes).toHaveLength(1);
    expect(start).not.toHaveBeenCalled();
  });
});
