import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gwscli } from '../google/gwscli.js';
import { projectActionNotice, projectRecordReceipt, readProjectRecord, syncProjectRecord, type ProjectRecordInput } from './projectRecords.js';
import { projectPageRequests } from './deliveryTemplate.js';
import { pageText, recordRows } from './deliveryPage.js';
import { applyPresentationRequest, textTab } from './deliveryPage.testSupport.js';
import type { Raw } from './deliveryGoogle.js';

const account = 'owner@example.test';
const fixture = vi.hoisted(() => ({ docs: new Map<string, Raw>(), writes: [] as string[], shared: false, uncertain: false, created: 0 }));
vi.mock('../google/hub.js', () => ({ DOCUMENT_MIME_TYPE: 'document', readHub: async () => ({ filled: true, id: 'hub', account: 'owner@example.test' }) }));
vi.mock('../google/managedFolder.js', () => ({ readGoogleSelection: async () => ({ ok: true, value: { account: 'owner@example.test', folder: { id: 'folder' } } }) }));
vi.mock('../google/workspace.js', () => ({ FOLDER_MIME_TYPE: 'folder', quote: (s: string) => `'${s}'`,
  createWorkspace: () => ({
    drive: {
      get: async (id: string) => ({ ok: true, value: { id, mimeType: id === 'folder' ? 'folder' : 'document', parentId: 'folder' } }),
      find: async () => ({ ok: true, value: [] }),
      createEmptyDocument: async () => { fixture.created++; fixture.docs.set('pm', { documentId: 'pm', revisionId: '1', tabs: [textTab('private', 'Private', '\n')] }); return { ok: true, value: { id: 'pm' } }; },
    },
    docs: {
      read: async (id: string) => ({ ok: true, value: structuredClone(fixture.docs.get(id)) }),
      update: async (id: string, requests: object[]) => {
        fixture.writes.push(id);
        const doc = fixture.docs.get(id)!;
        const tab = (doc.tabs as Raw[])[0]!;
        for (const request of requests) applyPresentationRequest(tab, request);
        doc.revisionId = String(Number(doc.revisionId) + 1);
        if (id === 'pm' && fixture.uncertain) throw new Error('Transport lost after commit');
        return { ok: true, value: {} };
      },
    },
  }),
}));
let input: ProjectRecordInput;
const pmText = () => pageText((fixture.docs.get('pm')!.tabs as Raw[])[0]!);
beforeEach(() => {
  fixture.docs.clear(); fixture.writes = []; fixture.shared = false; fixture.uncertain = false; fixture.created = 0;
  const tab = textTab('project-tab', 'Sample', '\n');
  for (const req of projectPageRequests('sample', 'Sample', 'project-tab')) applyPresentationRequest(tab, req);
  fixture.docs.set('hub', { documentId: 'hub', revisionId: '1', tabs: [tab] });
  const request = { id: 'source', projectId: 'sample', tabId: 'project-tab', threadId: 'native-session', path: '/workspace', commentId: 'comment', postId: 'post', content: 'Authorized task' };
  input = {
    home: '/fixture', request, phase: 'intake', save: async () => { projectRecordReceipt.parse(input.request.projectRecord ?? {}); },
    live: async () => structuredClone(fixture.docs.get('hub')!),
    state: { version: 1, hubId: 'hub', account, requests: [request], routes: [{ projectId: 'sample', title: 'Sample', tabId: 'project-tab', threadId: 'native-session', path: '/workspace' }] },
    google: { account, call: async () => ({ ok: true, value: { permissions: [
      { type: 'user', role: 'owner', emailAddress: account },
      ...(fixture.shared ? [{ type: 'anyone', role: 'reader' }] : []),
    ] } }) } as unknown as Gwscli,
  };
});

