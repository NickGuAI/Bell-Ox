import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { ensureHub, hubLink, hubQuery, HubRecordError, hubStore, markdownRequests, parseMarkdown, readHub } from '../../dist/google/hub.js';
import { HUB_TABS } from '../../dist/google/hubTemplate.js';
import { OWNER, PROFILE, cleanup, fakeGwscli, temporaryDirectory } from './testing/fake.mjs';

after(cleanup);

const DOC = 'application/vnd.google-apps.document';
const HUB = { id: 'HUB1', title: 'BellOx Hub', mimeType: DOC, parentId: 'FOLDER', trashed: false };
const SEARCH = ['drive', 'search_files', `--query=${hubQuery('FOLDER')}`, '--excludeContentSnippets'];
const CREATE = ['drive', 'create_file', '--title=BellOx Hub', '--parentId=FOLDER', `--textContent=${HUB_TABS[0].markdown}`, '--contentMimeType=text/markdown'];
const METADATA = ['drive', 'get_file_metadata', '--fileId=HUB1', '--excludeContentSnippets'];
const READ = ['docs', 'read_doc', '--documentId=HUB1'];

// Docs API JSON as read_doc returns it: a section break, then paragraphs with their start index.
const paragraph = (startIndex, content) => ({ startIndex, paragraph: { elements: [{ startIndex, textRun: { content } }] } });
// Google resolves the name on reads; insertPerson accepts only the email.
const ownerChip = (startIndex) => ({ startIndex, endIndex: startIndex + 2, paragraph: { bullet: { listId: 'kix.list' }, elements: [
  { startIndex, endIndex: startIndex + 1, person: { personProperties: { email: OWNER, name: 'Owner' } } },
  { startIndex: startIndex + 1, endIndex: startIndex + 2, textRun: { content: '\n' } },
] } });
const tab = (tabId, title, ...blocks) => ({ tabProperties: { tabId, title }, documentTab: { body: { content: [{ sectionBreak: {} }, ...blocks] } } });
const doc = (...tabs) => ({ stdout: { content: { documentId: 'HUB1', tabs } } });
// What Drive's Markdown import makes of the README: one tab, with the placeholder at index 35.
const IMPORTED = doc(tab('t.0', 'Tab 1', paragraph(1, 'BellOx Hub\n'), paragraph(12, 'Who may trigger agents\n'), paragraph(35, '{{OWNER}}\n')));
const TABBED = doc(tab('t.0', 'README', paragraph(1, 'BellOx Hub\n'), paragraph(12, 'Who may trigger agents\n'), ownerChip(35)), tab('t.p', 'Projects', paragraph(1, '\n')), tab('t.g', 'Global Rules', paragraph(1, '\n')));
const TABS_REQUESTS = [
  { updateDocumentTabProperties: { tabProperties: { tabId: 't.0', title: 'README' }, fields: 'title' } },
  { addDocumentTab: { tabProperties: { title: 'Projects', index: 1 } } },
  { addDocumentTab: { tabProperties: { title: 'Global Rules', index: 2 } } },
  { deleteContentRange: { range: { startIndex: 35, endIndex: 44, tabId: 't.0' } } },
  { insertPerson: { personProperties: { email: OWNER }, location: { index: 35, tabId: 't.0' } } },
];
const update = (requests) => ['docs', 'update_doc', '--documentId=HUB1', ...requests.map((request) => `--requests=${JSON.stringify(request)}`)];
const CONTENT = update([...markdownRequests(HUB_TABS[1].markdown, 't.p'), ...markdownRequests(HUB_TABS[2].markdown, 't.g')]);
const COPY = { 'drive search_files': { stdout: { files: [] } }, 'drive create_file': { stdout: HUB }, 'docs read_doc': [IMPORTED, TABBED], 'docs update_doc': { stdout: { replies: [] } } };

function home() {
  const directory = temporaryDirectory();
  return { directory, store: hubStore(directory), record: join(directory, 'google', 'hub.json') };
}
const recorded = (path) => JSON.parse(readFileSync(path, 'utf8'));
const created = (state = 'created', extra = {}) => ({ ok: true, value: { id: 'HUB1', link: hubLink('HUB1'), state, ...extra } });

