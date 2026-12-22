import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { ensureHub, hubLink, hubQuery, HubRecordError, hubStore, readHub } from '../../dist/google/hub.js';
import { HUB_LAYOUT } from '../../dist/google/hubTemplate.js';
import { hubPageRequests } from '../../dist/google/hubRender.js';
import { OWNER, PROFILE, cleanup, fakeGwscli, temporaryDirectory } from './testing/fake.mjs';

after(cleanup);

const DOC = 'application/vnd.google-apps.document';
const HUB = { id: 'HUB1', title: 'OxBell Hub', mimeType: DOC, parentId: 'FOLDER', trashed: false };
const SEARCH = ['drive', 'search_files', `--query=${hubQuery('FOLDER')}`, '--excludeContentSnippets'];
const CREATE = ['drive', 'create_file', '--title=OxBell Hub', '--parentId=FOLDER', '--contentMimeType=application/vnd.google-apps.document'];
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
let revision = 0;
const doc = (...tabs) => ({ stdout: { content: { documentId: 'HUB1', revisionId: `fixture-revision-${revision++}`, tabs } } });
const ids = { README: 't.0', 'Post Office': 't.o', Projects: 't.p', template: 't.t' };
const filled = page => {
  let at = 1;
  const blocks = page.lines.map(line => {
    const block = line.text === '{{OWNER}}' ? ownerChip(at) : paragraph(at, line.text + '\n');
    at += line.text === '{{OWNER}}' ? 2 : line.text.length + 1;
    return block;
  });
  return tab(ids[page.title], page.title, ...blocks);
};
const rootPages = HUB_LAYOUT.filter(page => !page.parent);
const empty = page => tab(ids[page.title], page.title, paragraph(1, '\n'));
const hierarchy = fill => rootPages.map(page => ({ ...fill(page), childTabs: HUB_LAYOUT.filter(child => child.parent === page.title).map(fill) }));
const IMPORTED = doc(tab('t.0', 'Onglet 1', paragraph(1, '\n')));
const RENAMED = doc(empty(HUB_LAYOUT[0]));
const ROOTS = doc(...rootPages.map(empty));
const TABBED = doc(...hierarchy(empty));
const COMPLETE = doc(...hierarchy(filled));
const RENAME = [{ updateDocumentTabProperties: { tabProperties: { tabId: 't.0', title: 'README' }, fields: 'title' } }];
const TABS_REQUESTS = [
  { addDocumentTab: { tabProperties: { title: 'Post Office', index: 1 } } },
  { addDocumentTab: { tabProperties: { title: 'Projects', index: 2 } } },
];
const CHILD_REQUESTS = [{ addDocumentTab: { tabProperties: { title: 'template', index: 0, parentTabId: 't.p' } } }];
const update = (requests, snapshot = TABBED) => ['docs', 'update_doc', '--documentId=HUB1', ...requests.map(request => `--requests=${JSON.stringify(request)}`), `--writeControl=${JSON.stringify({ requiredRevisionId: snapshot.stdout.content.revisionId })}`];
const ownerAt = 1 + HUB_LAYOUT[0].lines.slice(0, HUB_LAYOUT[0].lines.findIndex(line => line.text === '{{OWNER}}')).reduce((n, line) => n + line.text.length + 1, 0);
const pageRequests = page => [
  ...hubPageRequests(page.lines, ids[page.title]),
  ...(page.title === 'README' ? [
    { deleteContentRange: { range: { startIndex: ownerAt, endIndex: ownerAt + 9, tabId: 't.0' } } },
    { insertPerson: { personProperties: { email: OWNER }, location: { index: ownerAt, tabId: 't.0' } } },
  ] : []),
];
const CONTENT = update(HUB_LAYOUT.flatMap(pageRequests));
const COPY = { 'drive search_files': { stdout: { files: [] } }, 'drive create_file': { stdout: HUB },
  'docs read_doc': [IMPORTED, RENAMED, ROOTS, TABBED, COMPLETE], 'docs update_doc': { stdout: { replies: [] } } };

function home() {
  const directory = temporaryDirectory();
  return { directory, store: hubStore(directory), record: join(directory, 'google', 'hub.json') };
}
const recorded = (path) => JSON.parse(readFileSync(path, 'utf8'));
const created = (state = 'created', extra = {}) => ({ ok: true, value: { id: 'HUB1', link: hubLink('HUB1'), state, ...extra } });

