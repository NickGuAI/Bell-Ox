import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Gwscli, fail } from '../google/gwscli.js';
import { managedFolderStore } from '../google/managedFolder.js';
import { hubStore } from '../google/hub.js';
import { HUB_LAYOUT } from '../google/hubTemplate.js';
import { setupNative, type NativeSetupDependencies } from './setup.js';
import { handleNativeSetup } from './command.js';
import { installedNativeProvider } from './claudeProvider.js';
import { NativeError, readSession, withSessionLock } from './store.js';
import { withDeliveryStore } from './deliveryStore.js';

// Keep the real admission policy independent of host load in this unit fixture.
vi.mock('./resourceSampler.js', () => ({ sampleNativeResources: vi.fn(async () => ({
  status: 'ok', sampledAt: '2026-01-01T00:00:00Z', cpu: { busyPercent: 10, sampleWindowMs: 250 },
  memory: { usedBytes: 20, totalBytes: 100 },
})) }));

const ACCOUNT = 'owner@example.com';
const OWNER_USER = 'users/100000000000000000001';
const REVISION = 'setup-fixture-revision';
const FOLDER = { id: 'folder-1', title: 'OxBell', mimeType: 'application/vnd.google-apps.folder', trashed: false };
const HUB = { id: 'hub-1', title: 'OxBell Hub', mimeType: 'application/vnd.google-apps.document', trashed: false };
type Element = { startIndex: number; endIndex: number; textRun?: { content: string }; person?: { personProperties: { email: string; name: string } } };
type Block = { startIndex: number; endIndex: number; paragraph: { elements: Element[]; paragraphStyle?: Record<string, unknown>; bullet?: object } };
type FixtureTab = { tabProperties: { tabId: string; title: string }; documentTab: { body: { content: Block[] } }; childTabs: FixtureTab[] };
const paragraph = (text: string, startIndex = 1): Block => ({ startIndex, endIndex: startIndex + text.length,
  paragraph: { elements: [{ startIndex, endIndex: startIndex + text.length, textRun: { content: text } }] } });
const tab = (title: string, content = '\n'): FixtureTab => {
  let index = 1;
  const paragraphs = content.split(/(?<=\n)/).filter(Boolean).map(line => {
    const block = paragraph(line, index); index += line.length; return block;
  });
  return { tabProperties: { tabId: title, title }, documentTab: { body: { content: paragraphs } }, childTabs: [] };
};
const allTabs = (entries: FixtureTab[]): FixtureTab[] => entries.flatMap(entry => [entry, ...allTabs(entry.childTabs)]);

