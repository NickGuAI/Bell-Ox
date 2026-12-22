import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeGitHub } from '../archive/fake-github.mjs';
import { canonicalTopicBody, canonicalTopicTitle, createArchive, RETIRED_MARKER } from '../../dist/archive/index.js';
import { archiveMemory } from '../../dist/memory/archiveTopics.js';
import { cleanupMemory } from '../../dist/memory/cleanupTopics.js';
import { ensureRoleFolder } from '../../dist/memory/roles.js';
import { nativeMemoryRoleId } from '../../dist/native/roleMemory.js';
import { clearMemoryRun, inspectMemoryRun, recordOwnedPage, referencedPages, verifiedPagePoints } from '../../dist/memory/topics.js';
import { writeTopicCache } from '../../dist/memory/topicCache.js';
import { SHAREABLE_MARKER, TOPIC_MARKER, indexLine } from '../../dist/memory/topics.js';

async function fixture(t, fakeOptions = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'oxbell-cleanup-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token',
    googleAccount: 'owner@example.test', memory: { repository: 'example-org/archive-a', labels: ['pm/example', 'global'] } };
  await writeFile(join(home, 'archive.json'), JSON.stringify(config));
  const paths = await ensureRoleFolder(home, { id: 'example', name: 'Example', role: 'Project manager', workspace: home });
  const other = await ensureRoleFolder(home, { id: nativeMemoryRoleId('example'), name: 'Other', role: 'Project manager', workspace: home });
  const fake = await fakeGitHub(t, fakeOptions);
  const archive = createArchive(fake.options);
  const bodies = [`${TOPIC_MARKER}\n[source:example:L2:1]\nAttempts: three.`, `${TOPIC_MARKER}\n[source:example:L3:4]\nException: stop on refusal.`];
  await archive.createPage({ title: 'Retry settings', body: bodies[0], labels: ['pm/example'] });
  await archive.createPage({ title: 'Retry exceptions', body: bodies[1], labels: ['pm/example'] });
  await writeFile(paths.working, indexLine(1, 'Retry settings', 'Attempts') + indexLine(2, 'Retry exceptions', 'Refusal'));
  await writeFile(other.longTerm, indexLine(2, 'Private unrelated index title', 'Private unrelated index coverage'));
  let calls = 0;
  let prompt = '';
  const io = { archive, agent: async text => { calls++; prompt = text; return JSON.stringify({ merges: [{ target: 1, sources: [2] }], retire: [], labels: [] }); } };
  return { home, config, paths, other, fake, archive, io, bodies, calls: () => calls, prompt: () => prompt };
}
test('one cleanup agent merges exact bodies, reads back, rewrites every seat index then marks source without deleting', async t => {
  const f = await fixture(t);
  f.io.archive = { ...f.archive, retirePage: async (ref, reason) => {
    assert.doesNotMatch(await readFile(f.paths.working, 'utf8'), /UWA #2/);
    assert.doesNotMatch(await readFile(f.other.longTerm, 'utf8'), /UWA #2/);
    const target = await f.archive.show(1);
    for (const body of f.bodies) assert.ok(target.body.includes(body));
    return f.archive.retirePage(ref, reason);
  } };
  const result = await cleanupMemory(f.home, f.io);
  assert.equal(result.merged, 1);
  assert.equal(f.calls(), 1);
  assert.equal(f.fake.state.repositories[0].discussions.length, 2);
  assert.match((await f.archive.show(2)).body, /oxbell-uwa-retired/);
  assert.ok((await f.archive.show(2)).body.includes(f.bodies[1]));
  assert.match(await readFile(f.other.longTerm, 'utf8'), /UWA #1/);
  assert.doesNotMatch(f.prompt(), /Private unrelated index/);
  const mapping = JSON.parse(await readFile(join(f.home, result.mapping), 'utf8'));
  assert.equal(mapping.edits.length, 2);
  assert.ok(mapping.edits.every(edit => edit.page === 1));
});
test('unclear merged write leaves source indexes and source page active, and cannot replay', async t => {
  const f = await fixture(t);
  f.io.archive = { ...f.archive, updatePage: async (ref, input) => { await f.archive.updatePage(ref, input); throw new Error('lost response'); } };
  await assert.rejects(cleanupMemory(f.home, f.io));
  assert.match(await readFile(f.paths.working, 'utf8'), /UWA #2/);
  assert.doesNotMatch((await f.archive.show(2)).body, /oxbell-uwa-retired/);
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-uncertain' });
  assert.equal(f.calls(), 1);
});
test('indexed page missing labels restores only its receipt-proved Project scope without exporting index text', async t => {
  const f = await sharedFixture(t);
  f.fake.state.repositories[0].discussions[0].labelIds = [];
  await writeFile(f.paths[1].longTerm, indexLine(1, 'Private unrelated index title', 'Private unrelated index coverage'));
  f.io.agent = async text => {
    assert.doesNotMatch(text, /Private unrelated index/);
    const evidence = JSON.parse(text.slice(text.lastIndexOf('\n') + 1));
    const unlabeled = evidence.pages.find(page => page.number === 1);
    assert.equal(unlabeled.label, 'pm/example');
    assert.deepEqual(unlabeled.currentLabels, []);
    assert.deepEqual(evidence.pages.find(page => page.number === 2).currentLabels, ['pm/other']);
    return JSON.stringify({ merges: [], retire: [], labels: [{ page: 1, labels: ['pm/example'] }] });
  };
  await cleanupMemory(f.home, f.io);
  assert.deepEqual((await f.archive.show(1)).labels, ['pm/example']);
});
test('foreign-labelled indexed topics cannot be changed through another project opt-in', async t => {
  const f = await fixture(t);
  await f.archive.setLabels(2, ['pm/other']);
  f.io.agent = async text => {
    assert.doesNotMatch(text, /Exception: stop on refusal/);
    return JSON.stringify({ merges: [], retire: [], labels: [{ page: 2, labels: ['global'] }] });
  };
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
  assert.deepEqual((await f.archive.show(2)).labels, ['pm/other']);
});
test('explicit obsolete retirement retains body and withdraws all active indexes before the write', async t => {
  const f = await fixture(t);
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [{ page: 2, reason: 'A current verified setting replaces this procedure' }], labels: [] });
  const result = await cleanupMemory(f.home, f.io);
  assert.equal(result.retired, 1);
  assert.ok((await f.archive.show(2)).body.includes(f.bodies[1]));
  assert.doesNotMatch(await readFile(f.other.longTerm, 'utf8'), /UWA #2/);
  assert.match(await readFile(f.other.longTerm, 'utf8'), /Archive reference withdrawn: page 2/);
});
test('incomplete listing refuses before agent or changes', async t => {
  const f = await fixture(t);
  f.io.archive = { ...f.archive, list: async label => ({ ...await f.archive.list(label), complete: false }) };
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-incomplete' });
  assert.equal(f.calls(), 0);
  assert.doesNotMatch((await f.archive.show(2)).body, /oxbell-uwa-retired/);
});
test('new seat reference during merge stops retirement', async t => {
  const f = await fixture(t);
  f.io.archive = { ...f.archive, updatePage: async (ref, input) => {
    const result = await f.archive.updatePage(ref, input);
    const extra = await ensureRoleFolder(f.home, { id: 'new-example', name: 'New example', role: 'Project manager', workspace: f.home });
    await writeFile(extra.working, indexLine(2, 'Retry exceptions', 'New reference'));
    return result;
  } };
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-changed' });
  assert.doesNotMatch((await f.archive.show(2)).body, /oxbell-uwa-retired/);
});
test('unlabeled non-opted-in page and mixed-scope page are never sent to cleanup agent', async t => {
  const f = await fixture(t);
  await f.archive.createPage({ title: 'Private other topic', body: `${TOPIC_MARKER}\nPRIVATE_OTHER_TOPIC`, labels: ['pm/other'] });
  await f.archive.createPage({ title: 'Mixed scope topic', body: `${TOPIC_MARKER}\nMIXED_SCOPE_TOPIC`, labels: ['pm/example', 'pm/other'] });
  f.fake.state.repositories[0].discussions[2].labelIds = [];
  await writeFile(f.other.longTerm, indexLine(3, 'Private other topic', 'Other seat details'));
  f.io.agent = async text => {
    assert.doesNotMatch(text, /PRIVATE_OTHER_TOPIC|MIXED_SCOPE_TOPIC/);
    return JSON.stringify({ merges: [], retire: [], labels: [] });
  };
  await cleanupMemory(f.home, f.io);
});

test('normal merges and label repair cannot cross Project/global boundaries even when all labels are authorized', async t => {
  for (const targetLabel of ['pm/other', 'global']) for (const action of ['merge', 'labels']) {
    const f = await fixture(t);
    f.config.memory.labels.push('pm/other');
    await writeFile(join(f.home, 'archive.json'), JSON.stringify(f.config));
    if (action === 'merge') await f.archive.setLabels(1, [targetLabel]);
    const before = f.fake.state.calls.length;
    f.io.agent = async () => JSON.stringify({ merges: action === 'merge' ? [{ target: 1, sources: [2] }] : [], retire: [],
      labels: action === 'labels' ? [{ page: 2, labels: [targetLabel] }] : [] });
    await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
    assert.equal(f.fake.state.calls.slice(before).some(call => /Ask|Update|AddLabels|RemoveLabels/.test(call.operationName)), false);
    assert.match(await readFile(f.paths.working, 'utf8'), /UWA #2/);
  }
});

test('a missing label with ambiguous owner indexes cannot be promoted or restored by the model', async t => {
  const f = await fixture(t);
  f.config.memory.labels.push('pm/other');
  await writeFile(join(f.home, 'archive.json'), JSON.stringify(f.config));
  f.fake.state.repositories[0].discussions[1].labelIds = [];
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [], labels: [{ page: 2, labels: ['global'] }] });
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
  assert.deepEqual((await f.archive.show(2)).labels, []);
});

async function sharedFixture(t, { roles = ['example', 'other'], shared = [true, true], secondText = 'Attempts: three.',
  fakeOptions = {}, lineEnding = '\n', tail = '' } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'oxbell-shareable-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const fake = await fakeGitHub(t, fakeOptions), archive = createArchive(fake.options);
  const config = { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token',
    googleAccount: 'owner@example.test', memory: { repository: 'example-org/archive-a', labels: [...new Set(roles.map(role => `pm/${role}`)), 'global'] } };
  await writeFile(join(home, 'archive.json'), JSON.stringify(config));
  const paths = [];
  for (let i = 0; i < roles.length; i++) {
    const role = roles[i];
    const files = await ensureRoleFolder(home, { id: role, name: role, role: 'Project manager', workspace: home });
    await writeFile(files.working, `${i ? secondText : 'Attempts: three.'}${shared[i] ? ` ${SHAREABLE_MARKER}` : ''}${tail}${lineEnding}`);
    await archiveMemory(home, role, { archive, agent: async prompt => {
      const input = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      const { n, prefix } = input.lines.working[0];
      return JSON.stringify({ topics: [{ title: `Private title for ${role}`, summary: `Private summary for ${role}`,
        label: `pm/${role}`, lines: [{ file: 'working', n, prefix }] }] });
    } });
    paths.push(files);
  }
  const io = { archive, agent: async () => JSON.stringify({ merges: [], retire: [], labels: [], global: [{ sources: [1, 2] }] }) };
  return { home, fake, archive, config, paths, io };
}

test('identical explicitly shareable points from two Projects produce a verified global page before indexes move or sources retire', async t => {
  const f = await sharedFixture(t);
  let readback = false;
  f.io.archive = { ...f.archive, show: async ref => {
    const page = await f.archive.show(ref);
    if (ref === 3 && !readback) {
      assert.match(await readFile(f.paths[0].working, 'utf8'), /UWA #1/);
      assert.match(await readFile(f.paths[1].working, 'utf8'), /UWA #2/);
      readback = true;
    }
    return page;
  }, retirePage: async (ref, reason) => {
    assert.equal(readback, true);
    for (const files of f.paths) {
      const text = await readFile(files.working, 'utf8');
      assert.match(text, /UWA #3/); assert.doesNotMatch(text, /UWA #[12]/);
    }
    return f.archive.retirePage(ref, reason);
  } };
  const result = await cleanupMemory(f.home, f.io);
  assert.equal(result.global, 1);
  const global = await f.archive.show(3);
  assert.deepEqual(global.labels, ['global']);
  assert.match(global.body, /Attempts: three/);
  assert.match(global.body, /source:example:L2:1/);
  assert.match(global.body, /source:other:L2:1/);
  assert.doesNotMatch(global.body, /Private title|Private summary/);
  for (const number of [1, 2]) assert.match((await f.archive.show(number)).body, /oxbell-uwa-retired/);
});

test('global dedupe rejects nonshareable, one-Project, nonidentical, unauthorized and modified source points before mutations', async t => {
  for (const mode of ['nonshareable', 'one-project', 'different', 'no-global', 'no-other', 'edited']) {
    const f = await sharedFixture(t, mode === 'nonshareable' ? { shared: [true, false] } : mode === 'one-project'
      ? { roles: ['example', 'example'] } : mode === 'different' ? { secondText: 'Attempts: four.' } : {});
    if (mode === 'no-global' || mode === 'no-other') {
      f.config.memory.labels = mode === 'no-global' ? ['pm/example', 'pm/other'] : ['pm/example', 'global'];
      await writeFile(join(f.home, 'archive.json'), JSON.stringify(f.config));
    }
    if (mode === 'edited') f.fake.state.repositories[0].discussions[1].body += '\nUnproved remote content.';
    const before = f.fake.state.calls.length;
    await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
    assert.equal(f.fake.state.repositories[0].discussions.length, 2, mode);
    assert.equal(f.fake.state.calls.slice(before).some(call => /Ask|Update|AddLabels|RemoveLabels/.test(call.operationName)), false, mode);
  }
});

test('remote shareability markers without original completed seat-archive proof do not authorize global publication', async t => {
  const f = await fixture(t);
  f.config.memory.labels.push('pm/other');
  await writeFile(join(f.home, 'archive.json'), JSON.stringify(f.config));
  await f.archive.setLabels(2, ['pm/other']);
  for (const page of f.fake.state.repositories[0].discussions) page.body = `${TOPIC_MARKER}\nAttempts: three. ${SHAREABLE_MARKER}`;
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [], labels: [], global: [{ sources: [1, 2] }] });
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
  assert.equal(f.fake.state.repositories[0].discussions.length, 2);
});

test('failed global write readback leaves all Project indexes and source pages active', async t => {
  for (const mode of ['lost', 'mismatch']) {
    const f = await sharedFixture(t);
    f.io.archive = { ...f.archive, ...(mode === 'lost' ? { createPage: async input => { await f.archive.createPage(input); throw new Error('lost result'); } }
      : { show: async ref => { const page = await f.archive.show(ref); return ref === 3 ? { ...page, body: 'wrong body' } : page; } }) };
    await assert.rejects(cleanupMemory(f.home, f.io));
    for (let i = 0; i < f.paths.length; i++) {
      assert.match(await readFile(f.paths[i].working, 'utf8'), new RegExp(`UWA #${i + 1}`));
      assert.doesNotMatch((await f.archive.show(i + 1)).body, /oxbell-uwa-retired/);
    }
    await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-uncertain' });
  }
});

test('retired topics cannot be merge targets and already-retired index pointers are withdrawn without a provider', async t => {
  const f = await fixture(t);
  await f.archive.retirePage(1, 'Obsolete');
  f.io.agent = async () => JSON.stringify({ merges: [{ target: 1, sources: [2] }], retire: [], labels: [] });
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
  await f.archive.retirePage(2, 'Obsolete');
  let calls = 0;
  f.io.agent = async () => { calls++; throw new Error('No active topic to plan'); };
  await cleanupMemory(f.home, f.io);
  assert.equal(calls, 0);
  for (const files of [f.paths, f.other]) for (const layer of ['working', 'longTerm']) assert.doesNotMatch(await readFile(files[layer], 'utf8'), /UWA #[12]/);
});

test('unclear retirement cannot leave an active index pointing to a remotely retired topic', async t => {
  const f = await fixture(t);
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [{ page: 2, reason: 'Obsolete setting' }], labels: [] });
  f.io.archive = { ...f.archive, retirePage: async (ref, reason) => {
    for (const files of [f.paths, f.other]) for (const layer of ['working', 'longTerm']) assert.doesNotMatch(await readFile(files[layer], 'utf8'), /UWA #2/);
    await f.archive.retirePage(ref, reason); throw new Error('lost retirement response');
  } };
  await assert.rejects(cleanupMemory(f.home, f.io));
  assert.match((await f.archive.show(2)).body, /oxbell-uwa-retired/);
  assert.match(await readFile(f.other.longTerm, 'utf8'), /reference withdrawn/);
});

test('an unlabeled Project page cannot use another seat or coordinator index as permission to change scope', async t => {
  for (const holder of ['other', 'oldblue']) {
    const f = await sharedFixture(t);
    f.fake.state.repositories[0].discussions[0].labelIds = [];
    await writeFile(f.paths[0].working, 'Keep local principles.\n');
    const files = await ensureRoleFolder(f.home, { id: holder, name: holder, role: 'Saved role', workspace: f.home });
    await writeFile(files.longTerm, indexLine(1, 'Cross-seat reference', 'Useful detail'));
    f.io.agent = async () => JSON.stringify({ merges: [], retire: [], labels: [{ page: 1, labels: [holder === 'oldblue' ? 'global' : 'pm/other'] }] });
    await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
    assert.deepEqual((await f.archive.show(1)).labels, []);
  }
});

test('cleanup with opt-in but no local seats performs no provider or archive access', async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'oxbell-empty-cleanup-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(join(home, 'archive.json'), JSON.stringify({ owner: 'example-org', repository: 'archive-a', category: 'Q&A',
    credentialName: 'archive-token', googleAccount: 'owner@example.test', memory: { repository: 'example-org/archive-a', labels: ['pm/example'] } }));
  const io = { agent: async () => { throw new Error('provider accessed'); }, archive: new Proxy({}, { get() { throw new Error('archive accessed'); } }) };
  assert.equal((await cleanupMemory(home, io, true)).state, 'unchanged');
});

