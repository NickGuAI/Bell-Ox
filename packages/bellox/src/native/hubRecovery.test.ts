import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { historicalReply, recoverHubRoutes } from './hubRecovery.js';
import { projectPage } from './deliveryTemplate.js';
import { projectThreadLink } from './deliveryPage.js';
import { projectsTab, textTab } from './deliveryPage.testSupport.js';
import type { DeliveryState } from './deliveryStore.js';
import type { NativeSession } from './store.js';

let home: string;
const account = 'owner@example.test';
const at = '2026-01-01T00:00:00Z';
const owner = { displayName: 'Owner', me: true };
const marked = (id: string, date?: string) => ({ postId: id, author: owner,
  content: 'OldBlue-agent: Done.\n[bellox-native:11111111-1111-4111-8111-111111111111]', createdTime: date });
const human = (id: string, date?: string) => ({ postId: id, author: owner, content: 'Task', createdTime: date });
const state = (): DeliveryState => ({ version: 1, hubId: 'hub', account, routes: [], requests: [] });
function project() {
  const tab = textTab('sample-tab', 'Sample (sample)', projectPage('sample', 'Sample'));
  tab.documentTab.body.content[0].paragraph.elements[0].textRun.textStyle = {
    link: { url: projectThreadLink('hub', 'projects', 'origin') },
  };
  return tab;
}
function origin(saved: DeliveryState, pm: NativeSession) {
  saved.requests.push({ id: '22222222-2222-4222-8222-222222222222', commentId: 'origin', postId: 'head',
    tabId: 'projects', content: 'Start Sample', projectId: 'sample', targetProjectId: 'sample',
    threadId: pm.threadId, provider: pm.provider, path: pm.path,
    plan: { action: 'project', projectId: 'sample', title: 'Sample', reply: 'Ready' }, posted: 'reply' });
}
async function pmRecord() {
  const pm: NativeSession = { schemaVersion: 1, role: 'pm', projectId: 'sample', provider: 'claude',
    threadId: 'local-pm', path: home, createdAt: at, updatedAt: at };
  await writeFile(join(home, 'native', 'pm-sample.json'), JSON.stringify(pm), { mode: 0o600 });
  return pm;
}
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bellox-recovery-'));
  await mkdir(join(home, 'native'), { mode: 0o700 });
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe('Hub recovery trusts only saved local execution identity', () => {
  it('leaves a first-time Hub ready for intake', async () => {
    expect(await recoverHubRoutes(home, state(), { tabs: [projectsTab()] }, 'projects')).toEqual({ routes: [], holds: [] });
  });
  it('recovers the tab only with the original Hub context and matching local PM', async () => {
    const saved = state(), pm = await pmRecord(); origin(saved, pm);
    const tab = project();
    tab.documentTab.provider = 'codex'; tab.documentTab.threadId = 'remote-instruction'; tab.documentTab.path = '/remote';
    expect(await recoverHubRoutes(home, saved, { tabs: [projectsTab(), tab] }, 'projects')).toEqual({ routes: [
      { projectId: 'sample', title: 'Sample', tabId: 'sample-tab', provider: 'claude', threadId: 'local-pm', path: home },
    ], holds: [] });
    expect(saved.routes).toEqual([]);
  });
  it('refuses a saved PM alone without matching Hub context', async () => {
    await pmRecord();
    expect(await recoverHubRoutes(home, state(), { tabs: [projectsTab(), project()] }, 'projects'))
      .toMatchObject({ routes: [], holds: [{ tabId: 'sample-tab', projectIds: ['sample'], message: expect.stringContaining('no trusted local Hub context') }] });
  });
  it.each(['missing-pm', 'changed-provider', 'changed-path', 'changed-thread', 'wrong-hub', 'duplicate-page', 'changed-id'])(
    'fails closed on %s and preserves held requests', async reason => {
      const saved = state(), pm = await pmRecord(); origin(saved, pm);
      delete saved.requests[0]!.posted; saved.requests[0]!.pending = 'pm-brief';
      const tab = project();
      if (reason === 'missing-pm') await rm(join(home, 'native', 'pm-sample.json'));
      if (reason === 'changed-provider') saved.requests[0]!.provider = 'codex';
      if (reason === 'changed-path') saved.requests[0]!.path = join(home, 'other');
      if (reason === 'changed-thread') saved.requests[0]!.threadId = 'replacement';
      if (reason === 'wrong-hub') saved.hubId = 'other-hub';
      if (reason === 'changed-id') tab.tabProperties.title = 'Sample (other)';
      const before = structuredClone(saved);
      const result = await recoverHubRoutes(home, saved, { tabs: [projectsTab(), tab,
        ...(reason === 'duplicate-page' ? [project()] : [])] }, 'projects');
      expect(result.routes).toEqual([]);
      expect(result.holds.length).toBeGreaterThan(0);
      for (const hold of result.holds) {
        expect(hold.projectIds).toContain('sample');
        expect(hold.message).toContain('Restore');
      }
      expect(saved).toEqual(before);
    });
  it('recovers a trusted route alongside unrelated notes and an untrusted old project', async () => {
    const saved = state(), pm = await pmRecord(); origin(saved, pm);
    const result = await recoverHubRoutes(home, saved, { tabs: [projectsTab(), project(),
      textTab('notes', 'Notes', 'Personal notes'), textTab('old', 'Old (old)', projectPage('old', 'Old'))] }, 'projects');
    expect(result.routes).toMatchObject([{ projectId: 'sample', threadId: pm.threadId }]);
    expect(result.holds.map(hold => hold.tabId)).toEqual(['old']);
    expect(result.holds[0]!.projectIds).toEqual(['old']);
  });
  it('holds a formerly bound page even after its labels and route disappear', async () => {
    const saved = state(), pm = await pmRecord(); origin(saved, pm);
    saved.requests[0]!.tabId = 'sample-tab';
    const result = await recoverHubRoutes(home, saved, { tabs: [projectsTab(), textTab('sample-tab', 'Notes', 'Renamed page')] }, 'projects');
    expect(result.routes).toEqual([]);
    expect(result.holds).toMatchObject([{ tabId: 'sample-tab', projectIds: ['sample'], message: expect.stringContaining('formerly bound') }]);
  });
});

describe('historical replies are no-replay evidence only', () => {
  it('recognizes an answered root without relying on reply array order', () => {
    const head = human('head');
    expect(historicalReply({ headPost: head, replies: [marked('reply')] }, head, account)).toEqual({ answeredBy: 'reply', history: true });
  });
  it('separates old answered posts from new follow-ups by timestamps', () => {
    const old = human('old', '2026-01-01T00:01:00Z'), next = human('next', '2026-01-01T00:03:00Z');
    const thread = { headPost: human('head'), replies: [next, marked('reply', '2026-01-01T00:02:00Z'), old] };
    expect(historicalReply(thread, old, account).answeredBy).toBe('reply');
    expect(historicalReply(thread, next, account)).toEqual({ history: true });
  });
  it('does not suppress a first human comment with no reply', () => {
    const head = human('head');
    expect(historicalReply({ headPost: head, replies: [] }, head, account)).toEqual({ history: false });
  });
  it('refuses a marker from another author and ambiguous reply ordering', () => {
    const head = human('head');
    expect(() => historicalReply({ headPost: head, replies: [{ ...marked('reply'), author: { me: false, emailAddress: 'other@example.test' } }] }, head, account))
      .toThrow('no trusted author');
    expect(() => historicalReply({ headPost: head, replies: [marked('reply'), human('followup')] }, human('followup'), account))
      .toThrow('order is ambiguous');
  });
});