let revision: number;
let home: string;
let folderExists: boolean;
let hubExists: boolean;
let tabs: ReturnType<typeof tab>[];
let failUpdate: boolean;
let loseCreateResponse: boolean;
let call: ReturnType<typeof vi.fn<Gwscli['call']>>;
let dependencies: NativeSetupDependencies;
let run: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'oxbell-setup-test-'));
  revision = 0; folderExists = false; hubExists = false; tabs = []; failUpdate = false; loseCreateResponse = false;
  call = vi.fn<Gwscli['call']>(async (service, tool, flags) => {
    if (service === 'people') return { ok: true, value: { emailAddress: ACCOUNT, name: 'Owner' } };
    if (tool === 'search_files') return { ok: true, value: { files: String(flags?.query).includes("parentId = 'root'") ? (folderExists ? [FOLDER] : []) : (hubExists ? [HUB] : []) } };
    if (tool === 'get_file_metadata') return (flags?.fileId === FOLDER.id ? folderExists : hubExists)
      ? { ok: true, value: flags?.fileId === FOLDER.id ? FOLDER : HUB } : fail('not-found', 'missing');
    if (tool === 'create_file') {
      if (flags?.contentMimeType === FOLDER.mimeType) { folderExists = true; return { ok: true, value: FOLDER }; }
      hubExists = true; tabs = [tab('Tab 1')];
      if (loseCreateResponse) return fail('failed', 'private diagnostics');
      return { ok: true, value: HUB };
    }
    if (tool === 'read_doc') return { ok: true, value: { content: { tabs, revisionId: `${REVISION}-${revision}` } } };
    if (tool === 'update_doc') {
      if (failUpdate) return fail('no-access', 'private diagnostics');
      for (const raw of flags?.requests as string[]) {
        const request = JSON.parse(raw);
        if (request.insertComment) {
          expect(JSON.parse(String(flags?.writeControl))).toEqual({ requiredRevisionId: `${REVISION}-${revision}` });
          return { ok: true, value: { replies: [{ errors: [], warnings: [], api_replies: [{ insertComment: {
            commentThread: { commentId: 'onboarding-comment', anchorId: 'onboarding-anchor', status: 'OPEN',
              headPost: { postId: 'onboarding-post', content: request.insertComment.content,
                author: { user: OWNER_USER, displayName: 'Owner | Example Company' } } },
          } }] }], writeControl: { requiredRevisionId: `${REVISION}-${revision}` } } };
        }
        if (request.updateDocumentTabProperties) tabs[0].tabProperties.title = request.updateDocumentTabProperties.tabProperties.title;
        if (request.addDocumentTab) {
          const properties = request.addDocumentTab.tabProperties;
          const parent = allTabs(tabs).find(t => t.tabProperties.tabId === properties.parentTabId);
          (parent ? parent.childTabs : tabs).push(tab(properties.title));
        }
        if (request.insertText) {
          const target = allTabs(tabs).find(t => t.tabProperties.tabId === request.insertText.location.tabId)!;
          const page = HUB_LAYOUT.find(page => page.title === target.tabProperties.title)!;
          expect(request.insertText.text).toBe(page.lines.map(line => '\t'.repeat(line.depth ?? 0) + line.text).join('\n'));
          let at = 1;
          target.documentTab.body.content = page.lines.map(line => {
            const block = paragraph(line.text + '\n', at);
            block.paragraph.paragraphStyle = line.paragraphStyle;
            if (line.bulletPreset) block.paragraph.bullet = { listId: 'fixture-list', nestingLevel: line.depth ?? 0 };
            at = block.endIndex;
            return block;
          });
        }
        if (request.insertPerson) {
          const { location, personProperties } = request.insertPerson;
          expect(personProperties).toEqual({ email: ACCOUNT });
          const target = allTabs(tabs).find(t => t.tabProperties.tabId === location.tabId)!;
          for (const block of target.documentTab.body.content) {
            if (block.startIndex === location.index) {
              block.endIndex = block.startIndex + 2;
              block.paragraph.elements = [
                { startIndex: location.index, endIndex: location.index + 1, person: { personProperties: { email: ACCOUNT, name: 'Owner' } } },
                { startIndex: location.index + 1, endIndex: location.index + 2, textRun: { content: '\n' } },
              ];
            } else if (block.startIndex > location.index) {
              block.startIndex -= 8; block.endIndex -= 8;
              for (const element of block.paragraph.elements) { element.startIndex -= 8; element.endIndex -= 8; }
            }
          }
        }
      }
      revision += 1;
      return { ok: true, value: {} };
    }
    throw new Error(`Unexpected fake call: ${service} ${tool}`);
  });
  run = vi.fn(async () => ({ threadId: 'oldblue-thread', text: 'Ready' }));
  dependencies = { profile: async () => ({ ok: true, value: { emailAddress: ACCOUNT } }), google: account => ({ account, call }), run };
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });
const creates = () => call.mock.calls.filter(([, tool]) => tool === 'create_file');
const onboardingWrites = () => call.mock.calls.filter(([, tool, flags]) => tool === 'update_doc'
  && (flags?.requests as string[]).some(raw => JSON.parse(raw).insertComment));

