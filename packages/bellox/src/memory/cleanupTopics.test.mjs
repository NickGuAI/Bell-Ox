import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeGitHub } from '../archive/fake-github.mjs';
import { createArchive } from '../../dist/archive/index.js';
import { archiveMemory } from '../../dist/memory/archiveTopics.js';
import { cleanupMemory } from '../../dist/memory/cleanupTopics.js';
import { ensureRoleFolder } from '../../dist/memory/roles.js';
import { SHAREABLE_MARKER, TOPIC_MARKER, indexLine } from '../../dist/memory/topics.js';

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'bellox-cleanup-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token',
    googleAccount: 'owner@example.test', memory: { repository: 'example-org/archive-a', labels: ['pm/example', 'global'] } };
  await writeFile(join(home, 'archive.json'), JSON.stringify(config));
  const paths = await ensureRoleFolder(home, { id: 'example', name: 'Example', role: 'Project manager', workspace: home });
  const other = await ensureRoleFolder(home, { id: 'other', name: 'Other', role: 'Project manager', workspace: home });
  const fake = await fakeGitHub(t);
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
  assert.match((await f.archive.show(2)).body, /bellox-uwa-retired/);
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
  assert.doesNotMatch((await f.archive.show(2)).body, /bellox-uwa-retired/);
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
  assert.doesNotMatch((await f.archive.show(2)).body, /bellox-uwa-retired/);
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
  assert.doesNotMatch((await f.archive.show(2)).body, /bellox-uwa-retired/);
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

async function sharedFixture(t, { roles = ['example', 'other'], shared = [true, true], secondText = 'Attempts: three.' } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'bellox-shareable-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const fake = await fakeGitHub(t), archive = createArchive(fake.options);
  const config = { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token',
    googleAccount: 'owner@example.test', memory: { repository: 'example-org/archive-a', labels: [...new Set(roles.map(role => `pm/${role}`)), 'global'] } };
  await writeFile(join(home, 'archive.json'), JSON.stringify(config));
  const paths = [];
  for (let i = 0; i < roles.length; i++) {
    const role = roles[i];
    const files = await ensureRoleFolder(home, { id: role, name: role, role: 'Project manager', workspace: home });
    await writeFile(files.working, `${i ? secondText : 'Attempts: three.'}${shared[i] ? ` ${SHAREABLE_MARKER}` : ''}\n`);
    await archiveMemory(home, role, { archive, agent: async () => JSON.stringify({ topics: [{ title: `Private title for ${role}`,
      summary: `Private summary for ${role}`, label: `pm/${role}`, lines: [{ file: 'working', line: 1 }] }] }) });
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
  for (const number of [1, 2]) assert.match((await f.archive.show(number)).body, /bellox-uwa-retired/);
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
      assert.doesNotMatch((await f.archive.show(i + 1)).body, /bellox-uwa-retired/);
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
  assert.match((await f.archive.show(2)).body, /bellox-uwa-retired/);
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
  const home = await realpath(await mkdtemp(join(tmpdir(), 'bellox-empty-cleanup-')));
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
  assert.doesNotMatch((await f.archive.show(1)).body, /bellox-uwa-retired/);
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
