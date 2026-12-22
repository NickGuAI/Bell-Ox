import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, realpath, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeGitHub } from '../archive/fake-github.mjs';
import { createArchive } from '../../dist/archive/index.js';
import { archiveMemory, archiveScheduledMemory } from '../../dist/memory/archiveTopics.js';
import { ensureRoleFolder } from '../../dist/memory/roles.js';
import { nativeMemoryRoleId } from '../../dist/native/roleMemory.js';
import { archivePoint, SHAREABLE_MARKER, verifiedPagePoints } from '../../dist/memory/topics.js';

const config = { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token',
  googleAccount: 'owner@example.test', memory: { repository: 'example-org/archive-a', labels: ['pm/example', 'global'] } };
const plan = { topics: [{ title: 'Retry settings', summary: 'Exact attempts and exceptions', label: 'pm/example', lines: [{ file: 'working', line: 2 }, { file: 'longTerm', line: 1 }] }] };
async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'bellox-topic-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(join(home, 'archive.json'), JSON.stringify(config));
  const paths = await ensureRoleFolder(home, { id: 'example', name: 'Example', role: 'Project manager', workspace: home });
  await writeFile(paths.working, 'Keep the principle.\nRetries: exactly three.\n');
  await writeFile(paths.longTerm, 'Exception: stop on refusal.\nKeep a repeated rule.\n');
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  let calls = 0;
  const io = { archive, agent: async () => { calls++; return JSON.stringify(plan); } };
  return { home, paths, fake, archive, io, calls: () => calls };
}
test('exact source lines leave memory only after real fake GitHub page reads back, with full mapping and one agent', async t => {
  const f = await fixture(t);
  let readbacks = 0;
  const show = f.archive.show;
  f.io.archive = { ...f.archive, show: async ref => {
    if (!readbacks) assert.match(await readFile(f.paths.working, 'utf8'), /Retries: exactly three/);
    readbacks++;
    return show(ref);
  } };
  const result = await archiveMemory(f.home, 'example', f.io);
  assert.equal(result.removedLines, 2);
  assert.equal(f.calls(), 1);
  assert.equal(readbacks, 4);
  assert.equal(await readFile(f.paths.working, 'utf8'), 'Keep the principle.\n- UWA #1 | Retry settings | covers: Exact attempts and exceptions\n');
  assert.equal(await readFile(f.paths.longTerm, 'utf8'), 'Keep a repeated rule.\n');
  const page = await f.archive.show(1);
  assert.match(page.body, /\[source:example:L2:2\]\nRetries: exactly three\./);
  assert.match(page.body, /\[source:example:L3:1\]\nException: stop on refusal\./);
  assert.deepEqual(page.labels, ['pm/example']);
  const mapping = JSON.parse(await readFile(join(f.home, result.mapping), 'utf8'));
  assert.equal(mapping.state, 'complete');
  assert.deepEqual(mapping.mapping.map(x => [x.file, x.line, x.page, x.text]), [
    ['working', 2, 1, 'Retries: exactly three.\n'], ['longTerm', 1, 1, 'Exception: stop on refusal.\n'],
  ]);
});
test('a committed remote write with lost response preserves both local files and blocks replay', async t => {
  const f = await fixture(t);
  const originals = await Promise.all([f.paths.working, f.paths.longTerm].map(path => readFile(path, 'utf8')));
  f.io.archive = { ...f.archive, createPage: async input => { await f.archive.createPage(input); throw new Error('uncertain'); } };
  await assert.rejects(archiveMemory(f.home, 'example', f.io));
  assert.deepEqual(await Promise.all([f.paths.working, f.paths.longTerm].map(path => readFile(path, 'utf8'))), originals);
  assert.equal(f.fake.state.repositories[0].discussions.length, 1);
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-uncertain' });
  assert.equal(f.calls(), 1);
  assert.equal(f.fake.state.repositories[0].discussions.length, 1);
});
test('wrong readback keeps originals, mapping records only verified pages', async t => {
  const f = await fixture(t);
  f.io.archive = { ...f.archive, show: async ref => ({ ...await f.archive.show(ref), body: 'different' }) };
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-readback-failed' });
  assert.match(await readFile(f.paths.working, 'utf8'), /Retries: exactly three/);
  assert.match(await readFile(f.paths.longTerm, 'utf8'), /Exception: stop/);
});
test('absent or foreign opt-in refuses before memory, provider or archive access', async t => {
  const f = await fixture(t);
  for (const memory of [undefined, { repository: 'example-org/archive-b', labels: ['pm/example'] }]) {
    await writeFile(join(f.home, 'archive.json'), JSON.stringify({ ...config, memory }));
    await assert.rejects(archiveMemory(f.home, 'example', f.io));
  }
  assert.equal(f.calls(), 0);
  assert.equal(f.fake.state.calls.length, 0);
});
test('secret or invalid UTF-8 stops before the agent and network', async t => {
  const f = await fixture(t);
  for (const bytes of [Buffer.from('password=fixture-value\n'), Buffer.from([0xff, 10])]) {
    await writeFile(f.paths.working, bytes);
    await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-secret' });
    assert.deepEqual(await readFile(f.paths.working), bytes);
  }
  assert.equal(f.calls(), 0);
  assert.equal(f.fake.state.calls.length, 0);
});
test('duplicate, foreign-label, invalid-line and index-line plans never write', async t => {
  const f = await fixture(t);
  const original = plan.topics[0];
  for (const topic of [
    { ...original, label: 'pm/another' },
    { ...original, lines: [{ file: 'working', line: 999 }] },
    { ...original, lines: [{ file: 'working', line: 2 }, { file: 'working', line: 2 }] },
  ]) {
    f.io.agent = async () => JSON.stringify({ topics: [topic] });
    await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-plan-invalid' });
  }
  assert.equal(f.fake.state.calls.length, 0);
  assert.deepEqual((await readdir(join(f.home, 'native', 'memory-archive'))).filter(name => name.endsWith('.json')), []);
});
test('source changed during remote readback is not overwritten', async t => {
  const f = await fixture(t);
  f.io.archive = { ...f.archive, show: async ref => {
    const page = await f.archive.show(ref);
    await writeFile(f.paths.working, 'Owner changed this line.\n');
    return page;
  } };
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-changed' });
  assert.equal(await readFile(f.paths.working, 'utf8'), 'Owner changed this line.\n');
  assert.match(await readFile(f.paths.longTerm, 'utf8'), /Exception: stop/);
});
test('an unsupported long project label stops before provider, memory or network access', async t => {
  const f = await fixture(t);
  await assert.rejects(archiveMemory(f.home, 'x'.repeat(48), f.io), { code: 'memory-label-unsupported' });
  assert.equal(f.calls(), 0);
  assert.equal(f.fake.state.calls.length, 0);
});

