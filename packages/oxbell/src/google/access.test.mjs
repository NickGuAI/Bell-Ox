import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { accessSyncPath, allowedAuthors, planAccessSync, readAllowedAuthors, readmeMentions, syncAllowedAuthors } from '../../dist/google/access.js';
import { hubStore } from '../../dist/google/hub.js';
import { OWNER, PROFILE, cleanup, fakeGwscli, temporaryDirectory } from './testing/fake.mjs';

after(cleanup);

// Docs API JSON as read_doc returns it.
const run = (content, extra = {}) => ({ textRun: { content, ...extra } });
const chip = (name, email, extra = {}) => ({ person: { personProperties: { ...(name === undefined ? {} : { name }), email }, ...extra } });
const para = (elements, { bullet = false, style, end } = {}) => ({
  ...(end ? { endIndex: end } : {}),
  paragraph: { elements, ...(bullet ? { bullet: { listId: 'kix.list' } } : {}), ...(style ? { paragraphStyle: { namedStyleType: style } } : {}) },
});
const heading = (text, style = 'HEADING_2', end) => para([run(`${text}\n`)], { style, end });
const line = (name) => para([run(`${name}\n`)], { bullet: true });
const tab = (title, content, extra = {}) => ({ tabProperties: { tabId: `t.${title.toLowerCase().replace(/\W/g, '')}`, title }, documentTab: { body: { content: [{ sectionBreak: {} }, ...content] } }, ...extra });
const doc = (...tabs) => ({ documentId: 'HUB1', tabs });
const LIST = 'Who may trigger agents';

// Each case: a Hub document and the owner's display name, as the watcher receives them.
const cases = {
  'the copied template: one mention of the owner': [doc(tab('README', [heading('OxBell Hub', 'HEADING_1'), heading(LIST), para([run('Only the people on this list can give work by comment.\n')]),
    para([chip('Owner', OWNER), run('\n')], { bullet: true }), para([run('Pending suggestions do not add names.\n')]), heading('Tabs')])), 'Owner'],
  'the placeholder stands for the owner': [doc(tab('README', [heading(LIST), line('{{OWNER}}')])), 'Owner'],
  'Markdown bullets typed as text': [doc(tab('README', [heading(LIST), para([run('- Ada Lovelace\n')]), para([run('* Bob\n')])])), 'Owner'],
  'mentions on one line with separators': [doc(tab('README', [heading(LIST), para([chip('Ada', 'ada@example.com'), run(', '), chip('Bob', 'bob@example.com'), run('\n')])])), 'Owner'],
  'a mention inside a sentence does not count': [doc(tab('README', [heading(LIST), para([run('Ask '), chip('Carol', 'carol@example.com'), run(' first\n')])])), 'Owner'],
  'pending suggestions do not count': [doc(tab('README', [heading(LIST), para([chip('Dave', 'dave@example.com', { suggestedInsertionIds: ['s1'] }), run('\n')], { bullet: true }),
    para([run('Eve\n', { suggestedInsertionIds: ['s2'] })], { bullet: true }), line('Fay')])), 'Owner'],
  'the next heading ends the list': [doc(tab('README', [heading(LIST), line('Ada'), heading('Tabs'), line('Zed')])), 'Owner'],
  'a Markdown heading typed as text ends the list': [doc(tab('README', [heading(LIST), line('Ada'), para([run('## Tabs\n')]), line('Zed')])), 'Owner'],
  'the list heading typed as Markdown text': [doc(tab('README', [para([run('## Who may trigger agents\n')]), line('Ada')])), 'Owner'],
  'no README tab: only the owner': [doc(tab('Projects', [heading(LIST), line('Ada')])), 'Owner'],
  'no list in the README: only the owner': [doc(tab('README', [heading('Tabs'), line('Ada')])), 'Owner'],
  'an empty list: nobody': [doc(tab('README', [heading(LIST), heading('Tabs')])), 'Owner'],
  'two README tabs': [doc(tab('README', [heading(LIST), line('Ada')]), tab('README', [])), 'Owner'],
  'two lists': [doc(tab('README', [heading(LIST), line('Ada'), heading(LIST), line('Bob')])), 'Owner'],
  'the README as a child tab, its title padded': [doc(tab('Hub', [], { childTabs: [tab(' README ', [heading(LIST), line('Ada')])] })), 'Owner'],
  'a blank owner name': [doc(tab('README', [heading(LIST), line('Ada')])), '  '],
  'the owner name is trimmed': [doc(tab('README', [heading(LIST), line('{{OWNER}}')])), '  Owner  '],
};