describe('plain native setup', () => {
  it('rejects a saved OldBlue provider change before Google authorization or mutations', async () => {
    await setupNative({ home, provider: 'claude' }, dependencies);
    call.mockClear();
    const authorize = vi.fn(async () => ({ ok: true as const, value: { emailAddress: ACCOUNT } }));
    await expect(setupNative({ home, provider: 'codex' }, { ...dependencies, authorize })).rejects.toMatchObject({ code: 'provider-mismatch' });
    expect(authorize).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledOnce();
  });

  it('stops before replay when renewed authorization returns another account', async () => {
    call.mockImplementationOnce(async () => fail('not-signed-in', 'grant expired'));
    const authorize = vi.fn(async (input: { force?: boolean }) => ({ ok: true as const,
      value: { emailAddress: input.force ? 'different@example.com' : ACCOUNT } }));
    await expect(setupNative({ home }, { ...dependencies, authorize })).rejects.toMatchObject({ code: 'wrong-account' });
    expect(call).toHaveBeenCalledOnce();
    expect(creates()).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
  });

  it('reuses discovered signed-in Drive resources without creating or rewriting them', async () => {
    folderExists = true; hubExists = true;
    tabs = ['README', 'Projects', 'Global Rules'].map(title => tab(title, `Existing ${title} content`));
    const first = await setupNative({ home }, dependencies);
    expect(first.hub.state).toBe('found');
    expect(first.folder.created).toBe(false);
    expect(creates()).toHaveLength(0);
    expect(call.mock.calls.some(([, tool]) => tool === 'update_doc')).toBe(false);
    expect((await setupNative({ home }, dependencies)).oldblue.created).toBe(false);
    expect(creates()).toHaveLength(0);
    expect(run).toHaveBeenCalledOnce();
  });

  it.each(['kept', 'found'] as const)('refuses a %s Hub with pending owner proof before starting or scheduling OldBlue', async state => {
    folderExists = true; hubExists = true;
    tabs = ['README', 'Projects', 'Global Rules'].map(title => tab(title, `Existing ${title} content`));
    await mkdir(join(home, 'google'), { mode: 0o700 });
    await managedFolderStore(home).write({ account: ACCOUNT, id: FOLDER.id, name: FOLDER.title });
    if (state === 'kept') await hubStore(home).write({ account: ACCOUNT, id: HUB.id, filled: true });
    const receipt = JSON.stringify({ version: 1, account: ACCOUNT, hubId: HUB.id, status: 'pending' });
    const receiptPath = join(home, 'google', 'owner-identity.json');
    await writeFile(receiptPath, receipt, { mode: 0o600 });
    const ensureWatch = vi.fn(async () => {});
    const prepareCoworkPlugin = vi.fn(async () => undefined);
    await expect(setupNative({ home }, { ...dependencies, ensureWatch, prepareCoworkPlugin }))
      .rejects.toMatchObject({ code: 'owner-identity-uncertain' });
    expect(await readFile(receiptPath, 'utf8')).toBe(receipt);
    expect(await readSession(home)).toBeUndefined();
    expect(creates()).toHaveLength(0);
    expect(call.mock.calls.some(([, tool]) => tool === 'update_doc')).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(ensureWatch).not.toHaveBeenCalled();
    expect(prepareCoworkPlugin).not.toHaveBeenCalled();
  });

  it('refuses ambiguous discovered Hub tabs before recording readiness or starting OldBlue', async () => {
    folderExists = true; hubExists = true;
    tabs = ['README', 'Projects', 'Projects', 'Global Rules'].map(title => tab(title, 'Existing content'));
    await expect(setupNative({ home }, dependencies)).rejects.toMatchObject({ code: 'failed' });
    expect(await hubStore(home).read()).toBeUndefined();
    expect(creates()).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
  });

  it('does not replace a saved folder that is trashed between two setup reads', async () => {
    await setupNative({ home }, dependencies);
    let reads = 0;
    const original = call.getMockImplementation()!;
    call.mockImplementation(async (service, tool, flags, timeout) => {
      if (tool === 'get_file_metadata' && flags?.fileId === FOLDER.id && ++reads === 2) {
        return { ok: true, value: { ...FOLDER, trashed: true } };
      }
      return original(service, tool, flags, timeout);
    });
    await expect(setupNative({ home }, dependencies)).rejects.toMatchObject({ code: 'saved-resource-unavailable' });
    expect(creates()).toHaveLength(2);
    expect(await managedFolderStore(home).read()).toMatchObject({ id: FOLDER.id });
  });

  it('completes injected authorization before Google work and schedules only after OldBlue exists', async () => {
    const events: string[] = [];
    const authorize = vi.fn(async () => {
      expect(call).not.toHaveBeenCalled();
      events.push('google');
      return { ok: true as const, value: { emailAddress: ACCOUNT } };
    });
    const prepareCoworkPlugin = vi.fn(async (selectedHome: string) => {
      expect(selectedHome).toBe(home);
      expect(await readSession(home)).toMatchObject({ threadId: 'oldblue-thread' });
      events.push('cowork');
      return { path: '/connectors/oxbell' };
    });
    const ensureWatch = vi.fn(async (selectedHome: string) => {
      expect(selectedHome).toBe(home);
      expect(await hubStore(home).read()).toMatchObject({ filled: true });
      events.push('schedule');
    });
    const ensureMemory = vi.fn(async (selectedHome: string) => {
      expect(selectedHome).toBe(home);
      expect(await readSession(home)).toMatchObject({ threadId: 'oldblue-thread' });
      events.push('memory');
    });
    const result = await setupNative({ home, account: ACCOUNT }, { ...dependencies, authorize, prepareCoworkPlugin, ensureWatch, ensureMemory });
    expect(result.cowork).toEqual({ path: '/connectors/oxbell', consentRequired: true });
    expect(authorize).toHaveBeenCalledWith({ account: ACCOUNT, credentials: undefined });
    expect(events).toEqual(['google', 'cowork', 'schedule', 'memory']);
    expect(ensureWatch).toHaveBeenCalledOnce();
    expect(ensureMemory).toHaveBeenCalledOnce();
    expect(result.watch).toEqual({ scheduled: true });
    expect(result.memory).toEqual({ scheduled: true });
  });

  it('reports a failed memory schedule beside a working Hub check, and repairs it on rerun', async () => {
    const ensureWatch = vi.fn(async () => {});
    const ensureMemory = vi.fn(async () => {});
    ensureMemory.mockRejectedValueOnce(new NativeError('scheduler-mismatch', 'The OxBell memory cron block is incomplete.'));
    const partial = await setupNative({ home }, { ...dependencies, ensureWatch, ensureMemory });
    expect(partial).toMatchObject({ watch: { scheduled: true }, memory: { scheduled: false, code: 'scheduler-mismatch',
      error: expect.stringContaining('rerun oxbell setup') } });
    const repaired = await setupNative({ home }, { ...dependencies, ensureWatch, ensureMemory });
    expect(repaired).toMatchObject({ watch: { scheduled: true }, memory: { scheduled: true } });
    expect(repaired.oldblue.created).toBe(false);
    expect(run).toHaveBeenCalledOnce();
    expect(creates()).toHaveLength(2);
    // An unexpected scheduler error is reported by code only, never echoed.
    const hidden = await setupNative({ home }, { ...dependencies, ensureWatch, ensureMemory: async () => { throw new Error('private diagnostics'); } });
    expect(hidden.memory).toMatchObject({ scheduled: false, code: 'scheduler-failed' });
    expect(JSON.stringify(hidden)).not.toContain('private diagnostics');
  });

  it('does not announce absent Cowork and preserves resources when scheduling fails', async () => {
    const prepareCoworkPlugin = vi.fn(async () => undefined);
    const ensureWatch = vi.fn(async () => { throw new Error('schedule unavailable'); });
    const partial = await setupNative({ home }, { ...dependencies, prepareCoworkPlugin, ensureWatch });
    expect(partial).toMatchObject({ hub: { link: 'https://docs.google.com/document/d/hub-1/edit' }, watch: { scheduled: false, code: 'scheduler-failed' } });
    expect(partial.cowork).toBeUndefined();
    expect(JSON.stringify(partial)).not.toContain('schedule unavailable');
    expect(await readSession(home)).toMatchObject({ threadId: 'oldblue-thread' });
    const result = await setupNative({ home }, { ...dependencies, prepareCoworkPlugin, ensureWatch: async () => {} });
    expect(result.cowork).toBeUndefined();
    expect(result.oldblue.created).toBe(false);
    expect(creates()).toHaveLength(2);
  });

  it('reuses setup while both the delivery pass and OldBlue turn are locked', async () => {
    await setupNative({ home }, dependencies);
    const saved = await readSession(home);
    const ensureWatch = vi.fn(async () => {});
    await withDeliveryStore(home, async () => withSessionLock(home, undefined, async () => {
      const lock = await readFile(join(home, 'native', 'oldblue.json.lock'), 'utf8');
      const watchLock = await readFile(join(home, 'native', 'docs-watch.lock'), 'utf8');
      const result = await setupNative({ home }, { ...dependencies, ensureWatch });
      expect(result.oldblue).toMatchObject({ created: false, session: saved });
      expect(result.watch).toEqual({ scheduled: true });
      expect(await readFile(join(home, 'native', 'oldblue.json.lock'), 'utf8')).toBe(lock);
      expect(await readFile(join(home, 'native', 'docs-watch.lock'), 'utf8')).toBe(watchLock);
    }));
    expect(ensureWatch).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledOnce();
    expect(creates()).toHaveLength(2);
  });

  it.each([false, true])('returns the Hub and explicit partial failure in JSON=%s, then repairs on rerun', async json => {
    const print = vi.fn();
    const error = vi.fn();
    const ensureWatch = vi.fn(async () => {});
    ensureWatch.mockRejectedValueOnce(new NativeError('scheduler-unavailable', 'The system crontab command is unavailable.'));
    const args = json ? ['setup', '--json'] : ['setup'];
    const io = { home, dependencies: { ...dependencies, ensureWatch }, print, error };
    expect(await handleNativeSetup(args, io)).toBe(1);
    expect(print).toHaveBeenCalledOnce();
    expect(print.mock.calls[0][0]).toContain('https://docs.google.com/document/d/hub-1/edit');
    if (json) {
      expect(JSON.parse(print.mock.calls[0][0])).toMatchObject({ type: 'native-setup', watch: { scheduled: false, code: 'scheduler-unavailable', error: expect.stringContaining('oxbell hub watch') } });
      expect(error).not.toHaveBeenCalled();
    } else {
      expect(error).toHaveBeenCalledWith(expect.stringContaining('/usr/bin/crontab'));
      expect(print.mock.calls[0][0]).not.toContain('Comment on the Projects tab');
    }
    expect(await handleNativeSetup(args, io)).toBe(0);
    expect(run).toHaveBeenCalledOnce();
    expect(creates()).toHaveLength(2);
  });

  it.each([false, true])('prints the memory schedule, or its failure with exit 1, in JSON=%s', async json => {
    const print = vi.fn();
    const error = vi.fn();
    const ensureMemory = vi.fn(async () => {});
    ensureMemory.mockRejectedValueOnce(new NativeError('scheduler-platform', 'The memory jobs need Linux or macOS system cron; they do not run on Windows.'));
    const args = json ? ['setup', '--json'] : ['setup'];
    const io = { home, dependencies: { ...dependencies, ensureWatch: async () => {}, ensureMemory }, print, error };
    expect(await handleNativeSetup(args, io)).toBe(1);
    expect(print.mock.calls[0][0]).toContain('https://docs.google.com/document/d/hub-1/edit');
    if (json) {
      expect(JSON.parse(print.mock.calls[0][0])).toMatchObject({ watch: { scheduled: true }, memory: { scheduled: false, code: 'scheduler-platform' } });
      expect(error).not.toHaveBeenCalled();
    } else {
      expect(print.mock.calls[0][0]).toContain('Comment on the Projects tab');
      expect(print.mock.calls[0][0]).not.toContain('Memory jobs scheduled');
      expect(error).toHaveBeenCalledWith(expect.stringContaining('do not run on Windows'));
    }
    expect(await handleNativeSetup(args, io)).toBe(0);
    if (json) expect(JSON.parse(print.mock.calls[1][0])).toMatchObject({ memory: { scheduled: true } });
    else expect(print.mock.calls[1][0]).toContain("Memory jobs scheduled: observe daily at 12:30, reflect, archive, then cleanup and backup on Mondays at 16:30 (this machine's time).");
    expect(error).toHaveBeenCalledTimes(json ? 0 : 1);
  });

  it('prints Cowork consent only when preparation returns a connector', async () => {
    const lines: string[] = [];
    const print = (line: string) => { lines.push(line); };
    const io = { home, print, error: print, dependencies };
    expect(await handleNativeSetup(['setup'], io)).toBe(0);
    expect(lines.join('\n')).not.toContain('Cowork');
    lines.length = 0;
    expect(await handleNativeSetup(['setup'], { ...io, dependencies: { ...dependencies, prepareCoworkPlugin: async () => ({ path: '/connectors/oxbell' }) } })).toBe(0);
    expect(lines.join('\n')).toContain('approve its requested access');
  });

  it('passes the selected engine to OldBlue and does not reset it on retry', async () => {
    const lines: string[] = [];
    const io = { home, dependencies, print: (line: string) => { lines.push(line); } };
    expect(await handleNativeSetup(['setup', '--provider', 'claude', '--json'], io)).toBe(0);
    expect(JSON.parse(lines.at(-1)!).oldblue.session).toMatchObject({ provider: 'claude' });
    expect(await handleNativeSetup(['setup', '--json'], io)).toBe(0);
    expect(JSON.parse(lines.at(-1)!).oldblue).toMatchObject({ created: false, session: { provider: 'claude' } });
    expect(run).toHaveBeenCalledOnce();
  });

  it('rejects unknown engines without authorization, Drive changes or turns', async () => {
    const authorize = vi.fn(async () => ({ ok: true as const, value: { emailAddress: ACCOUNT } }));
    expect(await handleNativeSetup(['setup', '--provider', 'unknown'], { home, dependencies: { ...dependencies, authorize }, error: () => {} })).toBe(2);
    expect(authorize).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('renews missing command grants once while retaining the selected account', async () => {
    call.mockImplementationOnce(async () => fail('not-signed-in', 'missing command grant'));
    const authorize = vi.fn(async () => ({ ok: true as const, value: { emailAddress: ACCOUNT } }));
    await setupNative({ home }, { ...dependencies, authorize });
    expect(authorize.mock.calls).toEqual([
      [{ account: undefined, credentials: undefined }],
      [{ account: ACCOUNT, credentials: undefined, force: true }],
    ]);
    expect(creates()).toHaveLength(2);
  });

  it('fills a real template through the adapter, persists OldBlue and reuses all resources on retry', async () => {
    const afterSetup = vi.fn(async () => {});
    const first = await setupNative({ home }, { ...dependencies, afterSetup });
    expect(first).toMatchObject({ account: ACCOUNT, hub: { link: 'https://docs.google.com/document/d/hub-1/edit' }, oldblue: { created: true }, pm: null });
    expect(tabs.map(t => t.tabProperties.title)).toEqual(['README', 'Post Office', 'Projects']);
    expect(tabs[2].childTabs.map(t => t.tabProperties.title)).toEqual(['template']);
    expect(tabs.slice(1).every(t => t.documentTab.body.content.some(p => p.paragraph.elements[0]?.textRun?.content.trim()))).toBe(true);
    expect(onboardingWrites()).toHaveLength(1);
    const requests = onboardingWrites()[0][2]!.requests as string[];
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0]).insertComment).toMatchObject({
      content: expect.stringMatching(/^OxBell-agent:/),
      range: { tabId: tabs[0].tabProperties.tabId, startIndex: 1, endIndex: 2 },
    });
    expect(JSON.parse(await readFile(join(home, 'google', 'owner-identity.json'), 'utf8'))).toMatchObject({
      version: 1, status: 'bound', account: ACCOUNT, hubId: HUB.id, user: OWNER_USER,
      commentId: 'onboarding-comment', postId: 'onboarding-post',
    });
    const second = await setupNative({ home }, dependencies);
    expect(second.oldblue).toMatchObject({ created: false, session: { threadId: 'oldblue-thread' } });
    expect(creates()).toHaveLength(2);
    expect(run).toHaveBeenCalledOnce();
    expect(onboardingWrites()).toHaveLength(1);
    expect(afterSetup).toHaveBeenCalledWith(first);
    expect(await readSession(home)).toMatchObject({ threadId: 'oldblue-thread' });
  });

  it('finishes the same Hub after tab filling fails, then reuses it after a provider failure', async () => {
    failUpdate = true;
    await expect(setupNative({ home }, dependencies)).rejects.toMatchObject({ code: 'no-access' });
    expect(await hubStore(home).read()).toMatchObject({ id: HUB.id, filled: false });
    expect(run).not.toHaveBeenCalled();
    failUpdate = false;
    run.mockRejectedValueOnce(new Error('private provider diagnostics'));
    await expect(setupNative({ home }, dependencies)).rejects.toThrow('private provider diagnostics');
    expect(await hubStore(home).read()).toMatchObject({ filled: true });
    await setupNative({ home }, dependencies);
    expect(creates()).toHaveLength(2);
  });

  it('recovers a lost create response into the same Hub and refuses another create when discovery is empty', async () => {
    loseCreateResponse = true;
    await expect(setupNative({ home }, dependencies)).rejects.toMatchObject({ code: 'failed' });
    hubExists = false; // An ambiguous/temporarily invisible resource is not evidence it was not created.
    await expect(setupNative({ home }, dependencies)).rejects.toMatchObject({ code: 'uncertain-create' });
    expect(creates()).toHaveLength(2);
    hubExists = true;
    await setupNative({ home }, dependencies);
    expect(await hubStore(home).read()).toMatchObject({ id: HUB.id, filled: true });
    expect(creates()).toHaveLength(2);
  });

  it('does not replace a missing saved resource or silently switch accounts', async () => {
    await setupNative({ home }, dependencies);
    const saved = await readFile(join(home, 'google', 'hub.json'), 'utf8');
    hubExists = false;
    await expect(setupNative({ home }, dependencies)).rejects.toMatchObject({ code: 'saved-resource-unavailable' });
    await expect(setupNative({ home, account: 'other@example.com' }, dependencies)).rejects.toMatchObject({ code: 'wrong-account' });
    await expect(setupNative({ home }, { ...dependencies, profile: async () => ({ ok: true, value: { emailAddress: 'other@example.com' } }) })).rejects.toMatchObject({ code: 'wrong-account' });
    expect(await readFile(join(home, 'google', 'hub.json'), 'utf8')).toBe(saved);
    expect(creates()).toHaveLength(2);
  });

  it('keeps damaged local records and unknown unfinished Docs without creating a replacement', async () => {
    await mkdir(join(home, 'google'));
    await writeFile(join(home, 'google', 'hub.json'), '{broken');
    await expect(setupNative({ home }, dependencies)).rejects.toMatchObject({ code: 'invalid-record' });
    expect(call).not.toHaveBeenCalled();
    await writeFile(join(home, 'google', 'hub.json'), JSON.stringify({ account: ACCOUNT, id: HUB.id, filled: true }));
    folderExists = hubExists = true; tabs = [tab('README', 'Existing user content')];
    await managedFolderStore(home).write({ account: ACCOUNT, id: FOLDER.id, name: FOLDER.title });
    await expect(setupNative({ home }, dependencies)).rejects.toMatchObject({ code: 'unfinished-hub' });
    expect(creates()).toHaveLength(0);
    expect(call.mock.calls.some(([, tool]) => tool === 'update_doc')).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('adopts one existing filled Hub without changing content', async () => {
    folderExists = hubExists = true;
    tabs = ['README', 'Projects', 'Global Rules'].map(title => tab(title, 'Existing user content'));
    const before = JSON.stringify(tabs);
    const result = await setupNative({ home }, dependencies);
    expect(result.hub.state).toBe('found');
    expect(result.folder.created).toBe(false);
    expect(JSON.stringify(tabs)).toBe(before);
    expect(creates()).toHaveLength(0);
    expect(call.mock.calls.some(([, tool]) => tool === 'update_doc')).toBe(false);
  });

  it('refuses duplicate folders before creating a Hub or OldBlue', async () => {
    call.mockImplementationOnce(async () => ({ ok: true, value: { files: [FOLDER, { ...FOLDER, id: 'another-folder' }] } }));
    await expect(setupNative({ home }, dependencies)).rejects.toMatchObject({ code: 'duplicate-folders' });
    expect(creates()).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
  });

  it('serializes setup without conflating its completion hook with the poller', async () => {
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const first = setupNative({ home }, { ...dependencies, afterSetup: async () => { entered(); await gate; } });
    await started;
    try { await expect(setupNative({ home }, dependencies)).rejects.toMatchObject({ code: 'busy' }); }
    finally { release(); await first; }
    expect(creates()).toHaveLength(2);
  });

  it('prints the actual Hub link, parses help without IO, and sanitizes unexpected failures', async () => {
    const lines: string[] = [];
    const io = { home, dependencies, print: (line: string) => { lines.push(line); }, error: (line: string) => { lines.push(line); } };
    expect(await handleNativeSetup(['setup', '--help'], io)).toBe(0);
    expect(call).not.toHaveBeenCalled();
    expect(await handleNativeSetup(['setup', '--account', ACCOUNT, '--json'], io)).toBe(0);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ type: 'native-setup', hub: { link: 'https://docs.google.com/document/d/hub-1/edit' } });
    expect(await handleNativeSetup(['setup', '--json'], { ...io, dependencies: { ...dependencies, afterSetup: async () => { throw new Error('private data'); } } })).toBe(1);
    expect(lines.at(-1)).not.toContain('private data');
    expect(await handleNativeSetup(['setup', '--unknown', '--json'], io)).toBe(2);
    expect(await handleNativeSetup(['setup', '--account', ACCOUNT, '--account', ACCOUNT], io)).toBe(2);
  });
});

