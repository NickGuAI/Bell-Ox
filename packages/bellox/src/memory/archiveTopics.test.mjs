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
import { archivePoint, allSnapshots, inspectMemoryRun, clearMemoryRun, organizeMemoryIndexes, recordRetiredPage, recordPointProof, ownedPageNumbers, SHAREABLE_MARKER, verifiedPagePoints, memoryLinePrefix, managedMemoryLines, memoryIndexSpace, referencedPages, sourceLines, noSecretsInMemoryEvidence } from '../../dist/memory/topics.js';

const config = { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token',
  googleAccount: 'owner@example.test', memory: { repository: 'example-org/archive-a', labels: ['pm/example', 'global'] } };
const plan = { topics: [{ title: 'Retry settings', summary: 'Exact attempts and exceptions', label: 'pm/example', lines: [{ file: 'working', n: 2, prefix: 'Retries: exactly three.' }, { file: 'longTerm', n: 1, prefix: 'Exception: stop on refusal.' }] }] };
async function fixture(t, fakeOptions) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'bellox-topic-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(join(home, 'archive.json'), JSON.stringify(config));
  const paths = await ensureRoleFolder(home, { id: 'example', name: 'Example', role: 'Project manager', workspace: home });
  await writeFile(paths.working, 'Keep the principle.\nRetries: exactly three.\n');
  await writeFile(paths.longTerm, 'Exception: stop on refusal.\nKeep a repeated rule.\n');
  const fake = await fakeGitHub(t, fakeOptions);
  const archive = createArchive(fake.options);
  let calls = 0;
  const io = { archive, agent: async prompt => {
    calls++; const input = JSON.parse(prompt.split('\n').at(-1));
    return JSON.stringify({ topics: plan.topics.map(topic => ({ ...topic, lines: topic.lines.map(point => {
      const chosen = input.lines[point.file].find(line => line.n === point.n);
      return { file: point.file, n: chosen.n, prefix: chosen.prefix };
    }) })) });
  } };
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
  assert.equal(readbacks, 3);
  assert.equal(await readFile(f.paths.working, 'utf8'), '- UWA #1 | Retry settings | covers: Exact attempts and exceptions\n\nKeep the principle.\n');
  assert.equal(await readFile(f.paths.longTerm, 'utf8'), '- UWA #1 | Retry settings | covers: Exact attempts and exceptions\n\nKeep a repeated rule.\n');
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
  assert.ok(f.fake.state.calls.every(call => call.operationName === 'ArchiveScope'));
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
    { ...original, lines: [{ file: 'working', n: 999 }] },
    { ...original, lines: [{ file: 'working', n: 2, prefix: 'Retries: exactly three.' }, { file: 'working', n: 2, prefix: 'Retries: exactly three.' }] },
  ]) {
    f.io.agent = async () => JSON.stringify({ topics: [topic] });
    await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-plan-invalid' });
  }
  assert.ok(f.fake.state.calls.every(call => call.operationName === 'ArchiveScope'));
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
  assert.ok(f.fake.state.calls.every(call => call.operationName === 'ArchiveScope'));
});