describe('the Hub template', () => {
  it('is hub/template, tab for tab, with README named as the comment watcher reads it', () => {
    for (const { file, markdown } of HUB_TABS) {
      assert.equal(markdown, readFileSync(new URL(`../../../../hub/template/${file}`, import.meta.url), 'utf8'), `hub/template/${file} and hubTemplate.ts differ`);
    }
    assert.deepEqual(HUB_TABS.map(({ title }) => title), ['README', 'Projects', 'Global Rules']);
    for (const { title, markdown } of HUB_TABS.slice(1)) assert.equal(parseMarkdown(markdown)[0].text, title);
    assert.ok(HUB_TABS[0].markdown.includes('- {{OWNER}}\n'));
    assert.ok(HUB_TABS[0].markdown.includes('`<Project>-PM-agent: `'));
    assert.ok(HUB_TABS[2].markdown.includes('Every agent comment and reply in the Hub starts with'));
  });

  it('becomes Docs requests that keep its headings, lists and inline code, as text without Markdown marks', () => {
    // Each style request's range, read back from the text the tab receives at index 1.
    const written = (index, tabId) => {
      const [insert, ...styles] = markdownRequests(HUB_TABS[index].markdown, tabId);
      const { text, location } = insert.insertText;
      assert.deepEqual(location, { index: 1, tabId });
      assert.ok(!/^(#|- |\d+\. )|`/m.test(text), text);
      const slice = (range) => {
        assert.equal(range.tabId, tabId);
        return text.slice(range.startIndex - 1, range.endIndex - 1);
      };
      const of = (kind, read) => styles.filter((request) => request[kind]).map((request) => read(request[kind]));
      return {
        headings: of('updateParagraphStyle', ({ range, paragraphStyle }) => [slice(range), paragraphStyle.namedStyleType]),
        code: of('updateTextStyle', ({ range, textStyle }) => [slice(range), textStyle]),
        lists: of('createParagraphBullets', ({ range, bulletPreset }) => [slice(range).split('\n'), bulletPreset]),
      };
    };
    const mono = { weightedFontFamily: { fontFamily: 'Roboto Mono' } };
    const projects = written(1, 't.p');
    assert.deepEqual(projects.headings, [['Projects', 'HEADING_1'], ['Projects', 'HEADING_3'], ['Inbox', 'HEADING_3'], ['Message to post', 'HEADING_3']]);
    assert.deepEqual(projects.code, []);
    assert.deepEqual(projects.lists, Array(3).fill([['None.'], 'BULLET_DISC_CIRCLE_SQUARE']));

    const rules = written(2, 't.g');
    assert.deepEqual(rules.headings, [['Global Rules', 'HEADING_1'], ['Rules', 'HEADING_3'], ['Your rules', 'HEADING_3']]);
    assert.deepEqual(rules.code, [['bellox credentials run', mono], ['<role-name>-agent: ', mono], ['OldBlue-agent: ', mono]]);
    const [[numbered, preset], bullets] = rules.lists;
    assert.equal(preset, 'NUMBERED_DECIMAL_ALPHA_ROMAN');
    assert.equal(numbered.length, 9);
    assert.match(numbered[0], /^Nothing leaves without your yes\./);
    assert.match(numbered[7], /^Plain words and short lines\./);
    assert.match(numbered[8], /^Every agent comment and reply in the Hub starts with <role-name>-agent: /);
    assert.deepEqual(bullets, [['None.'], 'BULLET_DISC_CIRCLE_SQUARE']);
  });

  it('keeps links, and refuses what its requests would get wrong', () => {
    const [insert, link] = markdownRequests('See [the guide](https://example.com/guide).', 't.1');
    assert.equal(insert.insertText.text, 'See the guide.');
    assert.deepEqual(link.updateTextStyle, { range: { startIndex: 5, endIndex: 14, tabId: 't.1' }, textStyle: { link: { url: 'https://example.com/guide' } }, fields: 'link' });
    for (const markdown of ['| a | b |', '```text', '  - nested', '> quoted', 'Some **bold** text', 'An `open code span']) {
      assert.throws(() => parseMarkdown(markdown), /The Hub cannot hold this Markdown/, markdown);
    }
  });
});

describe('readHub', () => {
  it('reads the record that ensureHub writes: nothing before the first copy, then the account, ID and fill state', async () => {
    const { directory, store } = home();
    assert.equal(await readHub(directory), undefined);
    await store.write({ account: OWNER, id: 'HUB1', filled: false });
    assert.deepEqual(await readHub(directory), { account: OWNER, id: 'HUB1', filled: false });
  });
});

describe('ensureHub', () => {
  it('copies the template once into the BellOx folder and records it; a second run keeps it', async () => {
    const { store, record } = home();
    const first = fakeGwscli(COPY);
    assert.deepEqual(await ensureHub(first.gwscli, 'FOLDER', store), created());
    assert.deepEqual(first.calls(), [PROFILE, SEARCH, CREATE, READ, PROFILE, update(TABS_REQUESTS), READ, CONTENT]);
    assert.deepEqual(recorded(record), { account: OWNER, id: 'HUB1', filled: true });
    if (process.platform !== 'win32') assert.equal(statSync(record).mode & 0o777, 0o600);

    const second = fakeGwscli({ 'drive get_file_metadata': { stdout: HUB } });
    assert.deepEqual(await ensureHub(second.gwscli, 'FOLDER', store), created('kept'));
    assert.deepEqual(second.calls(), [PROFILE, METADATA]);
  });

  it('finishes a copy whose tabs were not filled in, and makes no second copy', async () => {
    const { store, record } = home();
    const signedOut = { stderr: 'Error: failed to obtain token source: no valid cached token found. Run `gwscli auth login "docs update_doc"` before rerunning this command', code: 1 };
    const first = fakeGwscli({ ...COPY, 'docs update_doc': signedOut });
    const stopped = await ensureHub(first.gwscli, 'FOLDER', store);
    assert.equal(stopped.ok, false);
    assert.equal(stopped.error.kind, 'not-signed-in');
    assert.match(stopped.error.message, /^The BellOx Hub https:\/\/docs\.google\.com\/document\/d\/HUB1\/edit is copied, but its tabs are not all filled in: /);
    assert.match(stopped.error.hint, /gwscli auth login .*"docs update_doc".* Then run bellox hub ensure: it finishes this Hub and makes no second one\.$/);
    assert.deepEqual(recorded(record), { account: OWNER, id: 'HUB1', filled: false });

    const second = fakeGwscli({ ...COPY, 'drive get_file_metadata': { stdout: HUB } });
    assert.deepEqual(await ensureHub(second.gwscli, 'FOLDER', store), created('completed'));
    assert.deepEqual(second.calls(), [PROFILE, METADATA, READ, PROFILE, update(TABS_REQUESTS), READ, CONTENT]);
    assert.deepEqual(recorded(record), { account: OWNER, id: 'HUB1', filled: true });
  });

  it('fills only what an earlier run left empty and inserts the owner by email when the profile has no name', async () => {
    const { store } = home();
    await store.write({ account: OWNER, id: 'HUB1', filled: false });
    const half = doc(tab('t.0', 'README', paragraph(1, '{{OWNER}}\n')), tab('t.p', 'Projects', paragraph(1, 'Projects\n')), tab('t.g', 'Global Rules', paragraph(1, '\n')));
    const resolved = doc(tab('t.0', 'README', ownerChip(1)), tab('t.p', 'Projects', paragraph(1, 'Projects\n')), tab('t.g', 'Global Rules', paragraph(1, '\n')));
    const { gwscli, calls } = fakeGwscli({ 'drive get_file_metadata': { stdout: HUB }, 'docs read_doc': [half, resolved], 'docs update_doc': { stdout: {} },
      'people get_user_profile': { stdout: { emailAddress: OWNER } } });
    assert.deepEqual(await ensureHub(gwscli, 'FOLDER', store), created('completed'));
    assert.deepEqual(calls(), [PROFILE, METADATA, READ, PROFILE, update([
      { deleteContentRange: { range: { startIndex: 1, endIndex: 10, tabId: 't.0' } } },
      { insertPerson: { personProperties: { email: OWNER }, location: { index: 1, tabId: 't.0' } } },
    ]), READ, update(markdownRequests(HUB_TABS[2].markdown, 't.g'))]);
  });

  it('records a Hub already in the folder and changes nothing in it', async () => {
    const { store, record } = home();
    const { gwscli, calls } = fakeGwscli({ 'drive search_files': { stdout: { files: [HUB] } } });
    assert.deepEqual(await ensureHub(gwscli, 'FOLDER', store), created('found'));
    assert.deepEqual(calls(), [PROFILE, SEARCH]);
    assert.deepEqual(recorded(record), { account: OWNER, id: 'HUB1', filled: true });
  });

  it('lists two Hubs in the folder and picks neither', async () => {
    const { store, record } = home();
    const { gwscli, calls } = fakeGwscli({ 'drive search_files': { stdout: { files: [HUB, { ...HUB, id: 'HUB2' }] } } });
    const result = await ensureHub(gwscli, 'FOLDER', store);
    assert.equal(result.error.kind, 'duplicate-hubs');
    assert.match(result.error.message, /holds 2 Google Docs named BellOx Hub \(HUB1, HUB2\)/);
    assert.deepEqual(calls(), [PROFILE, SEARCH]);
    assert.equal(existsSync(record), false);
  });

  it('fails clearly on a damaged record, leaves it in place and copies nothing', async () => {
    for (const text of ['{"account": "owner@example.com"', JSON.stringify({ account: OWNER, id: 'HUB1' }), JSON.stringify({ account: OWNER, id: '../x', filled: true })]) {
      const { directory, store, record } = home();
      await mkdir(join(directory, 'google'));
      await writeFile(record, text);
      const { gwscli, calls } = fakeGwscli(COPY);
      const result = await ensureHub(gwscli, 'FOLDER', store);
      assert.equal(result.error.kind, 'damaged-record');
      assert.match(result.error.message, /^BellOx could not read its Hub record: /);
      assert.equal(result.error.hint, `Fix or delete ${record}, then run bellox hub ensure: it finds the BellOx Hub Doc in the BellOx Drive folder again, and copies the template only when there is none.`);
      await assert.rejects(readHub(directory), (error) => error instanceof HubRecordError && error.kind === 'damaged-record' && error.hint === result.error.hint);
      assert.equal(await readFile(record, 'utf8'), text);
      assert.deepEqual(calls(), []);
    }
  });

  it('keeps a Hub in the trash, and copies a new one only once the old one is deleted for good', async () => {
    const { store, record } = home();
    await store.write({ account: OWNER, id: 'HUB1', filled: true });
    const trashed = fakeGwscli({ 'drive get_file_metadata': { stdout: { ...HUB, trashed: true } } });
    const result = await ensureHub(trashed.gwscli, 'FOLDER', store);
    assert.equal(result.error.kind, 'hub-in-trash');
    assert.match(result.error.hint, /^Restore it from the trash/);
    assert.deepEqual(trashed.calls(), [PROFILE, METADATA]);

    const gone = fakeGwscli({ ...COPY, 'drive get_file_metadata': { stderr: 'Error: NOT_FOUND: File not found: HUB1.', code: 1 }, 'drive create_file': { stdout: { ...HUB, id: 'HUB2' } },
      'docs read_doc': [IMPORTED, TABBED].map(({ stdout }) => ({ stdout: { content: { ...stdout.content, documentId: 'HUB2' } } })) });
    const replaced = await ensureHub(gone.gwscli, 'FOLDER', store);
    assert.deepEqual(replaced, { ok: true, value: { id: 'HUB2', link: hubLink('HUB2'), state: 'created', replaced: 'HUB1' } });
    assert.deepEqual(recorded(record), { account: OWNER, id: 'HUB2', filled: true });
    assert.equal(gone.calls().filter(([, tool]) => tool === 'create_file').length, 1);
  });

  it('keeps the record when the recorded Hub cannot be checked, and trashes a template Drive did not convert', async () => {
    const { store, record } = home();
    await store.write({ account: OWNER, id: 'HUB1', filled: true });
    const denied = fakeGwscli({ 'drive get_file_metadata': { stderr: 'Error: PERMISSION_DENIED: Access denied.', code: 1 } });
    assert.equal((await ensureHub(denied.gwscli, 'FOLDER', store)).error.kind, 'no-access');
    assert.deepEqual(denied.calls(), [PROFILE, METADATA]);
    assert.deepEqual(recorded(record), { account: OWNER, id: 'HUB1', filled: true });

    const fresh = home();
    const plain = fakeGwscli({ ...COPY, 'drive create_file': { stdout: { ...HUB, mimeType: 'text/markdown' } }, 'drive trash_file': { stdout: '' } });
    const result = await ensureHub(plain.gwscli, 'FOLDER', fresh.store);
    assert.equal(result.error.kind, 'failed');
    assert.match(result.error.message, /kept the Hub template as text\/markdown .*BellOx moved that file to the trash/);
    assert.deepEqual(plain.calls(), [PROFILE, SEARCH, CREATE, ['drive', 'trash_file', '--fileId=HUB1']]);
    assert.equal(existsSync(fresh.record), false);
  });
});