/**
 * The former Python comment watcher accepted display names listed under
 * "Who may trigger agents". Names are not identities: none of these README
 * forms grants a guest or disables the authenticated owner. Only native chips
 * on the single owner-bearing grant line can name guests.
 */
const CURRENT_ANSWERS = {
  'the copied template: one mention of the owner': ['Owner'],
  'the placeholder stands for the owner': ['Owner'],
  'Markdown bullets typed as text': ['Owner'],
  'mentions on one line with separators': ['Owner'],
  'a mention inside a sentence does not count': ['Owner'],
  'pending suggestions do not count': ['Owner'],
  'the next heading ends the list': ['Owner'],
  'a Markdown heading typed as text ends the list': ['Owner'],
  'the list heading typed as Markdown text': ['Owner'],
  'no README tab: only the owner': ['Owner'],
  'no list in the README: only the owner': ['Owner'],
  'an empty list: nobody': ['Owner'],
  'two README tabs': ['Owner'],
  'two lists': ['Owner'],
  'the README as a child tab, its title padded': ['Owner'],
  'a blank owner name': [OWNER],
  'the owner name is trimmed': ['Owner'],
};

describe('allowedAuthors', () => {
  it('grants no guest from the former name-list forms and keeps the owner enabled, case for case', () => {
    assert.deepEqual(Object.keys(CURRENT_ANSWERS), Object.keys(cases));
    for (const [name, [document, owner]] of Object.entries(cases)) {
      const result = allowedAuthors(document, owner, OWNER);
      assert.deepEqual(result.ok ? [...result.value.authors].sort() : null, CURRENT_ANSWERS[name], name);
    }
  });

  it('keeps chip order on the owner-bearing line and says where the grant came from', () => {
    const grantLine = para([chip('Owner', OWNER), run(' '), chip('Zoe', 'zoe@example.com'), run(' '), chip('Ada', 'ada@example.com'),
      run(' '), chip('Zoe', 'zoe@example.com'), run('\n')], { bullet: true });
    const list = allowedAuthors(doc(tab('README', [heading(LIST), grantLine])), 'Owner', OWNER);
    assert.deepEqual(list, { ok: true, value: { authors: ['Owner', 'Zoe', 'Ada'], owner: 'Owner', source: 'readme', account: OWNER,
      grants: [{ email: 'zoe@example.com' }, { email: 'ada@example.com' }] } });
    assert.deepEqual(allowedAuthors(cases['no README tab: only the owner'][0], 'Owner', OWNER).value, { authors: ['Owner'], owner: 'Owner', source: 'owner-default', account: OWNER, grants: [] });
    assert.deepEqual(allowedAuthors(cases['an empty list: nobody'][0], 'Owner', OWNER).value.authors, ['Owner']);
    assert.equal(allowedAuthors(cases['two lists'][0], 'Owner', OWNER).value.source, 'owner-default');
    assert.deepEqual(allowedAuthors(cases['a blank owner name'][0], '  ', OWNER).value.authors, [OWNER]);
  });
});

// A Hub whose README lists the owner and mentions Ada and Bob elsewhere on the
// tab. The Projects tab, which agents write, mentions Zed and Ada.
const README_END = 60;
const OTHER_TAB = tab('Projects', [para([run('Launch: ask '), chip('Zed', 'zed@example.com'), run(' and '), chip('Ada', 'ada@example.com'), run('\n')])]);
const MENTIONS = [
  para([run('Ask '), chip('Ada', 'ada@example.com'), run(' and '), chip('Owner', 'OWNER@example.com'), run(' about access.\n')]),
  { table: { tableRows: [{ tableCells: [{ content: [para([chip('Bob', 'bob@example.com'), run('\n')])] }] }] } },
  para([chip('Carol', 'carol@example.com', { suggestedInsertionIds: ['s1'] }), chip(undefined, 'noname@example.com'), chip('Ada', 'ADA@example.com'), run('\n')]),
];
const OWNER_LINE = para([chip('Owner', OWNER), run('\n')], { bullet: true, end: README_END });
const HUB = doc(tab('README', [heading(LIST), OWNER_LINE, heading('Tabs'), ...MENTIONS]), OTHER_TAB);
const ADA = { name: 'Ada', email: 'ada@example.com' };
const BOB = { name: 'Bob', email: 'bob@example.com' };

