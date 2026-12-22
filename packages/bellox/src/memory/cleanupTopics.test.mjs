import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeGitHub } from '../archive/fake-github.mjs';
import { createArchive } from '../../dist/archive/index.js';
import { cleanupMemory } from '../../dist/memory/cleanupTopics.js';
import { ensureRoleFolder } from '../../dist/memory/roles.js';
import { TOPIC_MARKER, indexLine } from '../../dist/memory/topics.js';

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
test('indexed page missing labels can be repaired without exporting other-seat index text', async t => {
  const f = await fixture(t);
  f.fake.state.repositories[0].discussions[1].labelIds = [];
  f.io.agent = async text => {
    assert.match(text, /Retry exceptions/);
    assert.doesNotMatch(text, /Private unrelated index/);
    return JSON.stringify({ merges: [], retire: [], labels: [{ page: 2, labels: ['global'] }] });
  };
  await cleanupMemory(f.home, f.io);
  assert.deepEqual((await f.archive.show(2)).labels, ['global']);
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
test('explicit obsolete retirement retains body and marks all existing indexes', async t => {
  const f = await fixture(t);
  f.io.agent = async () => JSON.stringify({ merges: [], retire: [{ page: 2, reason: 'A current verified setting replaces this procedure' }], labels: [] });
  const result = await cleanupMemory(f.home, f.io);
  assert.equal(result.retired, 1);
  assert.ok((await f.archive.show(2)).body.includes(f.bodies[1]));
  assert.match(await readFile(f.other.longTerm, 'utf8'), /\[retired: A current verified setting/);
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