describe('the engine bare setup picks for a new OldBlue', () => {
  // A PATH with stand-in programs for the given engines, found the way setup looks.
  async function onPath(...tools: string[]): Promise<() => ReturnType<typeof installedNativeProvider>> {
    const folder = await mkdtemp(join(home, 'bin-'));
    for (const tool of tools) {
      const file = join(folder, process.platform === 'win32' ? `${tool}.exe` : tool);
      await writeFile(file, '#!/bin/sh\nexit 0\n');
      await chmod(file, 0o755);
    }
    return () => installedNativeProvider({ PATH: [folder, join(home, 'missing')].join(delimiter) });
  }
  const setup = (args: string[], extra: Partial<NativeSetupDependencies>, lines: string[]) =>
    handleNativeSetup(['setup', ...args], { home, dependencies: { ...dependencies, ...extra },
      print: line => { lines.push(line); }, error: line => { lines.push(line); } });

  it('creates a Claude Code OldBlue when only Claude Code is installed, then reuses it', async () => {
    const installedProvider = vi.fn(await onPath('claude'));
    const lines: string[] = [];
    expect(await setup(['--json'], { installedProvider }, lines)).toBe(0);
    expect(JSON.parse(lines.at(-1)!).oldblue).toMatchObject({ created: true, session: { provider: 'claude' } });
    expect(await readSession(home)).toMatchObject({ role: 'oldblue', provider: 'claude', threadId: 'oldblue-thread' });
    expect(await setup(['--json'], { installedProvider }, lines)).toBe(0);
    expect(JSON.parse(lines.at(-1)!).oldblue).toMatchObject({ created: false, session: { provider: 'claude' } });
    expect(installedProvider).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledOnce();
  });

  it.each([['codex'], ['codex', 'claude']])('keeps Codex as before when Codex is installed (%j)', async (...tools) => {
    const lines: string[] = [];
    expect(await setup(['--json'], { installedProvider: await onPath(...tools) }, lines)).toBe(0);
    expect(JSON.parse(lines.at(-1)!).oldblue).toMatchObject({ created: true, session: { provider: 'codex' } });
  });

  it('stops before any Google step when neither engine is installed, naming --provider claude', async () => {
    const authorize = vi.fn(async () => ({ ok: true as const, value: { emailAddress: ACCOUNT } }));
    const ensureWatch = vi.fn(async () => {});
    const lines: string[] = [];
    expect(await setup([], { authorize, ensureWatch, installedProvider: await onPath() }, lines)).toBe(1);
    expect(lines.join('\n')).toMatch(/Neither Codex nor Claude Code[\s\S]*--provider codex or --provider claude/);
    expect(authorize).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(ensureWatch).not.toHaveBeenCalled();
    expect(await readSession(home)).toBeUndefined();
  });

  it('looks at the real PATH when nothing is injected, and stops there before Google', async () => {
    // The plain CLI passes no dependencies. Nothing on this PATH, so a regression
    // would reach Google's CLI or npm and fail on them instead of this stop.
    vi.stubEnv('PATH', await mkdtemp(join(home, 'empty-path-')));
    const lines: string[] = [];
    try {
      expect(await handleNativeSetup(['setup', '--json'], { home, print: line => { lines.push(line); }, error: line => { lines.push(line); } })).toBe(1);
    } finally { vi.unstubAllEnvs(); }
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ code: 'provider-unavailable', error: expect.stringContaining('--provider claude') });
    expect(await readSession(home)).toBeUndefined();
  });

  it('never looks when --provider is given or an OldBlue is saved', async () => {
    const installedProvider = vi.fn(await onPath());
    const lines: string[] = [];
    expect(await setup(['--provider', 'claude', '--json'], { installedProvider }, lines)).toBe(0);
    expect(await setup(['--json'], { installedProvider }, lines)).toBe(0);
    expect(JSON.parse(lines.at(-1)!).oldblue).toMatchObject({ created: false, session: { provider: 'claude' } });
    expect(installedProvider).not.toHaveBeenCalled();
  });
});