describe('access sync', () => {
  it('reads only the owner-bearing grant line, never mentions elsewhere on the README or in tables', () => {
    assert.deepEqual(readmeMentions(HUB, OWNER), [{ name: 'Owner', email: OWNER }]);
    assert.deepEqual(readmeMentions(HUB), []);
    assert.deepEqual(readmeMentions(doc(OTHER_TAB), OWNER), []);
  });

  it('plans no write: a mention never becomes a grant', () => {
    const { note, ...plan } = planAccessSync(HUB, 'Owner').value;
    assert.deepEqual(plan, { list: { authors: ['Owner'], owner: 'Owner', source: 'owner-default', grants: [] }, add: [], requests: [] });
    assert.match(note, /^Access refresh is read-only\./);
  });

  it('adds nobody for a mention on another tab: agents write those pages', async () => {
    const elsewhere = doc(tab('README', [heading(LIST), OWNER_LINE, heading('Tabs')]), OTHER_TAB);
    const planned = planAccessSync(elsewhere, 'Owner').value;
    assert.deepEqual([planned.list, planned.add, planned.requests], [{ authors: ['Owner'], owner: 'Owner', source: 'owner-default', grants: [] }, [], []]);
    const home = await homeWith({ account: OWNER, id: 'HUB1', filled: true });
    const { gwscli, calls } = fakeGwscli({ 'docs read_doc': { stdout: { content: elsewhere } } });
    const result = await syncAllowedAuthors(home, gwscli);
    assert.deepEqual([result.value.added, result.value.authors], [[], ['Owner']]);
    assert.equal(calls().filter(([, tool]) => tool === 'update_doc').length, 0);
  });

  it('never adds a mentioned person, including to a name list, an empty list or a missing list', () => {
    const named = doc(tab('README', [para([chip('Ada', 'ada@example.com'), run(' '), chip('Owner', 'OWNER@example.com'), run('\n')]), heading(LIST),
      para([run('Ada\n')], { bullet: true, end: 10 }), para([run('Bob\n')], { bullet: true, end: 14 })]), OTHER_TAB);
    const plan = planAccessSync(named, 'Owner').value;
    assert.deepEqual([plan.add, plan.requests], [[], []]);
    const empty = planAccessSync(doc(tab('README', [para([chip('Ada', 'ada@example.com'), run('\n')]), heading(LIST), heading('Tabs')]), OTHER_TAB), 'Owner').value;
    assert.deepEqual([empty.add, empty.requests], [[], []]);
    assert.match(empty.note, /^Access refresh is read-only\./);
    assert.equal(planAccessSync(doc(OTHER_TAB), 'Owner').value.list.source, 'owner-default');
  });
});

async function homeWith(hub) {
  const home = temporaryDirectory();
  if (hub) await hubStore(home).write(hub);
  return home;
}