test('a project cannot choose global even when the owner allows both labels', async t => {
  const f = await fixture(t);
  f.io.agent = async prompt => {
    const input = JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(input.labels, ['pm/example']);
    return JSON.stringify({ topics: [{ ...plan.topics[0], label: 'global' }] });
  };
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-plan-invalid' });
  assert.equal(f.fake.state.calls.length, 0);
  assert.match(await readFile(f.paths.working, 'utf8'), /Retries: exactly three/);
});
test('shareable point evidence comes from its exact original source line, never neighboring lines or model fields', async t => {
  const f = await fixture(t);
  await writeFile(f.paths.working, `Keep the principle.\nRetries: exactly three. ${SHAREABLE_MARKER}\n`);
  const result = await archiveMemory(f.home, 'example', f.io);
  const page = await f.archive.show(1);
  const proof = await verifiedPagePoints(f.home, config.memory.repository, page);
  assert.ok(proof);
  assert.equal(proof.label, 'pm/example');
  assert.deepEqual(proof.points.map(point => point.shareable), [true, false]);
  const mapping = JSON.parse(await readFile(join(f.home, result.mapping), 'utf8'));
  assert.deepEqual(mapping.mapping.map(point => point.shareable), [true, false]);
  assert.ok(mapping.mapping.every(point => point.id.startsWith(mapping.run)));
  assert.equal(await verifiedPagePoints(f.home, config.memory.repository, { ...page, body: page.body.replace('"shareable":false', '"shareable":true') }), undefined);
  assert.equal(await verifiedPagePoints(f.home, config.memory.repository, { ...page, closed: true }), undefined);
  assert.equal(await verifiedPagePoints(f.home, 'example-org/archive-b', page), undefined);
  mapping.original.working = mapping.original.working.replace(SHAREABLE_MARKER, '');
  await writeFile(join(f.home, result.mapping), JSON.stringify(mapping));
  assert.equal(await verifiedPagePoints(f.home, config.memory.repository, page), undefined);
});
test('model supplied shareability is rejected and a marker on another line does not authorize this point', async t => {
  const f = await fixture(t);
  f.io.agent = async () => JSON.stringify({ topics: [{ ...plan.topics[0], lines: [{ file: 'working', line: 2, shareable: true }] }] });
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-plan-invalid' });
  assert.equal(f.fake.state.calls.length, 0);
  await writeFile(f.paths.working, `${SHAREABLE_MARKER}\nRetries: exactly three.\n`);
  f.io.agent = async () => JSON.stringify(plan);
  await archiveMemory(f.home, 'example', f.io);
  const proof = await verifiedPagePoints(f.home, config.memory.repository, await f.archive.show(1));
  assert.deepEqual(proof.points.map(point => point.shareable), [false, false]);
});
test('retired create responses never authorize removing local lines', async t => {
  const f = await fixture(t);
  f.io.archive = { ...f.archive, createPage: async input => ({ ...await f.archive.createPage(input), closed: true }) };
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-readback-failed' });
  assert.match(await readFile(f.paths.working, 'utf8'), /Retries: exactly three/);
  assert.match(await readFile(f.paths.longTerm, 'utf8'), /Exception: stop/);
});
test('scheduled archive skips absent opt-in and absent authorized seats without creating startup state', async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'bellox-scheduled-empty-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const io = { agent: async () => { assert.fail('No provider should run'); } };
  assert.equal((await archiveScheduledMemory(home, io)).state, 'disabled');
  assert.deepEqual(await readdir(home), []);
  await writeFile(join(home, 'archive.json'), JSON.stringify({ ...config, memory: { ...config.memory, labels: ['pm/missing'] } }));
  assert.equal((await archiveScheduledMemory(home, io)).seats, 0);
  assert.deepEqual(await readdir(home), ['archive.json']);
});
test('scheduled archive visits only existing opted-in legacy and native seats, with no unauthorized source read', async t => {
  const f = await fixture(t);
  await writeFile(join(f.home, 'archive.json'), JSON.stringify({ ...config, memory: { ...config.memory, labels: ['pm/example', 'pm/missing'] } }));
  const native = await ensureRoleFolder(f.home, { id: nativeMemoryRoleId('example'), name: 'Native example', role: 'Project manager', workspace: f.home });
  await writeFile(native.working, 'Keep the principle.\nRetries: exactly three.\n');
  await writeFile(native.longTerm, 'Exception: stop on refusal.\nKeep the rule.\n');
  const unauthorized = await ensureRoleFolder(f.home, { id: 'other', name: 'Other', role: 'Project manager', workspace: f.home });
  await writeFile(unauthorized.working, 'password=fixture-private-value\n');
  const result = await archiveScheduledMemory(f.home, f.io);
  assert.equal(result.seats, 2);
  assert.equal(result.pages, 2);
  assert.equal(f.calls(), 2);
  assert.equal(f.fake.state.repositories[0].discussions.length, 2);
  assert.equal(await readFile(unauthorized.working, 'utf8'), 'password=fixture-private-value\n');
  assert.equal((await readdir(join(f.home, 'commanders'))).includes('missing'), false);
});
test('scheduled archive stops on failure before visiting later authorized seats', async t => {
  const f = await fixture(t);
  await writeFile(join(f.home, 'archive.json'), JSON.stringify({ ...config, memory: { ...config.memory, labels: ['pm/example', 'pm/later'] } }));
  const later = await ensureRoleFolder(f.home, { id: 'later', name: 'Later', role: 'Project manager', workspace: f.home });
  await writeFile(later.working, 'Keep later detail.\n');
  f.io.archive = { ...f.archive, createPage: async input => { await f.archive.createPage(input); throw new Error('unclear'); } };
  await assert.rejects(archiveScheduledMemory(f.home, f.io));
  assert.equal(f.calls(), 1);
  assert.equal(await readFile(later.working, 'utf8'), 'Keep later detail.\n');
});