test('a project cannot choose global even when the owner allows both labels', async t => {
  const f = await fixture(t);
  f.io.agent = async prompt => {
    const input = JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(input.labels, ['pm/example']);
    return JSON.stringify({ topics: [{ ...plan.topics[0], label: 'global' }] });
  };
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-plan-invalid' });
  assert.ok(f.fake.state.calls.every(call => call.operationName === 'ArchiveScope'));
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
  assert.ok(await verifiedPagePoints(f.home, config.memory.repository, page)); // Compact source proof is independent of full-journal retention.
});
test('model supplied shareability is rejected and a marker on another line does not authorize this point', async t => {
  const f = await fixture(t);
  f.io.agent = async () => JSON.stringify({ topics: [{ ...plan.topics[0], lines: [{ file: 'working', n: 2, shareable: true }] }] });
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-plan-invalid' });
  assert.ok(f.fake.state.calls.every(call => call.operationName === 'ArchiveScope'));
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
  const { withSessionLock } = await import('../../dist/native/store.js');
  const { writeNativeFile } = await import('../../dist/native/nativeMemoryFiles.js');
  let lockedWrites = 0;
  f.io.writeMemory = async (path, text, phase) => {
    if (phase === 'write') { await assert.rejects(withSessionLock(f.home, 'example', async () => {}), { code: 'busy' }); lockedWrites++; }
    await writeNativeFile(path, text);
  };
  const result = await archiveScheduledMemory(f.home, f.io);
  assert.equal(lockedWrites, 4);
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
    { ...plan.topics[0], lines: [{ file: 'working', n: 2, prefix: 'Retries: exactly three.' }] },
    { ...plan.topics[0], title: 'Refusal exception', lines: [{ file: 'longTerm', n: 1, prefix: 'Exception: stop on refusal.' }] },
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
test('numbered input and an exact echoed prefix prevent off-by-one removal', async t => {
  const f = await fixture(t);
  f.io.agent = async prompt => {
    const input = JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(input.lines.working[1], { n: 2, text: 'Retries: exactly three.\n', prefix: 'Retries: exactly three.' });
    return JSON.stringify({ topics: [{ ...plan.topics[0], lines: [{ file: 'working', n: 1, prefix: 'Retries: exactly three.' }] }] });
  };
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-plan-invalid' });
  assert.equal((await inspectMemoryRun(f.home)).state, 'idle');
  assert.equal(f.fake.state.repositories[0].discussions.length, 0);
  assert.equal(await readFile(f.paths.working, 'utf8'), 'Keep the principle.\nRetries: exactly three.\n');
});
test('Unicode prefixes are supplied as whole code points and copied verbatim with n', async t => {
  const f = await fixture(t);
  const prefix = `${'界'.repeat(39)}🚀`, selected = `${prefix} retry detail. \t\r\n`;
  await writeFile(f.paths.working, `Keep the principle.\n${selected}`);
  await writeFile(f.paths.longTerm, 'Keep a repeated rule.\n');
  assert.equal(memoryLinePrefix(selected), prefix);
  assert.equal(Array.from(memoryLinePrefix(selected)).length, 40);
  assert.equal(memoryLinePrefix('🚀🚀 detail. \t\r\n'), '🚀🚀 detail.');
  f.io.agent = async prompt => {
    const input = JSON.parse(prompt.split('\n').at(-1));
    const chosen = input.lines.working.find(line => line.n === 2);
    assert.deepEqual(chosen, { n: 2, text: selected, prefix });
    return JSON.stringify({ topics: [{ ...plan.topics[0], lines: [{ file: 'working', n: chosen.n, prefix: chosen.prefix }] }] });
  };
  const result = await archiveMemory(f.home, 'example', f.io);
  assert.equal(result.removedLines, 1);
  const journal = JSON.parse(await readFile(join(f.home, result.mapping), 'utf8'));
  assert.equal(journal.mapping[0].text, selected);
  assert.equal(journal.mapping[0].line, 2);
  assert.ok((await f.archive.show(1)).body.endsWith(`${prefix} retry detail.`));
});
test('truncated astral prefixes, renamed n and cross-file echoes fail before writes', async t => {
  const f = await fixture(t);
  const selected = `${'界'.repeat(39)}🚀 retry detail.\n`, original = `Keep the principle.\n${selected}`;
  await writeFile(f.paths.working, original);
  for (const point of [
    { file: 'working', n: 2, prefix: selected.trimEnd().slice(0, 40) },
    { file: 'working', line: 2, prefix: memoryLinePrefix(selected) },
    { file: 'working', n: '2', prefix: memoryLinePrefix(selected) },
    { file: 'working', n: 2, prefix: plan.topics[0].lines[1].prefix },
    { file: 'longTerm', n: 1, prefix: memoryLinePrefix(selected) },
  ]) {
    f.io.agent = async () => JSON.stringify({ topics: [{ ...plan.topics[0], lines: [point] }] });
    await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-plan-invalid' });
    assert.equal((await inspectMemoryRun(f.home)).state, 'idle');
  }
  assert.equal(f.fake.state.repositories[0].discussions.length, 0);
  assert.equal(await readFile(f.paths.working, 'utf8'), original);
});
test('server whitespace trimming agrees with canonical text while CRLF source proof stays exact', async t => {
  const f = await fixture(t, { trimDiscussionWhitespace: true });
  const selected = `Retries: exactly three. ${SHAREABLE_MARKER} \t\r\n`;
  const finalSelected = 'Exception: stop on refusal. \t\r\n';
  const originals = { working: `Keep the principle.\r\n${selected}`, longTerm: `${finalSelected}Keep a repeated rule.\r\n` };
  await writeFile(f.paths.working, originals.working);
  await writeFile(f.paths.longTerm, originals.longTerm);
  const agent = f.io.agent;
  f.io.agent = async prompt => {
    const result = JSON.parse(await agent(prompt));
    result.topics[0].title = '  Retry settings  ';
    return JSON.stringify(result);
  };
  f.io.archive = { ...f.archive, createPage: async input => {
    assert.equal(input.title, 'Retry settings');
    assert.equal(input.body.includes('\r'), false);
    assert.equal(input.body, input.body.trimEnd());
    const names = await readdir(join(f.home, 'native', 'memory-archive'));
    const intent = JSON.parse(await readFile(join(f.home, 'native', 'memory-archive', names.find(name => /^[a-f0-9-]{36}\.json$/.test(name))), 'utf8'));
    assert.equal(intent.topics[0].body, input.body);
    assert.equal(intent.topics[0].title, input.title);
    assert.equal(intent.original.working, originals.working);
    return f.archive.createPage(input);
  } };
  const result = await archiveMemory(f.home, 'example', f.io);
  const page = await f.archive.show(1);
  assert.equal(result.removedLines, 2);
  assert.equal(page.title, 'Retry settings');
  assert.ok(page.body.endsWith('Exception: stop on refusal.'));
  const journal = JSON.parse(await readFile(join(f.home, result.mapping), 'utf8'));
  assert.equal(journal.original.working, originals.working);
  assert.equal(journal.original.longTerm, originals.longTerm);
  assert.deepEqual(journal.mapping.map(point => point.text), [selected, finalSelected]);
  assert.equal(journal.topics[0].body, page.body);
  const proof = await verifiedPagePoints(f.home, config.memory.repository, page);
  assert.deepEqual(proof.points.map(point => point.text), [selected, finalSelected]);
  assert.deepEqual(proof.points.map(point => point.shareable), [true, false]);
  for (const body of [`${page.body}\n`, page.body.replace('exactly three.', 'exactly four.')]) {
    assert.equal(await verifiedPagePoints(f.home, config.memory.repository, { ...page, body }), undefined);
  }
  const proofFolder = join(f.home, 'native', 'memory-archive', 'proofs');
  for (const name of await readdir(proofFolder)) await rm(join(proofFolder, name));
  assert.deepEqual(await verifiedPagePoints(f.home, config.memory.repository, page), proof);
  assert.equal(await verifiedPagePoints(f.home, config.memory.repository, { ...page, body: `${page.body}\n` }), undefined);
});
test('a real server content change fails exact canonical readback and keeps both local layers', async t => {
  const f = await fixture(t, { trimDiscussionWhitespace: true });
  const originals = await Promise.all([f.paths.working, f.paths.longTerm].map(path => readFile(path, 'utf8')));
  f.fake.state.transform = (data, request) => {
    if (request.operationName === 'ArchiveUpdate') {
      const discussion = f.fake.state.repositories[0].discussions[0];
      discussion.body = discussion.body.replace('Retries: exactly three.', 'Retries: exactly four.');
      data.data.updateDiscussion.discussion.body = discussion.body;
    }
    return data;
  };
  await assert.rejects(archiveMemory(f.home, 'example', f.io));
  assert.deepEqual(await Promise.all([f.paths.working, f.paths.longTerm].map(path => readFile(path, 'utf8'))), originals);
  assert.equal((await inspectMemoryRun(f.home)).state, 'pending');
  assert.equal(await verifiedPagePoints(f.home, config.memory.repository, await f.archive.show(1)), undefined);
});
test('all managed activity lines including markers and heading are unselectable', async t => {
  const f = await fixture(t);
  const text = '<!-- bellox:project-activity:v1 -->\n## Project activity (managed by BellOx)\n- A managed fixture activity.\n<!-- /bellox:project-activity:v1 -->\n';
  await writeFile(f.paths.working, text);
  for (let n = 1; n <= 4; n++) {
    f.io.agent = async prompt => {
      const input = JSON.parse(prompt.split('\n').at(-1));
      assert.deepEqual(input.lines.working, []);
      return JSON.stringify({ topics: [{ ...plan.topics[0], lines: [{ file: 'working', n, prefix: memoryLinePrefix(sourceLines(text)[n - 1]) }] }] });
    };
    await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-plan-invalid' });
    assert.equal(await readFile(f.paths.working, 'utf8'), text);
  }
  assert.equal((await inspectMemoryRun(f.home)).state, 'idle');
  assert.equal(f.fake.state.repositories[0].discussions.length, 0);
});
test('complete, damaged and edited activity stays local while safe outside lines archive', async t => {
  const open = '<!-- bellox:project-activity:v1 -->\r\n', close = '<!-- /bellox:project-activity:v1 -->\r\n';
  const heading = '## Project activity (managed by BellOx)\r\n';
  const sentinel = 'Edited activity sentinel. password=activity-fixture-only\r\n- UWA #900 | Protected fixture | covers: Opaque history\r\nUWA #not-an-index\r\n';
  const safeBefore = 'Safe detail before: three retries.\r\n', safeAfter = 'Safe detail after: stop on refusal.\r\n';
  const cases = {
    complete: `${safeBefore}${open}${heading}${sentinel}${close}${safeAfter}`,
    orphanOpening: `${safeBefore}${open}${heading}${sentinel}`,
    orphanClosing: `${sentinel}${close}${safeAfter}`,
    nestedRepeated: `${safeBefore}${open}${open}${heading}${sentinel}${close}${close}${safeAfter}`,
    orphanRepeated: `${safeBefore}${open}${open}${sentinel}${close}`,
    repeatedClosing: `${sentinel}${close}Opaque between closers.\r\n${close}${safeAfter}`,
    editedEntries: `${safeBefore}${open}Edited heading without its usual form.\r\n${sentinel}${close}${safeAfter}`,
    oldHeadingOnly: `${safeBefore}${heading}${sentinel}## Safe notes\r\n${safeAfter}`,
    noBlock: `${safeBefore}${safeAfter}`,
  };
  for (const [name, text] of Object.entries(cases)) await t.test(name, async subtest => {
    const f = await fixture(subtest);
    await writeFile(f.paths.working, text);
    await writeFile(f.paths.longTerm, 'Keep the repeated rule.\n');
    const protectedNumbers = managedMemoryLines(text);
    const protectedText = sourceLines(text).filter((_, i) => protectedNumbers.has(i + 1)).join('');
    let offered;
    f.io.agent = async prompt => {
      const input = JSON.parse(prompt.split('\n').at(-1));
      assert.equal(prompt.includes('activity-fixture-only'), false);
      assert.equal(prompt.includes('Edited activity sentinel.'), false);
      assert.equal(prompt.includes('<!-- bellox:project-activity:v1 -->'), false);
      assert.equal(prompt.includes('<!-- /bellox:project-activity:v1 -->'), false);
      assert.deepEqual(input.lines.working, sourceLines(text).flatMap((line, i) => protectedNumbers.has(i + 1) ? [] : [{ n: i + 1, text: line, prefix: memoryLinePrefix(line) }]));
      offered = input.lines.working.filter(line => line.text.startsWith('Safe detail '));
      assert.ok(offered.length > 0);
      return JSON.stringify({ topics: [{ ...plan.topics[0], lines: offered.map(line => ({ file: 'working', n: line.n, prefix: line.prefix })) }] });
    };
    const result = await archiveMemory(f.home, 'example', f.io);
    assert.equal(result.removedLines, offered.length);
    assert.equal((await inspectMemoryRun(f.home)).state, 'complete');
    const current = await readFile(f.paths.working, 'utf8');
    const currentProtected = managedMemoryLines(current);
    assert.equal(sourceLines(current).filter((_, i) => currentProtected.has(i + 1)).join(''), protectedText);
    assert.deepEqual([...referencedPages([{ id: 'example', working: current, longTerm: '' }])], [1]);
    assert.equal(organizeMemoryIndexes(current), current);
    const page = await f.archive.show(1);
    assert.equal(page.body.includes('activity-fixture-only'), false);
    assert.equal(page.body.includes('Edited activity sentinel.'), false);
    assert.equal(page.body.includes('UWA #900'), false);
    assert.ok(offered.every(line => page.body.includes(line.text.trimEnd())));
    assert.equal(JSON.stringify(f.fake.state.calls).includes('activity-fixture-only'), false);
    const journal = JSON.parse(await readFile(join(f.home, result.mapping), 'utf8'));
    assert.equal(journal.original.working, text);
    assert.deepEqual(journal.mapping.map(point => point.text), offered.map(line => line.text));
    const proofFolder = join(f.home, 'native', 'memory-archive', 'proofs');
    for (const file of await readdir(proofFolder)) await rm(join(proofFolder, file));
    assert.equal((await verifiedPagePoints(f.home, config.memory.repository, page)).points.length, offered.length);
  });
});
test('orphan-close activity preserves indexes outside its range across another archive pass', async t => {
  const f = await fixture(t);
  const protectedText = 'Opaque activity. password=activity-fixture-only\r\n- UWA #900 | Opaque | covers: Opaque\r\n<!-- /bellox:project-activity:v1 -->\r\n';
  await writeFile(f.paths.working, `${protectedText}Detail round 1.\n`);
  await writeFile(f.paths.longTerm, 'Keep the repeated rule.\n');
  for (let round = 1; round <= 2; round++) {
    if (round === 2) await writeFile(f.paths.working, `${await readFile(f.paths.working, 'utf8')}Detail round 2.\n`);
    f.io.agent = async prompt => {
      const input = JSON.parse(prompt.split('\n').at(-1));
      assert.equal(prompt.includes('activity-fixture-only'), false);
      const chosen = input.lines.working.find(line => line.text === `Detail round ${round}.\n`);
      return JSON.stringify({ topics: [{ title: `Round ${round}`, summary: 'Safe details', label: 'pm/example', lines: [{ file: 'working', n: chosen.n, prefix: chosen.prefix }] }] });
    };
    await archiveMemory(f.home, 'example', f.io);
    const working = await readFile(f.paths.working, 'utf8');
    assert.ok(working.startsWith(protectedText));
    assert.deepEqual([...referencedPages([{ id: 'example', working, longTerm: '' }])].sort(), Array.from({ length: round }, (_, i) => i + 1));
    assert.equal(organizeMemoryIndexes(working), working);
  }
});
test('protected fake indexes beyond 64 KiB do not count or fail the index window', async t => {
  const f = await fixture(t);
  const block = `<!-- bellox:project-activity:v1 -->\n${'Opaque activity. '.repeat(5000)}\n- UWA #900 | Protected | covers: Opaque\n<!-- /bellox:project-activity:v1 -->\n`;
  await writeFile(f.paths.working, `${block}Safe detail after: exactly three.\n`);
  await writeFile(f.paths.longTerm, 'Keep the repeated rule.\n');
  f.io.agent = async prompt => {
    const input = JSON.parse(prompt.split('\n').at(-1));
    assert.equal(input.lines.working.length, 1);
    const chosen = input.lines.working[0];
    return JSON.stringify({ topics: [{ ...plan.topics[0], lines: [{ file: 'working', n: chosen.n, prefix: chosen.prefix }] }] });
  };
  await archiveMemory(f.home, 'example', f.io);
  const working = await readFile(f.paths.working, 'utf8');
  assert.ok(working.startsWith('- UWA #1 |'));
  assert.ok(working.includes(block));
  assert.deepEqual([...referencedPages([{ id: 'example', working, longTerm: '' }])], [1]);
});
test('a protected orphan-close prefix beyond the load window skips its layer and continues L3', async t => {
  const f = await fixture(t);
  const block = `${'Opaque activity. '.repeat(5000)}\npassword=activity-fixture-only\n- UWA #900 | Protected | covers: Opaque\n<!-- /bellox:project-activity:v1 -->\n`;
  const working = `${block}Safe but unindexable detail.\n`;
  await writeFile(f.paths.working, working);
  assert.equal(memoryIndexSpace(working), 0);
  f.io.agent = async prompt => {
    const input = JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(input.lines.working, []);
    assert.equal(prompt.includes('Safe but unindexable detail.'), false);
    assert.equal(prompt.includes('activity-fixture-only'), false);
    const chosen = input.lines.longTerm[0];
    return JSON.stringify({ topics: [{ ...plan.topics[0], lines: [{ file: 'longTerm', n: chosen.n, prefix: chosen.prefix }] }] });
  };
  const result = await archiveMemory(f.home, 'example', f.io);
  assert.equal(result.removedLines, 1);
  assert.equal(await readFile(f.paths.working, 'utf8'), working);
  assert.match(await readFile(f.paths.longTerm, 'utf8'), /^- UWA #1 /);
  assert.equal((await inspectMemoryRun(f.home)).state, 'complete');
});
test('a near-full orphan-close prefix skips oversized topic indexes before writes and continues other topics', async t => {
  const f = await fixture(t);
  const working = `${'Opaque '.repeat(9320)}\n<!-- /bellox:project-activity:v1 -->\nSafe detail outside.\n`;
  await writeFile(f.paths.working, working);
  assert.ok(memoryIndexSpace(working) > 0 && memoryIndexSpace(working) < 500);
  f.io.agent = async prompt => {
    const input = JSON.parse(prompt.split('\n').at(-1));
    const chosenWorking = input.lines.working[0], chosenLongTerm = input.lines.longTerm[0];
    return JSON.stringify({ topics: [
      { title: 'x'.repeat(250), summary: 'y'.repeat(400), label: 'pm/example', lines: [{ file: 'working', n: chosenWorking.n, prefix: chosenWorking.prefix }] },
      { ...plan.topics[0], lines: [{ file: 'longTerm', n: chosenLongTerm.n, prefix: chosenLongTerm.prefix }] },
    ] });
  };
  const result = await archiveMemory(f.home, 'example', f.io);
  assert.equal(result.pages, 1);
  assert.equal(result.removedLines, 1);
  assert.equal(await readFile(f.paths.working, 'utf8'), working);
  assert.match(await readFile(f.paths.longTerm, 'utf8'), /^- UWA #1 /);
  const journal = JSON.parse(await readFile(join(f.home, result.mapping), 'utf8'));
  assert.equal(journal.topics.length, 1);
  assert.deepEqual(journal.mapping.map(point => point.file), ['longTerm']);
  assert.equal((await inspectMemoryRun(f.home)).state, 'complete');
});
test('local evidence masking never exempts selected topic, mapping or proof text', () => {
  const text = '<!-- bellox:project-activity:v1 -->\npassword=activity-fixture-only\n<!-- /bellox:project-activity:v1 -->\n';
  const original = { id: 'example', working: text, longTerm: 'Safe details.\n' };
  assert.doesNotThrow(() => noSecretsInMemoryEvidence({ original, replacement: [original] }));
  for (const extra of [{ topics: [{ body: text }] }, { mapping: [{ text }] }, { points: [{ text }] }]) {
    assert.throws(() => noSecretsInMemoryEvidence({ original, ...extra }), { code: 'memory-secret' });
  }
});
test('indexes stay within the loaded first 64 KiB and accompany removals in both layers', async t => {
  const f = await fixture(t);
  await writeFile(f.paths.working, `${'Keep important context. '.repeat(5000)}\nRetries: exactly three.\n`);
  await archiveMemory(f.home, 'example', f.io);
  const working = await readFile(f.paths.working), longTerm = await readFile(f.paths.longTerm);
  assert.match(working.subarray(0, 65536).toString('utf8'), /^- UWA #1/);
  assert.match(longTerm.toString('utf8'), /^- UWA #1/);
  assert.doesNotMatch(working.toString('utf8'), /Retries: exactly three/);
});
test('the entire index size plan fails before journal or mutation', async t => {
  const f = await fixture(t);
  await writeFile(f.paths.working, Array.from({ length: 30 }, (_, i) => `Detail ${i}.\n`).join(''));
  f.io.agent = async () => JSON.stringify({ topics: Array.from({ length: 30 }, (_, i) => ({ title: `${i}${'界'.repeat(253)}`, summary: '界'.repeat(500), label: 'pm/example', lines: [{ file: 'working', n: i + 1, prefix: `Detail ${i}.` }] })) });
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-index-too-large' });
  assert.equal((await inspectMemoryRun(f.home)).state, 'idle');
  assert.equal(f.fake.state.repositories[0].discussions.length, 0);
});
test('failure on the second page leaves both local layers unchanged and exposes a reviewable hold', async t => {
  const f = await fixture(t);
  f.io.agent = async () => JSON.stringify({ topics: [
    { ...plan.topics[0], lines: [plan.topics[0].lines[0]] },
    { ...plan.topics[0], title: 'Refusal exception', lines: [plan.topics[0].lines[1]] },
  ] });
  let count = 0;
  f.io.archive = { ...f.archive, createPage: async input => {
    const result = await f.archive.createPage(input);
    if (++count === 2) throw new Error('lost second response');
    return result;
  } };
  await assert.rejects(archiveMemory(f.home, 'example', f.io));
  assert.match(await readFile(f.paths.working, 'utf8'), /Retries: exactly three/);
  assert.match(await readFile(f.paths.longTerm, 'utf8'), /Exception: stop/);
  const held = await inspectMemoryRun(f.home);
  assert.equal(held.state, 'pending');
  await assert.rejects(clearMemoryRun(f.home, '00000000-0000-0000-0000-000000000001'), { code: 'memory-review-required' });
  const beforeCalls = f.fake.state.calls.length;
  assert.deepEqual(await clearMemoryRun(f.home, held.run), { state: 'cleared', run: held.run, replayed: false });
  assert.equal(f.fake.state.calls.length, beforeCalls);
  assert.equal((await inspectMemoryRun(f.home)).state, 'complete');
  assert.match(await readFile(f.paths.working, 'utf8'), /Retries: exactly three/);
});
test('known pre-write failures clear the new hold while unknown writes remain held', async t => {
  const f = await fixture(t);
  f.io.archive = { ...f.archive, createPage: async () => { throw Object.assign(new Error('pre-write'), { mutationAttempted: false }); } };
  await assert.rejects(archiveMemory(f.home, 'example', f.io));
  assert.equal((await inspectMemoryRun(f.home)).state, 'complete');
  assert.equal(f.fake.state.repositories[0].discussions.length, 0);
  f.io.archive = { ...f.archive, createPage: async () => { throw new Error('unknown'); } };
  await assert.rejects(archiveMemory(f.home, 'example', f.io));
  assert.equal((await inspectMemoryRun(f.home)).state, 'pending');
});
test('failed L3 write restores L2 and L3 together under the project session lock', async t => {
  const f = await fixture(t);
  const original = await Promise.all([f.paths.working, f.paths.longTerm].map(path => readFile(path, 'utf8')));
  const { withSessionLock } = await import('../../dist/native/store.js');
  const { writeNativeFile } = await import('../../dist/native/nativeMemoryFiles.js');
  let forward = 0;
  f.io.writeMemory = async (path, text, phase) => {
    if (phase === 'write') {
      await assert.rejects(withSessionLock(f.home, 'example', async () => {}), { code: 'busy' });
      if (++forward === 2) {
        assert.match(await readFile(f.paths.working, 'utf8'), /^- UWA #1/);
        throw new Error('fixture L3 failure');
      }
    }
    await writeNativeFile(path, text);
  };
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-write-failed' });
  assert.equal(forward, 2);
  assert.deepEqual(await Promise.all([f.paths.working, f.paths.longTerm].map(path => readFile(path, 'utf8'))), original);
});
test('identity and credentials are checked before the provider receives memory', async t => {
  const f = await fixture(t);
  f.fake.state.repositories[0].isPrivate = false;
  f.fake.state.repositories[0].visibility = 'PUBLIC';
  await assert.rejects(archiveMemory(f.home, 'example', f.io));
  assert.equal(f.calls(), 0);
  assert.equal((await inspectMemoryRun(f.home)).state, 'idle');
});
test('stray regular roster files are ignored while unsafe role entries fail closed', async t => {
  const f = await fixture(t);
  await writeFile(join(f.home, 'commanders', '.DS_Store'), 'fixture');
  assert.equal((await allSnapshots(f.home)).length, 1);
  const { symlink } = await import('node:fs/promises');
  await symlink(f.paths.root, join(f.home, 'commanders', 'unsafe-example'), 'dir');
  await assert.rejects(allSnapshots(f.home), { code: 'memory-plan-invalid' });
});
test('only the newest ten full journals remain and compact source proof survives pruning', async t => {
  const f = await fixture(t);
  await writeFile(f.paths.working, `Keep the principle.\nRetries: exactly three. ${SHAREABLE_MARKER}\n`);
  const first = await archiveMemory(f.home, 'example', f.io);
  const page = await f.archive.show(1);
  for (let i = 0; i < 10; i++) {
    await writeFile(f.paths.working, 'Keep the principle.\nRetries: exactly three.\n');
    await writeFile(f.paths.longTerm, 'Exception: stop on refusal.\n');
    await archiveMemory(f.home, 'example', f.io);
  }
  const full = (await readdir(join(f.home, 'native', 'memory-archive'))).filter(name => /^[a-f0-9-]{36}\.json$/.test(name));
  assert.equal(full.length, 10);
  await assert.rejects(readFile(join(f.home, first.mapping)), { code: 'ENOENT' });
  const proof = await verifiedPagePoints(f.home, config.memory.repository, page);
  assert.ok(proof);
  assert.equal(proof.points[0].shareable, true);
});
test('reviewed clear reclaims an abandoned operation lock but refuses a live owner', async t => {
  const f = await fixture(t);
  f.io.archive = { ...f.archive, createPage: async () => { throw new Error('unknown'); } };
  await assert.rejects(archiveMemory(f.home, 'example', f.io));
  const held = await inspectMemoryRun(f.home);
  const lock = join(f.home, 'native', 'memory-archive', 'operation.lock');
  const { withNativeLock } = await import('../../dist/native/lock.js');
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const live = withNativeLock(lock, {}, async () => { entered(); await gate; });
  await ready;
  await assert.rejects(clearMemoryRun(f.home, held.run), { code: 'busy' });
  release(); await live;
  const { execFileSync } = await import('node:child_process');
  const moduleUrl = new URL('../../dist/native/lock.js', import.meta.url).href;
  execFileSync(process.execPath, ['--input-type=module', '-e', `import { withNativeLock } from ${JSON.stringify(moduleUrl)}; await withNativeLock(${JSON.stringify(lock)}, {}, async () => { process.exit(0); });`]);
  assert.equal((await clearMemoryRun(f.home, held.run)).state, 'cleared');
  assert.match(await readFile(f.paths.working, 'utf8'), /Retries: exactly three/);
});

test('repeated archives keep all existing index bytes in the loaded prefix and preserve the managed block', async t => {
  const f = await fixture(t);
  const existing = '- UWA #99 | Existing topic | covers: Existing details\r\n';
  const managed = '<!-- bellox:project-activity:v1 -->\n## Project activity (managed by BellOx)\n- Preserved managed entry.\n<!-- /bellox:project-activity:v1 -->\n';
  await writeFile(f.paths.working, `${'Important context. '.repeat(5000)}\n${existing}${managed}Detail round 1.\n`);
  await writeFile(f.paths.longTerm, 'Keep a repeated rule.\n');
  for (let round = 1; round <= 2; round++) {
    if (round === 2) await writeFile(f.paths.working, `${await readFile(f.paths.working, 'utf8')}Detail round 2.\n`);
    f.io.agent = async prompt => {
      const input = JSON.parse(prompt.split('\n').at(-1));
      const chosen = input.lines.working.find(line => line.text === `Detail round ${round}.\n`);
      return JSON.stringify({ topics: [{ title: `Round ${round}`, summary: 'Round details', label: 'pm/example', lines: [{ file: 'working', n: chosen.n, prefix: chosen.prefix }] }] });
    };
    await archiveMemory(f.home, 'example', f.io);
    const current = await readFile(f.paths.working, 'utf8');
    assert.ok(current.includes(existing));
    assert.ok(current.includes(managed));
    assert.equal(current.split(existing).length - 1, 1);
    const prefix = Buffer.from(current).subarray(0, 65536).toString('utf8');
    assert.ok(prefix.includes(existing));
    for (let page = 1; page <= round; page++) assert.ok(prefix.includes(`- UWA #${page} |`));
    assert.equal(organizeMemoryIndexes(current), current);
  }
});
test('combined old and new indexes beyond the loader limit fail before the journal or mutation', async t => {
  const f = await fixture(t);
  const existing = `- UWA #99 | Existing | covers: ${'x'.repeat(65470)}\n`;
  const original = `${existing}Retries: exactly three.\n`;
  await writeFile(f.paths.working, original);
  f.io.agent = async () => JSON.stringify({ topics: [{ ...plan.topics[0], lines: [plan.topics[0].lines[0]] }] });
  await assert.rejects(archiveMemory(f.home, 'example', f.io), { code: 'memory-index-too-large' });
  assert.equal((await inspectMemoryRun(f.home)).state, 'idle');
  assert.equal(f.fake.state.repositories[0].discussions.length, 0);
  assert.equal(await readFile(f.paths.working, 'utf8'), original);
});
test('an archive pass with no new points can repair a late existing index without changing its bytes', async t => {
  const f = await fixture(t);
  const existing = '- UWA #99 | Existing | covers: Existing details\r\n';
  await writeFile(f.paths.working, `${'Important context. '.repeat(5000)}\n${existing}`);
  f.io.agent = async () => JSON.stringify({ topics: [] });
  const result = await archiveMemory(f.home, 'example', f.io);
  assert.equal(result.pages, 0);
  assert.ok((await readFile(f.paths.working, 'utf8')).startsWith(existing));
  assert.equal(f.fake.state.repositories[0].discussions.length, 0);
});
test('retirement receipts skip retired ownership scans while retaining trusted point proof', async t => {
  const f = await fixture(t);
  await archiveMemory(f.home, 'example', f.io);
  const original = await f.archive.show(1);
  const proof = await verifiedPagePoints(f.home, config.memory.repository, original);
  assert.ok(proof);
  const proofFolder = join(f.home, 'native', 'memory-archive', 'proofs');
  const file = join(proofFolder, (await readdir(proofFolder))[0]);
  const before = JSON.parse(await readFile(file, 'utf8'));
  await assert.rejects(recordRetiredPage(f.home, config.memory.repository, original));
  await f.archive.retirePage(1, 'Fixture retirement');
  await recordRetiredPage(f.home, config.memory.repository, await f.archive.show(1));
  const after = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(after.retired, true);
  assert.equal(after.digest, before.digest);
  assert.deepEqual(after.points, before.points);
  assert.deepEqual([...await ownedPageNumbers(f.home, config.memory.repository)], []);
  assert.deepEqual([...await ownedPageNumbers(f.home, config.memory.repository, { includeRetired: true })], [1]);
  await recordPointProof(f.home, config.memory.repository, original, proof.label, proof.points);
  assert.deepEqual([...await ownedPageNumbers(f.home, config.memory.repository)], []);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).points, before.points);
});