describe('readAllowedAuthors and syncAllowedAuthors', () => {
  const READ = ['docs', 'read_doc', '--documentId=HUB1'];
  it('read the grant line of the recorded Hub as its account, and sync writes nothing', async () => {
    const home = await homeWith({ account: OWNER, id: 'HUB1', filled: true });
    const list = fakeGwscli({ 'docs read_doc': { stdout: { content: HUB } } });
    assert.deepEqual(await readAllowedAuthors(home, list.gwscli), { ok: true, value: { authors: ['Owner'], owner: 'Owner', source: 'readme', grants: [], account: OWNER, hub: { account: OWNER, id: 'HUB1', filled: true } } });
    assert.deepEqual(list.calls(), [PROFILE, PROFILE, READ]);

    const sync = fakeGwscli({ 'docs read_doc': { stdout: { content: HUB } }, 'docs update_doc': { stdout: { replies: [{}, {}, {}] } } });
    const result = await syncAllowedAuthors(home, sync.gwscli);
    assert.deepEqual(result.value.added, []);
    assert.deepEqual(result.value.authors, ['Owner']);
    assert.deepEqual(sync.calls(), [PROFILE, PROFILE, READ]);

    // Chip-only rows that the former sync appended never widen the grant line.
    const resolved = doc(tab('README', [heading(LIST), OWNER_LINE,
      para([chip('Ada', ADA.email), run('\n')], { bullet: true }),
      para([chip('Bob', BOB.email), run('\n')], { bullet: true, end: README_END + 4 }),
      heading('Tabs'), ...MENTIONS]), OTHER_TAB);
    const readback = fakeGwscli({ 'docs read_doc': { stdout: { content: resolved } } });
    const widened = (await readAllowedAuthors(home, readback.gwscli)).value;
    assert.deepEqual([widened.source, widened.authors], ['owner-default', ['Owner']]);
    assert.deepEqual(planAccessSync(resolved, 'Owner').value.add, []);
    assert.equal(existsSync(accessSyncPath(home)), false);
  });

  it('never adds a mentioned person or keeps a sync ledger, before or after the owner edits the line', async () => {
    const home = await homeWith({ account: OWNER, id: 'HUB1', filled: true });
    const first = fakeGwscli({ 'docs read_doc': { stdout: { content: HUB } }, 'docs update_doc': { stdout: {} } });
    assert.deepEqual((await syncAllowedAuthors(home, first.gwscli)).value.added, []);
    assert.equal(first.calls().filter(([, tool]) => tool === 'update_doc').length, 0);
    assert.equal(existsSync(accessSyncPath(home)), false);
    // The owner deleted Bob's line; the README tab still mentions him.
    const withoutBob = doc(tab('README', [heading(LIST), para([chip('Owner', OWNER), run('\n')], { bullet: true }),
      para([chip('Ada', 'ada@example.com'), run('\n')], { bullet: true, end: README_END + 2 }), heading('Tabs'), ...MENTIONS]), OTHER_TAB);
    const second = fakeGwscli({ 'docs read_doc': { stdout: { content: withoutBob } } });
    const kept = await syncAllowedAuthors(home, second.gwscli);
    // Its separate chip-only row is not part of the single grant line.
    assert.deepEqual([kept.value.added, kept.value.authors], [[], ['Owner']]);
    assert.equal(second.calls().filter(([, tool]) => tool === 'update_doc').length, 0);
    await hubStore(home).write({ account: OWNER, id: 'HUB2', filled: true });
    const third = fakeGwscli({ 'docs read_doc': { stdout: { content: withoutBob } }, 'docs update_doc': { stdout: {} } });
    assert.deepEqual((await syncAllowedAuthors(home, third.gwscli)).value.added, []);
    assert.equal(third.calls().filter(([, tool]) => tool === 'update_doc').length, 0);
  });

  it('leaves a damaged historical sync ledger unread and unchanged', async () => {
    const home = await homeWith({ account: OWNER, id: 'HUB1', filled: true });
    await writeFile(accessSyncPath(home), '{"hubId": 1}');
    const { gwscli, calls } = fakeGwscli({ 'docs read_doc': { stdout: { content: HUB } } });
    const result = await syncAllowedAuthors(home, gwscli);
    assert.deepEqual([result.ok, result.value.added], [true, []]);
    assert.equal(readFileSync(accessSyncPath(home), 'utf8'), '{"hubId": 1}');
    assert.equal(calls().filter(([, tool]) => tool === 'update_doc').length, 0);
  });

  it('need a finished Hub and a readable record, and call nothing without them', async () => {
    const { gwscli, calls } = fakeGwscli({});
    assert.equal((await readAllowedAuthors(await homeWith(), gwscli)).error.kind, 'no-hub');
    const unfinished = await readAllowedAuthors(await homeWith({ account: OWNER, id: 'HUB1', filled: false }), gwscli);
    assert.deepEqual([unfinished.error.kind, unfinished.error.hint], ['no-hub', 'Run oxbell hub ensure to finish it.']);
    const damaged = temporaryDirectory();
    await mkdir(join(damaged, 'google'));
    await writeFile(join(damaged, 'google', 'hub.json'), '{');
    assert.equal((await syncAllowedAuthors(damaged, gwscli)).error.kind, 'damaged-record');
    assert.deepEqual(calls(), []);
  });
});