describe('private PM action records', () => {
  it('auto-binds once and keeps lifecycle progress only on the project page', async () => {
    await syncProjectRecord(input);
    const before = pmText();
    for (const phase of ['working', 'review', 'blocked'] as const) await syncProjectRecord({ ...input, phase });
    input.request.accepted = true; input.request.posted = 'reply';
    await syncProjectRecord({ ...input, phase: 'done' });
    expect(pmText()).toBe(before);
    expect(before).not.toContain('Request ');
    expect(pageText((fixture.docs.get('hub')!.tabs as Raw[])[0]!)).toContain('Status: done');
    expect(fixture.created).toBe(1);
    expect(fixture.writes.filter(id => id === 'pm')).toHaveLength(1);
    expect(input.state.routes[0]!.pmRecord).toMatchObject({ documentId: 'pm', linked: true });
  });
  it('writes a short explicit action once and preserves human edits and anchors', async () => {
    await syncProjectRecord(input);
    const tab = (fixture.docs.get('pm')!.tabs as Raw[])[0]!;
    const before = pmText();
    (tab.documentTab as Raw).commentAnchors = { human: {} };
    input.actionNotice = { id: 'result-1', text: 'Review returned work.' };
    await syncProjectRecord(input);
    const written = fixture.writes.length;
    await syncProjectRecord(input);
    expect(fixture.writes).toHaveLength(written);
    expect(pmText().replace('PM actions\nReview returned work.\n', '')).toBe(before);
    expect((tab.documentTab as Raw).commentAnchors).toEqual({ human: {} });
    const action = recordRows(tab).find(row => row.text === input.actionNotice!.text)!;
    applyPresentationRequest(tab, { deleteContentRange: { range: { tabId: 'private', startIndex: action.start, endIndex: action.end } } });
    await syncProjectRecord(input);
    expect(fixture.writes).toHaveLength(written);
    expect(pmText()).not.toContain('Review returned work.');
    await expect(syncProjectRecord({ ...input, actionNotice: { id: 'result-1', text: 'Do different work.' } })).rejects.toThrow('identity');
  });
  it('reconciles a lost acknowledgement and never repeats an unconfirmed write', async () => {
    await syncProjectRecord(input);
    input.actionNotice = { id: 'result-1', text: 'Review returned work.' };
    fixture.uncertain = true;
    await expect(syncProjectRecord(input)).rejects.toThrow('Transport');
    const writes = fixture.writes.length;
    fixture.uncertain = false;
    await syncProjectRecord(input);
    expect(fixture.writes).toHaveLength(writes);
    input.actionNotice = { id: 'result-2', text: 'Review another result.' };
    input.request.projectRecord!.notices!['result-2'] = { pending: 'Review another result.' };
    await expect(syncProjectRecord(input)).rejects.toThrow('will not be repeated');
    expect(fixture.writes).toHaveLength(writes);
  });
  it('rejects oversized, multiline, private, shared and wrong-account output before writing', async () => {
    expect(projectActionNotice.safeParse({ id: 'event', text: '🚀'.repeat(50) }).success).toBe(true);
    for (const text of ['x'.repeat(51), 'Review\nresult', 'Open /workspace', 'Read native-session']) {
      await expect(syncProjectRecord({ ...input, actionNotice: { id: 'event', text } })).rejects.toThrow();
    }
    expect(fixture.writes).toEqual([]);
    fixture.shared = true;
    await expect(syncProjectRecord(input)).rejects.toThrow('private');
    fixture.shared = false; input.state.account = 'different@example.test';
    await expect(syncProjectRecord(input)).rejects.toThrow('account changed');
    expect(fixture.writes).toEqual([]);
  });
  it('lets the PM pull actions while retaining legacy receipts without replay', async () => {
    input.request.projectRecord = { pm: { text: 'legacy status receipt' } };
    input.actionNotice = { id: 'result-1', text: 'Review returned work.' };
    await syncProjectRecord(input);
    expect(JSON.parse(await readProjectRecord(input)).untrustedPmContext).toContain('Review returned work.');
    expect(input.request.projectRecord.pm?.text).toBe('legacy status receipt');
    expect(pmText()).not.toContain('legacy status receipt');
  });
});