test('only a nonempty point followed by an exact trailing marker grants shareability', () => {
  for (const text of [SHAREABLE_MARKER, `   ${SHAREABLE_MARKER}\n`, `The syntax is \`${SHAREABLE_MARKER}\`.\n`, `${SHAREABLE_MARKER} then more text.\n`]) {
    assert.equal(archivePoint('fixture-run', 'example', 'pm/example', 'working', 1, text).shareable, false);
  }
  assert.equal(archivePoint('fixture-run', 'example', 'pm/example', 'working', 1, `Retry exactly three times. ${SHAREABLE_MARKER}\n`).shareable, true);
});

test('an earlier topic retiring while a later topic is created prevents all local replacement', async t => {
  const f = await fixture(t);
  f.io.agent = async () => JSON.stringify({ topics: [
    { ...plan.topics[0], lines: [{ file: 'working', line: 2 }] },
    { ...plan.topics[0], title: 'Refusal exception', lines: [{ file: 'longTerm', line: 1 }] },
  ] });
  f.io.archive = { ...f.archive, createPage: async input => {
    const page = await f.archive.createPage(input);
    if (page.number === 2) await f.archive.retirePage(1, 'Retired during fixture maintenance');
    return page;
  } };
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-readback-failed' });
  assert.match(await readFile(f.paths.working, 'utf8'), /Retries: exactly three/);
  assert.match(await readFile(f.paths.longTerm, 'utf8'), /Exception: stop/);
});

test('a readback with an unexpected global scope keeps project memory local', async t => {
  const f = await fixture(t);
  f.io.archive = { ...f.archive, show: async ref => ({ ...await f.archive.show(ref), labels: ['pm/example', 'global'] }) };
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-readback-failed' });
  assert.match(await readFile(f.paths.working, 'utf8'), /Retries: exactly three/);
});