describe('the Hub template', () => {
  it('ships the native hierarchy with the exact README parser heading and an unbound owner', () => {
    assert.deepEqual(HUB_LAYOUT.map(({ title, parent }) => ({ title, parent })), [
      { title: 'README', parent: undefined }, { title: 'Post Office', parent: undefined },
      { title: 'Projects', parent: undefined }, { title: 'template', parent: 'Projects' },
    ]);
    assert.equal(HUB_LAYOUT[0].lines.filter(line => line.text === '{{OWNER}}').length, 1);
    assert.ok(HUB_LAYOUT[0].lines.some(line => line.text === 'Who may trigger agents'));
    assert.ok(HUB_LAYOUT[2].lines.some(line => line.text === 'Global Rules'));
    assert.ok(HUB_LAYOUT[3].lines.some(line => line.text.includes('PM Doc')));
  });

  it('renders the shipped paragraph styles, text styles and spans at their final UTF-16 indices', () => {
    for (const page of HUB_LAYOUT) {
      const requests = hubPageRequests(page.lines, 't.page');
      assert.deepEqual(requests[0].insertText.location, { index: 1, tabId: 't.page' });
      assert.equal(requests[0].insertText.text, page.lines.map(line => '\t'.repeat(line.depth ?? 0) + line.text).join('\n'));
      let at = 1;
      const expected = [];
      for (const line of page.lines) {
        const range = { startIndex: at, endIndex: at + line.text.length + 1, tabId: 't.page' };
        if (line.paragraphStyle && Object.keys(line.paragraphStyle).length) expected.push({ updateParagraphStyle: { range, paragraphStyle: line.paragraphStyle, fields: Object.keys(line.paragraphStyle).join(',') } });
        if (line.textStyle && Object.keys(line.textStyle).length) expected.push({ updateTextStyle: { range, textStyle: line.textStyle, fields: Object.keys(line.textStyle).join(',') } });
        for (const span of line.spans ?? []) if (Object.keys(span.textStyle).length) expected.push({ updateTextStyle: { range: { startIndex: at + span.start, endIndex: at + span.end, tabId: 't.page' }, textStyle: span.textStyle, fields: Object.keys(span.textStyle).join(',') } });
        at += line.text.length + 1;
      }
      assert.deepEqual(requests.filter(request => request.updateParagraphStyle || request.updateTextStyle), expected);
    }
  });

  it('keeps links and nested bullet ranges and refuses ambiguous paragraph text', () => {
    const lines = [
      { text: 'Parent', depth: 0, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE' },
      { text: 'Child 🌱 link', depth: 1, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE', spans: [{ start: 9, end: 13, textStyle: { link: { url: 'https://example.com/guide' } } }] },
    ];
    const requests = hubPageRequests(lines, 't.1');
    assert.equal(requests[0].insertText.text, 'Parent\n\tChild 🌱 link');
    assert.deepEqual(requests[1], { createParagraphBullets: { range: { startIndex: 1, endIndex: 23, tabId: 't.1' }, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE' } });
    assert.deepEqual(requests[2].updateTextStyle, { range: { startIndex: 17, endIndex: 21, tabId: 't.1' }, textStyle: { link: { url: 'https://example.com/guide' } }, fields: 'link' });
    for (const text of ['two\nlines', '\timplicit depth']) assert.throws(() => hubPageRequests([{ text, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE' }], 't.1'));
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
  it('copies the template once into the OxBell folder and records it; a second run keeps it', async () => {
    const { store, record } = home();
    const first = fakeGwscli(COPY);
    assert.deepEqual(await ensureHub(first.gwscli, 'FOLDER', store), created());
    assert.deepEqual(first.calls(), [PROFILE, SEARCH, CREATE, PROFILE, READ, update(RENAME, IMPORTED), READ, update(TABS_REQUESTS, RENAMED), READ, update(CHILD_REQUESTS, ROOTS), READ, CONTENT, READ]);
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
    assert.match(stopped.error.message, /^The OxBell Hub https:\/\/docs\.google\.com\/document\/d\/HUB1\/edit is copied, but its tabs are not all filled in: /);
    assert.match(stopped.error.hint, /gwscli auth login .*"docs update_doc".* Then run oxbell hub ensure: it finishes this Hub and makes no second one\.$/);
    assert.deepEqual(recorded(record), { account: OWNER, id: 'HUB1', filled: false });

    const second = fakeGwscli({ ...COPY, 'drive get_file_metadata': { stdout: HUB } });
    assert.deepEqual(await ensureHub(second.gwscli, 'FOLDER', store), created('completed'));
    assert.deepEqual(second.calls(), [PROFILE, METADATA, PROFILE, READ, update(RENAME, IMPORTED), READ, update(TABS_REQUESTS, RENAMED), READ, update(CHILD_REQUESTS, ROOTS), READ, CONTENT, READ]);
    assert.deepEqual(recorded(record), { account: OWNER, id: 'HUB1', filled: true });
  });

  it('fills only what an earlier run left empty and binds the verified email without requiring a name', async () => {
    const { store } = home();
    await store.write({ account: OWNER, id: 'HUB1', filled: false });
    const half = doc(...hierarchy(page => page.title === 'Projects' ? filled(page) : empty(page)));
    const { gwscli, calls } = fakeGwscli({ 'drive get_file_metadata': { stdout: HUB }, 'docs read_doc': [half, COMPLETE], 'docs update_doc': { stdout: {} },
      'people get_user_profile': { stdout: { emailAddress: OWNER } } });
    assert.deepEqual(await ensureHub(gwscli, 'FOLDER', store), created('completed'));
    assert.deepEqual(calls(), [PROFILE, METADATA, PROFILE, READ, update(HUB_LAYOUT.filter(page => page.title !== 'Projects').flatMap(pageRequests), half), READ]);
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
    assert.match(result.error.message, /holds 2 Google Docs named OxBell Hub \(HUB1, HUB2\)/);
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
      assert.match(result.error.message, /^OxBell could not read its Hub record: /);
      assert.equal(result.error.hint, `Fix or delete ${record}, then run oxbell hub ensure: it finds the OxBell Hub Doc in the OxBell Drive folder again, and copies the template only when there is none.`);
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
      'docs read_doc': [IMPORTED, RENAMED, ROOTS, TABBED, COMPLETE].map(({ stdout }) => ({ stdout: { content: { ...stdout.content, documentId: 'HUB2' } } })) });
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
    assert.match(result.error.message, /kept the Hub template as text\/markdown .*OxBell moved that file to the trash/);
    assert.deepEqual(plain.calls(), [PROFILE, SEARCH, CREATE, ['drive', 'trash_file', '--fileId=HUB1']]);
    assert.equal(existsSync(fresh.record), false);
  });
});
