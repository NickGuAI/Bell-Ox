import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  'the copied template: one mention of the owner': [doc(tab('README', [heading('BellOx Hub', 'HEADING_1'), heading(LIST), para([run('Only the people on this list can give work by comment.\n')]),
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
 * The authors that the former Python comment watcher's allowed_authors gave for
 * each case above (null where it raised), recorded before that watcher was
 * removed with the HappyHerd runtime. The native Hub check must keep them.
 */
const WATCHER_ANSWERS = {
  'the copied template: one mention of the owner': ['Owner'],
  'the placeholder stands for the owner': ['Owner'],
  'Markdown bullets typed as text': ['Ada Lovelace', 'Bob'],
  'mentions on one line with separators': ['Ada', 'Bob'],
  'a mention inside a sentence does not count': [],
  'pending suggestions do not count': ['Fay'],
  'the next heading ends the list': ['Ada'],
  'a Markdown heading typed as text ends the list': ['Ada'],
  'the list heading typed as Markdown text': ['Ada'],
  'no README tab: only the owner': ['Owner'],
  'no list in the README: only the owner': ['Owner'],
  'an empty list: nobody': [],
  'two README tabs': null,
  'two lists': null,
  'the README as a child tab, its title padded': ['Ada'],
  'a blank owner name': null,
  'the owner name is trimmed': ['Owner'],
};

describe('allowedAuthors', () => {
  it('gives the list that the comment watcher checked, case for case', () => {
    assert.deepEqual(Object.keys(WATCHER_ANSWERS), Object.keys(cases));
    for (const [name, [document, owner]] of Object.entries(cases)) {
      const result = allowedAuthors(document, owner);
      assert.deepEqual(result.ok ? [...result.value.authors].sort() : null, WATCHER_ANSWERS[name], name);
    }
  });

  it('keeps the list order and says where the list came from', () => {
    const list = allowedAuthors(doc(tab('README', [heading(LIST), line('Zoe'), line('{{OWNER}}'), line('Ada'), line('Zoe')])), 'Owner');
    assert.deepEqual(list, { ok: true, value: { authors: ['Zoe', 'Owner', 'Ada'], owner: 'Owner', source: 'readme', ownerListed: true } });
    assert.deepEqual(allowedAuthors(cases['no README tab: only the owner'][0], 'Owner').value, { authors: ['Owner'], owner: 'Owner', source: 'owner-default', ownerListed: true });
    assert.deepEqual(allowedAuthors(cases['an empty list: nobody'][0], 'Owner').value.authors, []);
    assert.equal(allowedAuthors(cases['two lists'][0], 'Owner').error.kind, 'readme-ambiguous');
    assert.equal(allowedAuthors(cases['a blank owner name'][0], '  ').error.kind, 'no-owner-name');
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
  it('finds each person mentioned on the README tab once, tables included, without pending suggestions', () => {
    assert.deepEqual(readmeMentions(HUB), [{ name: 'Owner', email: OWNER }, ADA, BOB]);
    assert.deepEqual(readmeMentions(doc(OTHER_TAB)), []);
  });

  it('keeps names from Google for authorization but sends email-only mentions on new lines', () => {
    const at = README_END - 1;
    assert.deepEqual(planAccessSync(HUB, 'Owner'), { ok: true, value: {
      list: { authors: ['Owner'], owner: 'Owner', source: 'readme', ownerListed: false, grants: [{ email: OWNER }] },
      add: [ADA, BOB],
      requests: [
        { insertText: { text: '\n\n', location: { index: at, tabId: 't.readme' } } },
        { insertPerson: { personProperties: { email: BOB.email }, location: { index: at + 2, tabId: 't.readme' } } },
        { insertPerson: { personProperties: { email: ADA.email }, location: { index: at + 1, tabId: 't.readme' } } },
      ],
    } });
  });

  it('adds nobody for a mention on another tab: agents write those pages', async () => {
    const elsewhere = doc(tab('README', [heading(LIST), OWNER_LINE, heading('Tabs')]), OTHER_TAB);
    assert.deepEqual(planAccessSync(elsewhere, 'Owner').value, { list: { authors: ['Owner'], owner: 'Owner', source: 'readme', ownerListed: false, grants: [{ email: OWNER }] }, add: [], requests: [] });
    const home = await homeWith({ account: OWNER, id: 'HUB1', filled: true });
    const { gwscli, calls } = fakeGwscli({ 'docs read_doc': { stdout: { content: elsewhere } } });
    const result = await syncAllowedAuthors(home, gwscli);
    assert.deepEqual([result.value.added, result.value.authors], [[], ['Owner']]);
    assert.equal(calls().filter(([, tool]) => tool === 'update_doc').length, 0);
  });

  it('skips people already listed by name, adds nobody to an empty list, and needs a list', () => {
    const named = doc(tab('README', [para([chip('Ada', 'ada@example.com'), run(' '), chip('Owner', 'OWNER@example.com'), run('\n')]), heading(LIST),
      para([run('Ada\n')], { bullet: true, end: 10 }), para([run('Bob\n')], { bullet: true, end: 14 })]), OTHER_TAB);
    const plan = planAccessSync(named, 'Owner').value;
    assert.deepEqual([plan.add, plan.requests.length], [[{ name: 'Owner', email: 'OWNER@example.com' }], 2]);
    const empty = planAccessSync(doc(tab('README', [para([chip('Ada', 'ada@example.com'), run('\n')]), heading(LIST), heading('Tabs')]), OTHER_TAB), 'Owner').value;
    assert.deepEqual([empty.add, empty.requests], [[], []]);
    assert.match(empty.note, /^The list is empty, so nobody may trigger agents/);
    assert.equal(planAccessSync(doc(OTHER_TAB), 'Owner').error.kind, 'no-list');
  });
});

async function homeWith(hub) {
  const home = temporaryDirectory();
  if (hub) await hubStore(home).write(hub);
  return home;
}

describe('readAllowedAuthors and syncAllowedAuthors', () => {
  const READ = ['docs', 'read_doc', '--documentId=HUB1'];
  it('read the README of the recorded Hub as its account, and sync writes only the new lines', async () => {
    const home = await homeWith({ account: OWNER, id: 'HUB1', filled: true });
    const list = fakeGwscli({ 'docs read_doc': { stdout: { content: HUB } } });
    assert.deepEqual(await readAllowedAuthors(home, list.gwscli), { ok: true, value: { authors: ['Owner'], owner: 'Owner', source: 'readme', ownerListed: false, grants: [{ email: OWNER }], account: OWNER, hub: { account: OWNER, id: 'HUB1', filled: true } } });
    assert.deepEqual(list.calls(), [PROFILE, PROFILE, READ]);

    const sync = fakeGwscli({ 'docs read_doc': { stdout: { content: HUB } }, 'docs update_doc': { stdout: { replies: [{}, {}, {}] } } });
    const result = await syncAllowedAuthors(home, sync.gwscli);
    assert.deepEqual(result.value.added, [ADA, BOB]);
    assert.deepEqual(result.value.authors, ['Owner', 'Ada', 'Bob']);
    const requests = planAccessSync(HUB, 'Owner').value.requests;
    assert.deepEqual(sync.calls(), [PROFILE, PROFILE, READ, ['docs', 'update_doc', '--documentId=HUB1', ...requests.map((request) => `--requests=${JSON.stringify(request)}`)]]);

    // Read responses still carry Google-resolved names after email-only writes.
    const resolved = doc(tab('README', [heading(LIST), OWNER_LINE,
      para([chip('Ada', ADA.email), run('\n')], { bullet: true }),
      para([chip('Bob', BOB.email), run('\n')], { bullet: true, end: README_END + 4 }),
      heading('Tabs'), ...MENTIONS]), OTHER_TAB);
    const readback = fakeGwscli({ 'docs read_doc': { stdout: { content: resolved } } });
    assert.deepEqual((await readAllowedAuthors(home, readback.gwscli)).value.authors, ['Owner', 'Ada', 'Bob']);
    assert.deepEqual(planAccessSync(resolved, 'Owner').value.add, []);
    assert.deepEqual(JSON.parse(readFileSync(accessSyncPath(home), 'utf8')), { hubId: 'HUB1', seen: [OWNER, ADA.email, BOB.email] });
  });

  it('add each mentioned person once: a second sync adds nobody, and a person the owner removed stays removed', async () => {
    const home = await homeWith({ account: OWNER, id: 'HUB1', filled: true });
    const first = fakeGwscli({ 'docs read_doc': { stdout: { content: HUB } }, 'docs update_doc': { stdout: {} } });
    assert.deepEqual((await syncAllowedAuthors(home, first.gwscli)).value.added, [ADA, BOB]);
    assert.deepEqual(JSON.parse(readFileSync(accessSyncPath(home), 'utf8')), { hubId: 'HUB1', seen: [OWNER, 'ada@example.com', 'bob@example.com'] });
    // The owner deleted Bob's line; the README tab still mentions him.
    const withoutBob = doc(tab('README', [heading(LIST), para([chip('Owner', OWNER), run('\n')], { bullet: true }),
      para([chip('Ada', 'ada@example.com'), run('\n')], { bullet: true, end: README_END + 2 }), heading('Tabs'), ...MENTIONS]), OTHER_TAB);
    const second = fakeGwscli({ 'docs read_doc': { stdout: { content: withoutBob } } });
    const kept = await syncAllowedAuthors(home, second.gwscli);
    assert.deepEqual([kept.value.added, kept.value.authors], [[], ['Owner', 'Ada']]);
    assert.equal(second.calls().filter(([, tool]) => tool === 'update_doc').length, 0);
    // A new Hub starts with nobody seen.
    await hubStore(home).write({ account: OWNER, id: 'HUB2', filled: true });
    const third = fakeGwscli({ 'docs read_doc': { stdout: { content: withoutBob } }, 'docs update_doc': { stdout: {} } });
    assert.deepEqual((await syncAllowedAuthors(home, third.gwscli)).value.added, [BOB]);
  });

  it('stops at a damaged record of whom sync has seen, before any Google call', async () => {
    const home = await homeWith({ account: OWNER, id: 'HUB1', filled: true });
    await writeFile(accessSyncPath(home), '{"hubId": 1}');
    const { gwscli, calls } = fakeGwscli({});
    const result = await syncAllowedAuthors(home, gwscli);
    assert.equal(result.error.kind, 'damaged-record');
    assert.match(result.error.hint, /^Fix or delete .*access-sync\.json, then run bellox access sync again\./);
    assert.deepEqual(calls(), []);
  });

  it('need a finished Hub and a readable record, and call nothing without them', async () => {
    const { gwscli, calls } = fakeGwscli({});
    assert.equal((await readAllowedAuthors(await homeWith(), gwscli)).error.kind, 'no-hub');
    const unfinished = await readAllowedAuthors(await homeWith({ account: OWNER, id: 'HUB1', filled: false }), gwscli);
    assert.deepEqual([unfinished.error.kind, unfinished.error.hint], ['no-hub', 'Run bellox hub ensure to finish it.']);
    const damaged = temporaryDirectory();
    await mkdir(join(damaged, 'google'));
    await writeFile(join(damaged, 'google', 'hub.json'), '{');
    assert.equal((await syncAllowedAuthors(damaged, gwscli)).error.kind, 'damaged-record');
    assert.deepEqual(calls(), []);
  });
});
