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
import { tabs } from './deliveryGoogle.js';
import { projectThreadLink } from './deliveryPage.js';
import type { NativeSession } from './store.js';

vi.mock('./resourceSampler.js', () => ({ sampleNativeResources: vi.fn(async () => ({
  status: 'ok', sampledAt: '2026-01-01T00:00:00Z', cpu: { busyPercent: 10, sampleWindowMs: 250 },
  memory: { usedBytes: 20, totalBytes: 100 },
})) }));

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
  ([...tabs(doc.tabs)].find(tab => (tab.tabProperties as Raw).tabId === tabId) as Raw).documentTab.commentAnchors[id] = {};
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
  home = await mkdtemp(join(tmpdir(), 'oxbell-intake-'));
  await mkdir(join(home, 'native'), { mode: 0o700 });
  await session();
  await hubStore(home).write({ account: 'owner@example.test', id: 'hub', filled: true });
  doc = { tabs: [projectsTab()], comments: [] };
  run.mockClear(); start.mockClear(); finish.mockClear();
  google = { account: 'owner@example.test', call: vi.fn(async (service: string, operation: string, args: Raw = {}) => {
    if (service === 'people') return { ok: true, value: { name: 'Owner', emailAddress: google.account } };
    if (operation === 'read_doc') return { ok: true, value: { content: structuredClone(doc) } };
    if (operation === 'add_comment_reply') {
      const thread = doc.comments.find((thread: Raw) => thread.commentId === args.commentId);
      const reply = post(`reply-${args.commentId}-${thread.replies.length}`, args.replyContent);
      thread.replies.push(reply);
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
  it.each(['answer', 'failure notice'])('continues a known OldBlue thread after an %s without history metadata', async kind => {
    const thread = addThread('known');
    if (kind === 'failure notice') run.mockRejectedValueOnce(new Error('Synthetic provider failure'));
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0,
      errors: kind === 'failure notice' ? [{ code: 'operation-failed' }] : [] });
    // Existing local receipts suffice even if Google omits account and dates
    // from the old reply. Publication still verifies the new reply's account.
    thread.replies[0].author = { displayName: 'Owner' };
    thread.replies.push(post('followup', 'Here is the clarification; please continue.'));
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [] });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]![0]).toMatchObject({ threadId: 'saved-oldblue' });
    expect((await saved()).requests[1]).toMatchObject({ commentId: 'known', postId: 'followup', threadId: 'saved-oldblue' });
    expect((await saved()).routes).toEqual([]);
    expect(thread.replies).toHaveLength(3);
    expect(await deliver()).toMatchObject({ posted: 0, pending: 0, errors: [] });
    expect(run).toHaveBeenCalledTimes(2);
    expect(start).not.toHaveBeenCalled(); expect(finish).not.toHaveBeenCalled();
  });
  it('persists old reply receipts without any provider turn or reply replay', async () => {
    const thread = addThread('old');
    thread.replies.push(post('old-reply', 'OldBlue-agent: Answer.\n[oxbell-native:11111111-1111-4111-8111-111111111111]'));
    expect(await deliver()).toMatchObject({ processed: 0, posted: 0, pending: 0, errors: [] });
    expect((await saved()).requests[0]).toMatchObject({ posted: 'old-reply', outcomeRecorded: true });
    thread.replies = [];
    expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
    expect(run).not.toHaveBeenCalled();
    expect(google.call).not.toHaveBeenCalledWith('docs', 'add_comment_reply', expect.anything());
  });
  it('holds a historical Projects follow-up whose original destination was lost', async () => {
    const thread = addThread('old');
    thread.replies.push(post('old-reply', 'OldBlue-agent: Done.\n[oxbell-native:11111111-1111-4111-8111-111111111111]', '2026-01-01T00:01:00Z'),
      post('followup', 'Continue.', '2026-01-01T00:02:00Z'));
    expect(await deliver()).toMatchObject({ errors: [{ code: 'hub-recovery-required' }], recovery: { message: expect.stringContaining('Restore') } });
    expect(run).not.toHaveBeenCalled();
  });
  it.each(['missing-time', 'equal-time', 'unverified-author', 'lost-destination'])(
    'isolates unknown %s history and never promotes recovery receipts into a local thread', async reason => {
      const thread = addThread('unknown');
      const reply = post('old-reply', 'OldBlue-agent: Done.\n[oxbell-native:11111111-1111-4111-8111-111111111111]',
        reason === 'missing-time' ? undefined : '2026-01-01T00:01:00Z');
      if (reason === 'unverified-author') Object.assign(reply, { author: { displayName: 'Owner' } });
      thread.replies.push(reply, post('unknown-followup', 'An unseen historical request.',
        reason === 'equal-time' ? '2026-01-01T00:01:00Z' : '2026-01-01T00:02:00Z'));
      addThread('fresh');
      const heldCount = reason === 'unverified-author' ? 2 : 1;
      const result = await deliver();
      expect(result).toMatchObject({ posted: 1, pending: heldCount,
        recovery: { code: 'hub-recovery-required' } });
      expect(result.errors).toHaveLength(heldCount);
      const receipts = (await saved()).requests.filter((request: Raw) => request.commentId === 'unknown');
      expect(receipts.find((request: Raw) => request.postId === 'unknown-followup').pending).toBe('hub-recovery-required');
      expect(run).toHaveBeenCalledTimes(1);
      expect(thread.replies).toHaveLength(2);
      expect(await deliver()).toMatchObject({ posted: 0, pending: heldCount, errors: [] });
      expect((await saved()).requests.filter((request: Raw) => request.commentId === 'unknown')).toEqual(receipts);
      // A later API read can expose another older post. Neither an answered
      // root receipt nor a held follow-up may let it bypass recovery checks.
      thread.replies.push(post('late-old-post', 'Another unseen old request.', '2026-01-01T00:00:30Z'));
      addThread('fresh-again');
      expect(await deliver()).toMatchObject({ posted: 1 });
      const late = (await saved()).requests.find((request: Raw) => request.postId === 'late-old-post');
      if (reason === 'missing-time' || reason === 'unverified-author') expect(late.pending).toBe('hub-recovery-required');
      else expect(late).toMatchObject({ posted: 'old-reply', outcomeRecorded: true });
      expect(run).toHaveBeenCalledTimes(2);
      expect(thread.replies).toHaveLength(3);
      expect(await deliver()).toMatchObject({ posted: 0, errors: [] });
      expect(run).toHaveBeenCalledTimes(2);
      expect(start).not.toHaveBeenCalled(); expect(finish).not.toHaveBeenCalled();
    });
  it('keeps held requests unchanged and creates no duplicate PM for an unbound existing project', async () => {
    doc.tabs.push(textTab('sample-tab', 'Sample (sample)', projectPage('sample', 'Sample')));
    const thread = addThread('held');
    await withDeliveryStore(home, async store => {
      const state = await store.read('hub', 'owner@example.test');
      state.requests.push({ id: '22222222-2222-4222-8222-222222222222', commentId: 'held', postId: thread.headPost.postId,
        tabId: 'projects', content: thread.headPost.content, projectId: 'sample', threadId: 'saved-pm', path: home, pending: 'pm-brief' });
      await store.save(state);
    });
    const before = await saved();
    expect(await deliver()).toMatchObject({ posted: 0, pending: 1, errors: [{ code: 'hub-recovery-required' }] });
    expect(await saved()).toEqual(before);
    expect(run).not.toHaveBeenCalled(); expect(start).not.toHaveBeenCalled();
  });
  it('continues fresh Projects work with notes, child tabs and an old project in a reused Hub', async () => {
    const notes: Raw = textTab('notes', 'Notes', 'Keep these notes.');
    notes.childTabs = [textTab('child', 'More notes', 'Keep these too.')];
    doc.tabs.push(notes, textTab('old', 'Old (old)', projectPage('old', 'Old')));
    addThread('notes-comment', 'notes');
    const old = addThread('old-comment', 'old');
    old.replies.push(post('old-answer', 'old-PM-agent: Done.\n[oxbell-native:11111111-1111-4111-8111-111111111111]'));
    addThread('fresh');
    const before = structuredClone(doc.tabs);
    const result = await deliver();
    expect(result.posted).toBe(1);
    expect(result.errors.filter(error => error.requestId.startsWith('tab:')).map(error => error.requestId))
      .toEqual(['tab:old']);
    expect((await saved()).requests.some((request: Raw) => request.commentId === 'notes-comment')).toBe(false);
    expect((await saved()).requests.find((request: Raw) => request.commentId === 'old-comment'))
      .toMatchObject({ posted: 'old-answer', outcomeRecorded: true });
    expect(run).toHaveBeenCalledTimes(1);
    expect((await saved()).routes).toEqual([]);
    expect(doc.tabs).toEqual(before);
    expect(start).not.toHaveBeenCalled();
  });
  it('quietly skips unassigned comments on idle passes without pending requests or provider turns', async () => {
    doc.tabs.push(textTab('unassigned', 'Unassigned', 'Notes only.'));
    addThread('unassigned-comment', 'unassigned');
    for (let pass = 0; pass < 2; pass++) {
      expect(await deliver()).toMatchObject({ processed: 0, posted: 0, pending: 0, errors: [] });
      await withDeliveryStore(home, async store => {
        expect(await store.read('hub', 'owner@example.test')).toMatchObject({ routes: [], requests: [] });
      });
    }
    expect(run).not.toHaveBeenCalled(); expect(start).not.toHaveBeenCalled();
    expect(doc.comments[0].replies).toEqual([]);
  });
  it('holds a duplicated bound project while another bound project and Projects still answer', async () => {
    for (const id of ['sample', 'other']) {
      const pm = await session(id);
      doc.tabs.push(textTab(`${id}-tab`, `${id} (${id})`, projectPage(id, id)));
      await withDeliveryStore(home, async store => {
        const state = await store.read('hub', 'owner@example.test');
        state.routes.push({ projectId: id, title: id, tabId: `${id}-tab`, threadId: pm.threadId, provider: pm.provider, path: home });
        await store.save(state);
      });
    }
    doc.tabs.push(textTab('duplicate', 'sample (sample)', projectPage('sample', 'sample')));
    addThread('blocked', 'sample-tab'); addThread('healthy', 'other-tab'); addThread('fresh');
    const routes = (await saved()).routes;
    expect(await deliver()).toMatchObject({ posted: 2, pending: 1 });
    expect(run).toHaveBeenCalledTimes(2);
    expect(doc.comments[0].replies).toEqual([]);
    expect((await saved()).routes).toEqual(routes);
    expect(await deliver()).toMatchObject({ posted: 0, pending: 1 });
    expect(run).toHaveBeenCalledTimes(2);
    expect(start).not.toHaveBeenCalled();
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
    // This recovered local route has no managed Drive folder. A missing
    // private record is visible, without preventing the original PM's reply.
    expect(await deliver()).toMatchObject({ posted: 1, pending: 0, errors: [{ code: 'record-binding' }] });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toMatchObject({ cwd: home, threadId: 'saved-pm' });
    expect((await saved()).routes).toHaveLength(1);
    expect(start).not.toHaveBeenCalled();
  });
});