test('source changes during global write keep its Project indexes and do not retire it', async t => {
  const f = await sharedFixture(t);
  f.io.archive = { ...f.archive, createPage: async input => {
    const created = await f.archive.createPage(input);
    f.fake.state.repositories[0].discussions[0].body += '\nNew Project-only evidence.';
    return created;
  } };
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-page-changed' });
  assert.match(await readFile(f.paths[0].working, 'utf8'), /UWA #1/);
  assert.doesNotMatch((await f.archive.show(1)).body, /oxbell-uwa-retired/);
});

test('retired legacy, unauthorized and mixed-label destinations lose all local pointers without provider or remote writes', async t => {
  for (const mode of ['unlabeled', 'foreign', 'mixed']) {
    const f = await fixture(t);
    const discussions = f.fake.state.repositories[0].discussions;
    if (mode === 'foreign') await f.archive.setLabels(2, ['pm/other']);
    if (mode === 'mixed') await f.archive.setLabels(2, ['pm/example', 'pm/other']);
    for (const page of discussions) {
      page.body = 'Legacy content without a topic marker.';
      page.closed = true;
    }
    if (mode === 'unlabeled') for (const page of discussions) page.labelIds = [];
    const before = f.fake.state.calls.length;
    f.io.agent = async () => { throw new Error('retired content reached provider'); };
    const result = await cleanupMemory(f.home, f.io);
    assert.equal(result.retired, 2, mode);
    for (const files of [f.paths, f.other]) for (const layer of ['working', 'longTerm']) {
      assert.doesNotMatch(await readFile(files[layer], 'utf8'), /UWA #[12]/, mode);
    }
    assert.equal(f.fake.state.calls.slice(before).some(call => /Ask|Update|AddLabels|RemoveLabels/.test(call.operationName)), false, mode);
    assert.ok(discussions.every(page => page.body === 'Legacy content without a topic marker.'), mode);
  }
});

test('normal merges require the same current label and cannot combine unlabeled receipt-proved pages', async t => {
  const f = await sharedFixture(t, { roles: ['example', 'example'] });
  f.fake.state.repositories[0].discussions[0].labelIds = [];
  await writeFile(f.paths[0].longTerm, indexLine(1, 'Original topic', 'Shared detail'));
  f.io.agent = async () => JSON.stringify({ merges: [{ target: 1, sources: [2] }], retire: [], labels: [] });
  const before = f.fake.state.calls.length;
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
  assert.equal(f.fake.state.calls.slice(before).some(call => /Ask|Update|AddLabels|RemoveLabels/.test(call.operationName)), false);
  assert.match(await readFile(f.paths[0].longTerm, 'utf8'), /UWA #1/);
  assert.match(await readFile(f.paths[0].working, 'utf8'), /UWA #2/);
});

test('the complete plan rejects oversized merges before label writes or a pending journal', async t => {
  const f = await fixture(t);
  for (const page of f.fake.state.repositories[0].discussions) page.body = `${TOPIC_MARKER}\n${'detail '.repeat(1400)}`;
  const extra = await f.archive.createPage({ title: 'Another topic', body: 'Owned detail', labels: ['pm/example'] });
  await recordOwnedPage(f.home, 'example-org/archive-a', extra);
  f.io.agent = async () => JSON.stringify({ merges: [{ target: 1, sources: [2] }], retire: [], labels: [{ page: 3, labels: ['pm/example'] }] });
  const before = f.fake.state.calls.length;
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
  assert.equal(f.fake.state.calls.slice(before).some(call => /Ask|Update|AddLabels|RemoveLabels|Close/.test(call.operationName)), false);
  await assert.rejects(readFile(join(f.home, 'native/memory-archive/current.json')), { code: 'ENOENT' });
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [], labels: [] });
  assert.equal((await cleanupMemory(f.home, f.io)).state, 'unchanged');
});

test('index growth is rejected during full-plan validation before a remote merge', async t => {
  const f = await fixture(t);
  await f.archive.updatePage(1, { title: 'A'.repeat(256), body: f.bodies[0], labels: ['pm/example'] });
  const original = await readFile(f.paths.working, 'utf8');
  await writeFile(f.paths.working, `${original}${'x'.repeat(256 * 1024 - Buffer.byteLength(original) - 100)}\n`);
  const before = f.fake.state.calls.length;
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
  assert.equal(f.fake.state.calls.slice(before).some(call => /Ask|Update|AddLabels|RemoveLabels|Close/.test(call.operationName)), false);
  await assert.rejects(readFile(join(f.home, 'native/memory-archive/current.json')), { code: 'ENOENT' });
});

test('large archives rotate bounded successful batches without extra planning sessions per invocation', async t => {
  const f = await fixture(t);
  let indexes = await readFile(f.paths.working, 'utf8');
  for (let i = 0; i < 105; i++) {
    const page = await f.archive.createPage({ title: `Topic ${i}`, body: `${TOPIC_MARKER}\n${'detail '.repeat(1200)}`, labels: ['pm/example'] });
    indexes += indexLine(page.number, page.title, 'Settings');
  }
  await writeFile(f.paths.working, indexes);
  const seen = new Set(); let calls = 0;
  f.io.agent = async text => {
    calls++;
    const evidence = JSON.parse(text.slice(text.lastIndexOf('\n') + 1));
    assert.ok(evidence.pages.length <= 100);
    assert.ok(Buffer.byteLength(JSON.stringify(evidence.pages)) < 610 * 1024);
    for (const page of evidence.pages) { assert.equal(seen.has(page.number), false); seen.add(page.number); }
    return JSON.stringify({ merges: [], retire: [], labels: [] });
  };
  let runs = 0, result;
  do { result = await cleanupMemory(f.home, f.io); runs++; } while (result.remaining);
  assert.ok(runs > 1);
  assert.equal(calls, runs);
  assert.equal(seen.size, 107);
});

test('another home cannot retire unindexed pages with the same authorized label', async t => {
  const f = await fixture(t);
  const foreign = await f.archive.createPage({ title: 'Other home topic', body: `${TOPIC_MARKER}\nOther home detail`, labels: ['pm/example'] });
  f.io.agent = async text => {
    assert.doesNotMatch(text, /Other home detail/);
    return JSON.stringify({ merges: [], retire: [{ page: foreign.number, reason: 'No local reference' }], labels: [] });
  };
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
  assert.equal((await f.archive.show(foreign.number)).closed, false);
});

test('minimal ownership receipts permit retiring this home’s unindexed topic pages', async t => {
  const f = await fixture(t);
  const owned = await f.archive.createPage({ title: 'Owned topic', body: 'Owned topic content without a marker.', labels: ['pm/example'] });
  await recordOwnedPage(f.home, 'example-org/archive-a', owned);
  f.io.agent = async text => {
    assert.match(text, /Owned topic content without a marker/);
    return JSON.stringify({ merges: [], retire: [{ page: owned.number, reason: 'No current index' }], labels: [] });
  };
  const result = await cleanupMemory(f.home, f.io);
  assert.equal(result.retired, 1);
  assert.match((await f.archive.show(owned.number)).body, /oxbell-uwa-retired/);
});

test('cleanup publishes read-only target caches before indexes move and rolls back failed local replacements', async t => {
  const f = await fixture(t);
  f.io.writeMemory = async (path, text, phase) => {
    if (phase === 'write') {
      const cached = await readFile(join(f.paths.root, 'agentcontext', 'uwa', 'page-1.md'), 'utf8');
      assert.ok(cached.includes(f.bodies[1]));
      if (path === f.other.longTerm) throw new Error('local write refused');
    }
    await writeFile(path, text);
  };
  const before = await readFile(f.paths.working, 'utf8');
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-write-failed' });
  assert.equal(await readFile(f.paths.working, 'utf8'), before);
  assert.match(await readFile(f.other.longTerm, 'utf8'), /UWA #2/);
  assert.doesNotMatch((await f.archive.show(2)).body, /oxbell-uwa-retired/);
});

test('retirement size is checked before indexes are withdrawn or a journal is held', async t => {
  const f = await fixture(t);
  f.fake.state.repositories[0].discussions[1].body = 'x'.repeat(63700);
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [{ page: 2, reason: 'r'.repeat(500) }], labels: [] });
  const before = await readFile(f.paths.working, 'utf8');
  const calls = f.fake.state.calls.length;
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
  assert.equal(await readFile(f.paths.working, 'utf8'), before);
  assert.equal(f.fake.state.calls.slice(calls).some(call => /Ask|Update|AddLabels|RemoveLabels|Close/.test(call.operationName)), false);
  await assert.rejects(readFile(join(f.home, 'native/memory-archive/current.json')), { code: 'ENOENT' });
});

test('cleanup rechecks the replacement under session locks before publishing indexes', async t => {
  const f = await fixture(t);
  f.io.beforeReplace = async () => { await f.archive.retirePage(1, 'Changed during cache publication'); };
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-page-changed' });
  assert.match(await readFile(f.paths.working, 'utf8'), /UWA #2/);
  assert.match(await readFile(f.other.longTerm, 'utf8'), /UWA #2/);
  assert.doesNotMatch((await f.archive.show(2)).body, /oxbell-uwa-retired/);
});

test('complete recovery evidence is bounded before any index or page change', async t => {
  const f = await fixture(t);
  const content = `${'x'.repeat(260000)}\n${indexLine(2, 'Shared reference', 'Detail')}`;
  for (let i = 0; i < 17; i++) {
    const files = await ensureRoleFolder(f.home, { id: `holder-${i}`, name: 'Saved role', role: 'Project manager', workspace: f.home });
    await writeFile(files.working, content); await writeFile(files.longTerm, content);
  }
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [{ page: 2, reason: 'Obsolete' }], labels: [] });
  const before = f.fake.state.calls.length;
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-too-large' });
  assert.equal(f.fake.state.calls.slice(before).some(call => /Ask|Update|AddLabels|RemoveLabels|Close/.test(call.operationName)), false);
  await assert.rejects(readFile(join(f.home, 'native/memory-archive/current.json')), { code: 'ENOENT' });
});

test('retiring an owned unindexed page removes caches left before an interrupted index write', async t => {
  const f = await fixture(t);
  const page = await f.archive.createPage({ title: 'Unindexed cache', body: 'Cached detail', labels: ['pm/example'] });
  await recordOwnedPage(f.home, 'example-org/archive-a', page);
  const cache = await writeTopicCache(f.home, 'example', 'example-org/archive-a', page);
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [{ page: page.number, reason: 'No current index' }], labels: [] });
  await cleanupMemory(f.home, f.io);
  await assert.rejects(readFile(cache), { code: 'ENOENT' });
  assert.equal((await f.archive.show(page.number)).closed, true);
});

test('verified retired ownership stops future reads but stale local references are still withdrawn', async t => {
  const f = await fixture(t);
  const page = await f.archive.createPage({ title: 'Owned orphan', body: 'Old detail', labels: ['pm/example'] });
  await recordOwnedPage(f.home, 'example-org/archive-a', page);
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [{ page: page.number, reason: 'No current index' }], labels: [] });
  await cleanupMemory(f.home, f.io);
  let retiredReads = 0;
  f.io.archive = { ...f.archive, show: async number => { if (number === page.number) retiredReads++; return f.archive.show(number); } };
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [], labels: [] });
  await cleanupMemory(f.home, f.io);
  assert.equal(retiredReads, 0);
  await writeFile(f.paths.longTerm, indexLine(page.number, page.title, 'Old reference'));
  await cleanupMemory(f.home, f.io);
  assert.ok(retiredReads > 0);
  assert.doesNotMatch(await readFile(f.paths.longTerm, 'utf8'), new RegExp(`UWA #${page.number}`));
});

test('long merge titles keep replacement indexes inside the native loaded prefix', async t => {
  const f = await fixture(t);
  await f.archive.updatePage(1, { title: 'A'.repeat(256), body: f.bodies[0], labels: ['pm/example'] });
  const indexes = await readFile(f.paths.working, 'utf8');
  const retained = `${'x'.repeat(64 * 1024 - Buffer.byteLength(indexes) - 20)}\n`;
  await writeFile(f.paths.working, retained + indexes);
  await cleanupMemory(f.home, f.io);
  const result = await readFile(f.paths.working, 'utf8');
  assert.match(result, /^- UWA #1/);
  assert.ok(result.endsWith(retained));
  assert.equal(result.match(/UWA #1/g).length, 2);
  assert.ok(result.lastIndexOf('UWA #1') < 64 * 1024);
});

test('a replacement index prefix that cannot fit the native loaded window refuses before any write', async t => {
  const f = await fixture(t);
  await f.archive.updatePage(1, { title: 'A'.repeat(256), body: f.bodies[0], labels: ['pm/example'] });
  const original = indexLine(1, 'Target', 'Settings') + indexLine(2, 'Source', 'c'.repeat(150)).repeat(250);
  assert.ok(Buffer.byteLength(original) < 64 * 1024);
  await writeFile(f.paths.working, original);
  const before = f.fake.state.calls.length;
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-index-too-large' });
  assert.equal(await readFile(f.paths.working, 'utf8'), original);
  assert.equal(f.fake.state.calls.slice(before).some(call => /Ask|Update|AddLabels|RemoveLabels|Close/.test(call.operationName)), false);
  await assert.rejects(readFile(join(f.home, 'native/memory-archive/current.json')), { code: 'ENOENT' });
});

test('a later pinned read completes the retired receipt after a lost reply and reviewed recovery', async t => {
  const f = await fixture(t);
  await recordOwnedPage(f.home, 'example-org/archive-a', await f.archive.show(2));
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [{ page: 2, reason: 'Obsolete' }], labels: [] });
  f.io.archive = { ...f.archive, retirePage: async (number, reason) => {
    await f.archive.retirePage(number, reason);
    throw new Error('lost retirement reply');
  } };
  await assert.rejects(cleanupMemory(f.home, f.io), /lost retirement reply/);
  const pending = await inspectMemoryRun(f.home);
  assert.equal(pending.state, 'pending');
  await clearMemoryRun(f.home, pending.run);
  let retiredReads = 0;
  f.io.archive = { ...f.archive, show: async number => { if (number === 2) retiredReads++; return f.archive.show(number); } };
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [], labels: [] });
  await cleanupMemory(f.home, f.io);
  assert.equal(retiredReads, 1);
  retiredReads = 0;
  await cleanupMemory(f.home, f.io);
  assert.equal(retiredReads, 0);
  assert.doesNotMatch(await readFile(f.paths.working, 'utf8'), /UWA #2/);
  assert.doesNotMatch(await readFile(f.other.longTerm, 'utf8'), /UWA #2/);
});

test('cleanup publishes canonical merged and retired text while retaining original remote bytes in its journal', async t => {
  const f = await fixture(t, { trimDiscussionWhitespace: true });
  const originals = [
    { title: '  Retry settings \t', body: 'Attempts: three.\r\nKeep internal spacing.\r\n \t' },
    { title: '  Retry exceptions \t', body: 'Exception: stop on refusal.\r\n \t' },
  ];
  for (let i = 0; i < originals.length; i++) Object.assign(f.fake.state.repositories[0].discussions[i], originals[i]);
  const expected = canonicalTopicBody(`${originals[0].body}\n\n## Merged page 2\n\n${originals[1].body}`);
  let readback = false;
  f.io.archive = { ...f.archive, show: async number => {
    const page = await f.archive.show(number);
    if (number === 1 && page.body === expected && !readback) {
      assert.match(await readFile(f.paths.working, 'utf8'), /UWA #2/);
      readback = true;
    }
    return page;
  } };
  const result = await cleanupMemory(f.home, f.io);
  assert.equal(readback, true);
  const merged = await f.archive.show(1), retired = await f.archive.show(2);
  assert.equal(merged.title, canonicalTopicTitle(originals[0].title));
  assert.equal(merged.body, expected);
  assert.equal(retired.title, canonicalTopicTitle(originals[1].title));
  assert.equal(retired.body, canonicalTopicBody(`${RETIRED_MARKER}\nRetired: Merged into page 1\n\n${originals[1].body}`));
  const evidence = JSON.parse(await readFile(join(f.home, result.mapping), 'utf8'));
  for (let i = 0; i < originals.length; i++) {
    const original = evidence.originalPages.find(page => page.number === i + 1);
    assert.equal(original.title, originals[i].title);
    assert.equal(original.body, originals[i].body);
  }
});

test('canonical global publication accepts only proved identical shareable raw CRLF points', async t => {
  const f = await sharedFixture(t, { fakeOptions: { trimDiscussionWhitespace: true }, lineEnding: '\r\n', tail: ' \t' });
  const before = await verifiedPagePoints(f.home, 'example-org/archive-a', await f.archive.show(1));
  assert.equal(before.points[0].text, `Attempts: three. ${SHAREABLE_MARKER} \t\r\n`);
  const result = await cleanupMemory(f.home, f.io);
  assert.equal(result.global, 1);
  const page = await f.archive.show(3);
  assert.deepEqual(page.labels, ['global']);
  assert.equal(page.body, canonicalTopicBody(page.body));
  assert.doesNotMatch(page.body, /\r/);
  assert.match(page.body, /source:example:L2:1/);
  assert.match(page.body, /source:other:L2:1/);
  for (const files of f.paths) assert.match(await readFile(files.working, 'utf8'), /UWA #3/);
});

test('text changes beyond canonical whitespace are refused before merged or global indexes move', async t => {
  for (const mode of ['merge', 'global']) {
    const f = mode === 'merge' ? await fixture(t, { trimDiscussionWhitespace: true })
      : await sharedFixture(t, { fakeOptions: { trimDiscussionWhitespace: true }, lineEnding: '\r\n' });
    const target = mode === 'merge' ? 1 : 3;
    f.fake.state.transform = (data, request) => {
      if (request.operationName === 'ArchiveUpdate' && data.data?.updateDiscussion?.discussion?.number === target) {
        data.data.updateDiscussion.discussion.body += '\nUnexpected content.';
      }
    };
    await assert.rejects(cleanupMemory(f.home, f.io));
    f.fake.state.transform = undefined;
    if (mode === 'merge') {
      assert.match(await readFile(f.paths.working, 'utf8'), /UWA #2/);
      assert.equal((await f.archive.show(2)).closed, false);
    } else {
      for (let i = 0; i < f.paths.length; i++) {
        assert.match(await readFile(f.paths[i].working, 'utf8'), new RegExp(`UWA #${i + 1}`));
        assert.equal((await f.archive.show(i + 1)).closed, false);
      }
    }
  }
});

test('retirement rejects altered readback even when the original source text remains as a substring', async t => {
  const f = await fixture(t, { trimDiscussionWhitespace: true });
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [{ page: 2, reason: 'Obsolete' }], labels: [] });
  f.io.archive = { ...f.archive, retirePage: async (number, reason) => {
    const retired = await f.archive.retirePage(number, reason);
    f.fake.state.repositories[0].discussions[number - 1].body += '\nUnexpected content.';
    return retired;
  } };
  await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-readback-failed' });
  const pending = await inspectMemoryRun(f.home);
  assert.equal(pending.state, 'pending');
  assert.doesNotMatch(await readFile(f.paths.working, 'utf8'), /UWA #2/);
});

const activityOpen = '<!-- oxbell:project-activity:v1 -->\n';
const activityClose = '<!-- /oxbell:project-activity:v1 -->\n';
const activityHeading = '## Project activity (managed by OxBell)\n';
function protectedActivityCases() {
  const content = `ACTIVITY_SENTINEL\n${indexLine(2, 'Activity pointer', 'Leave unchanged')}${indexLine(999, 'Activity-only pointer', 'Never fetch')}fixture token: ${'sk-' + 'x'.repeat(40)}\n`;
  const full = activityOpen + activityHeading + content + activityClose;
  return [
    { name: 'complete', block: full, after: false },
    { name: 'orphan-open', block: activityOpen + activityHeading + content, after: false },
    { name: 'orphan-close', block: content + activityClose, after: true },
    { name: 'repeated', block: full + '\n' + full, after: false },
    { name: 'edited', block: activityOpen + activityHeading + 'User edited this managed text.\n' + content + activityClose, after: false },
    { name: 'damaged-close', block: activityOpen + activityHeading + content + '<!-- /oxbell:project-activity:v1 --\n', after: false },
    { name: 'heading-only', block: activityHeading + content, after: true, boundary: '## Ordinary memory\n' },
  ];
}

test('cleanup ignores complete, damaged, repeated and edited activity pointers while updating safe exterior indexes', async t => {
  for (const variant of protectedActivityCases()) {
    const f = await fixture(t);
    const ordinary = await readFile(f.paths.working, 'utf8');
    await writeFile(f.paths.working, variant.after ? variant.block + (variant.boundary ?? '') + ordinary : ordinary + variant.block);
    const untouchedRole = await ensureRoleFolder(f.home, { id: 'activity-only', name: 'Saved role', role: 'Project manager', workspace: f.home });
    await writeFile(untouchedRole.working, variant.block);
    f.io.agent = async prompt => {
      assert.doesNotMatch(prompt, /ACTIVITY_SENTINEL|Activity-only pointer|fixture token/);
      return JSON.stringify({ merges: [{ target: 1, sources: [2] }], retire: [], labels: [] });
    };
    f.io.archive = { ...f.archive, show: async number => {
      assert.notEqual(number, 999, variant.name);
      return f.archive.show(number);
    } };
    const result = await cleanupMemory(f.home, f.io);
    assert.equal(result.merged, 1, variant.name);
    const text = await readFile(f.paths.working, 'utf8');
    assert.ok(text.includes(variant.block), variant.name);
    assert.match(text, /UWA #1 \| Retry settings \| covers: Refusal/, variant.name);
    assert.equal(await readFile(untouchedRole.working, 'utf8'), variant.block, variant.name);
    await assert.rejects(readFile(join(untouchedRole.root, 'agentcontext', 'uwa', 'page-1.md')), { code: 'ENOENT' });
    for (const page of f.fake.state.repositories[0].discussions) assert.doesNotMatch(page.body, /ACTIVITY_SENTINEL|Activity-only pointer|fixture token/);
    const current = JSON.parse(await readFile(join(f.home, 'native', 'memory-archive', 'current.json'), 'utf8'));
    assert.equal(current.state, 'complete', variant.name);
    const visible = referencedPages([{ id: 'example', working: text, longTerm: await readFile(f.paths.longTerm, 'utf8') }]);
    assert.equal(visible.has(1), true, variant.name);
    assert.equal(visible.has(2), false, variant.name);
    assert.equal(visible.has(999), false, variant.name);
    assert.match(await readFile(join(f.paths.root, 'agentcontext', 'uwa', 'page-1.md'), 'utf8'), /Exception: stop on refusal/);
    f.io.agent = async prompt => {
      assert.doesNotMatch(prompt, /ACTIVITY_SENTINEL|Activity-only pointer|fixture token/);
      return JSON.stringify({ merges: [], retire: [], labels: [] });
    };
    assert.equal((await cleanupMemory(f.home, f.io)).state, 'unchanged', variant.name);
    assert.ok((await readFile(f.paths.working, 'utf8')).includes(variant.block), variant.name);
  }
});

test('legacy pages containing managed activity in bodies or titles are skipped while safe pages still merge', async t => {
  for (const variant of [...protectedActivityCases(), { name: 'title', block: 'Legacy ordinary content', title: 'Project activity (managed by OxBell)' }]) {
    const f = await fixture(t);
    const page = await f.archive.createPage({ title: 'Legacy page', body: 'Legacy ordinary content', labels: ['pm/example'] });
    const stored = f.fake.state.repositories[0].discussions[page.number - 1];
    stored.body = variant.block;
    if (variant.title) stored.title = variant.title;
    await recordOwnedPage(f.home, 'example-org/archive-a', await f.archive.show(page.number));
    await writeFile(f.paths.longTerm, indexLine(page.number, 'Legacy reference', 'Do not copy activity'));
    f.io.agent = async prompt => {
      assert.doesNotMatch(prompt, /ACTIVITY_SENTINEL|Activity-only pointer|fixture token|Legacy ordinary content/);
      const evidence = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      assert.deepEqual(evidence.pages.map(item => item.number).sort(), [1, 2]);
      return JSON.stringify({ merges: [{ target: 1, sources: [2] }], retire: [], labels: [] });
    };
    await cleanupMemory(f.home, f.io);
    const after = await f.archive.show(page.number);
    assert.equal(after.body, variant.block, variant.name);
    assert.equal(after.title, variant.title ?? 'Legacy page', variant.name);
    assert.equal(after.closed, false, variant.name);
    assert.deepEqual(after.labels, ['pm/example'], variant.name);
    assert.match(await readFile(f.paths.longTerm, 'utf8'), new RegExp(`UWA #${page.number}`));
    assert.doesNotMatch((await f.archive.show(1)).body, /ACTIVITY_SENTINEL|Activity-only pointer|fixture token|Legacy ordinary content/);
  }
});

test('a damaged leading activity prefix that leaves insufficient index room is skipped while other pages are cleaned', async t => {
  for (const bytes of [64 * 1024 + 100, 64 * 1024 - 200]) {
    const f = await fixture(t);
    const block = `${'x'.repeat(bytes)}\n${activityClose}`;
    const original = block + indexLine(2, 'Keep source', 'Exterior reference');
    await writeFile(f.paths.working, original);
    const other = await readFile(f.other.longTerm, 'utf8');
    const independent = await f.archive.createPage({ title: 'Independent topic', body: 'Safe ordinary knowledge', labels: ['pm/example'] });
    await recordOwnedPage(f.home, 'example-org/archive-a', independent);
    f.io.agent = async prompt => {
      const evidence = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      assert.deepEqual(evidence.pages.map(page => page.number), [independent.number]);
      return JSON.stringify({ merges: [], retire: [{ page: independent.number, reason: 'No current index' }], labels: [] });
    };
    const result = await cleanupMemory(f.home, f.io);
    assert.equal(result.retired, 1);
    assert.equal(await readFile(f.paths.working, 'utf8'), original);
    assert.equal(await readFile(f.other.longTerm, 'utf8'), other);
    assert.equal((await f.archive.show(2)).closed, false);
    assert.equal((await f.archive.show(independent.number)).closed, true);
    assert.equal((await inspectMemoryRun(f.home)).state, 'complete');
  }
});

test('already-retired activity-bearing pages lose only ordinary exterior indexes without exposing their body', async t => {
  const f = await fixture(t);
  const block = protectedActivityCases()[0].block;
  const original = await readFile(f.paths.working, 'utf8');
  await writeFile(f.paths.working, original + block);
  const remote = f.fake.state.repositories[0].discussions[1];
  remote.body = block; remote.closed = true;
  f.io.agent = async prompt => {
    assert.doesNotMatch(prompt, /ACTIVITY_SENTINEL|Activity-only pointer|fixture token/);
    return JSON.stringify({ merges: [], retire: [], labels: [] });
  };
  const before = f.fake.state.calls.length;
  await cleanupMemory(f.home, f.io);
  const memory = { id: 'example', working: await readFile(f.paths.working, 'utf8'), longTerm: await readFile(f.paths.longTerm, 'utf8') };
  assert.ok(memory.working.includes(block));
  assert.equal(referencedPages([memory]).has(2), false);
  assert.doesNotMatch(await readFile(f.other.longTerm, 'utf8'), /UWA #2/);
  assert.equal(remote.body, block);
  assert.equal(f.fake.state.calls.slice(before).some(call => /Ask|Update|AddLabels|RemoveLabels|Close/.test(call.operationName)), false);
});

test('oversized damaged prefixes still withdraw retired exterior pointers without moving other live indexes', async t => {
  const f = await fixture(t);
  const block = `${'x'.repeat(64 * 1024 + 100)}\n${activityClose}`;
  const live = indexLine(1, 'Live topic', 'Keep this exact line');
  const retired = indexLine(2, 'Old topic', 'Withdraw this pointer');
  const separator = 'Ordinary text stays between these lines.\n';
  await writeFile(f.paths.working, block + live + separator + retired);
  f.fake.state.repositories[0].discussions[1].closed = true;
  f.io.agent = async () => { throw new Error('No editable active pages should reach the provider'); };
  const before = f.fake.state.calls.length;
  const result = await cleanupMemory(f.home, f.io);
  assert.equal(result.retired, 1);
  assert.equal(await readFile(f.paths.working, 'utf8'), block + live + separator + '- Archive reference withdrawn: page 2; topic is retired.\n');
  assert.doesNotMatch(await readFile(f.other.longTerm, 'utf8'), /UWA #2/);
  assert.equal(f.fake.state.calls.slice(before).some(call => /Ask|Update|AddLabels|RemoveLabels|Close/.test(call.operationName)), false);
  assert.equal((await f.archive.show(1)).closed, false);
  assert.equal((await inspectMemoryRun(f.home)).state, 'complete');
});


test('generated retirement reasons cannot turn ordinary indexes into a protected activity prefix', async t => {
  const f = await fixture(t);
  const before = await Promise.all([f.paths.working, f.paths.longTerm, f.other.longTerm].map(path => readFile(path, 'utf8')));
  const calls = f.fake.state.calls.length;
  for (const reason of [activityOpen.trim(), activityClose.trim(), activityHeading.trim()]) {
    f.io.agent = async () => JSON.stringify({ merges: [], retire: [{ page: 2, reason }], labels: [] });
    await assert.rejects(cleanupMemory(f.home, f.io), { code: 'memory-plan-invalid' });
    assert.equal((await inspectMemoryRun(f.home)).state, 'idle');
  }
  assert.deepEqual(await Promise.all([f.paths.working, f.paths.longTerm, f.other.longTerm].map(path => readFile(path, 'utf8'))), before);
  assert.equal(f.fake.state.calls.slice(calls).some(call => /Ask|Update|AddLabels|RemoveLabels|Close/.test(call.operationName)), false);
  assert.equal((await f.archive.show(2)).closed, false);
});
