import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { createArchive } from '../../dist/archive/index.js';
import { fakeGitHub } from '../archive/fake-github.mjs';
import { ensureNativeRoleMemory, loadNativeRoleMemory, nativeMemoryRoleId } from '../../dist/native/roleMemory.js';
import { nativeSessionRunner } from '../../dist/native/provider.js';
import { refreshIndexedTopicCache, removeTopicCache, topicCachePath, TOPIC_CACHE_MAX_AGE_MS, validateTopicCache, writeTopicCache } from '../../dist/memory/topicCache.js';

const repository = 'example-org/archive-a';
const pageInput = { title: 'Fixture retry settings', body: '<!-- bellox-memory-topic -->\nRetry the fixture three times.', labels: ['pm/example'] };
const index = number => `- UWA #${number} | Fixture retry settings | covers: exact retry count\n`;
const memory = number => ({ working: index(number), longTerm: '' });

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bellox-topic-cache-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home'), scope = { role: 'pm', projectId: 'example', path: root };
  const paths = await ensureNativeRoleMemory(home, scope);
  const config = { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'fixture-archive',
    googleAccount: 'fixture@example.test', memory: { repository, labels: ['pm/example', 'pm/other', 'global'] } };
  await writeFile(join(home, 'archive.json'), JSON.stringify(config));
  const fake = await fakeGitHub(t), archive = createArchive(fake.options);
  const page = await archive.createPage(pageInput);
  return { root, home, scope, paths, config, fake, archive, page };
}

test('verified topic copies are read-only and indexed refresh touches no provider or fresh remote page', async t => {
  const f = await fixture(t), id = f.paths.id;
  const path = await writeTopicCache(f.home, id, repository, f.page);
  assert.equal(path, topicCachePath(f.home, id, f.page.number));
  assert.ok((await readFile(path, 'utf8')).includes(f.page.body));
  assert.equal((await stat(path)).mode & 0o777, 0o400);
  assert.equal((await stat(path.replace(/\.md$/, '.json'))).mode & 0o777, 0o400);
  const before = f.fake.state.calls.length;
  await refreshIndexedTopicCache(f.home, id, 'pm/example', memory(f.page.number), { archive: f.archive });
  assert.equal(f.fake.state.calls.length, before);
  await removeTopicCache(f.home, id, f.page.number);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  await refreshIndexedTopicCache(f.home, id, 'pm/example', memory(f.page.number), { archive: f.archive });
  assert.ok(f.fake.state.calls.length > before);
  assert.ok((await readFile(path, 'utf8')).includes('three times'));
});

test('missing, stale and changed-configuration copies refresh through the pinned archive', async t => {
  const f = await fixture(t), id = f.paths.id, io = { archive: f.archive };
  await refreshIndexedTopicCache(f.home, id, 'pm/example', memory(f.page.number), io);
  let before = f.fake.state.calls.length;
  await refreshIndexedTopicCache(f.home, id, 'pm/example', memory(f.page.number), { ...io, now: () => Date.now() + TOPIC_CACHE_MAX_AGE_MS + 1 });
  assert.ok(f.fake.state.calls.length > before);
  before = f.fake.state.calls.length;
  f.config.credentialName = 'fixture-replacement';
  await writeFile(join(f.home, 'archive.json'), JSON.stringify(f.config));
  await refreshIndexedTopicCache(f.home, id, 'pm/example', memory(f.page.number), io);
  assert.ok(f.fake.state.calls.length > before);
  const calls = f.fake.state.calls.slice(before);
  assert.ok(calls.every(call => ['ArchiveScope', 'ArchiveShow'].includes(call.operationName)));
});

test('scope preflight refuses another Project even under a broad owner label list, and coordinator sees only global', async t => {
  const f = await fixture(t), other = await f.archive.createPage({ ...pageInput, labels: ['pm/other'] });
  await assert.rejects(validateTopicCache(f.home, f.paths.id, repository, other), { code: 'memory-topic-unavailable' });
  await assert.rejects(refreshIndexedTopicCache(f.home, f.paths.id, 'pm/example', memory(other.number), { archive: f.archive }), { code: 'memory-topic-unavailable' });
  await assert.rejects(readFile(topicCachePath(f.home, f.paths.id, other.number)), { code: 'ENOENT' });
  const coordinator = await ensureNativeRoleMemory(f.home, { ...f.scope, role: 'oldblue', projectId: null });
  await assert.rejects(writeTopicCache(f.home, coordinator.id, repository, f.page), { code: 'memory-topic-unavailable' });
  const global = await f.archive.createPage({ ...pageInput, labels: ['global'] });
  await writeTopicCache(f.home, coordinator.id, repository, global);
  await writeTopicCache(f.home, f.paths.id, repository, global);
  assert.ok((await readFile(topicCachePath(f.home, coordinator.id, global.number), 'utf8')).includes(global.body));
});

test('no-index homes make no archive/config access, while missing opt-in never refreshes an indexed page', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bellox-topic-cache-empty-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = { identity() { throw Error('Unexpected archive access'); }, show() { throw Error('Unexpected archive access'); } };
  await refreshIndexedTopicCache(root, nativeMemoryRoleId('example'), 'pm/example', { working: '', longTerm: '' }, { archive });
  await assert.rejects(refreshIndexedTopicCache(root, nativeMemoryRoleId('example'), 'pm/example', memory(1), { archive }), { code: 'setup-required' });
});

test('retired and failed readbacks cannot become fresh local copies or silently fall back to stale text', async t => {
  const f = await fixture(t), id = f.paths.id;
  await writeTopicCache(f.home, id, repository, f.page);
  const before = await readFile(topicCachePath(f.home, id, f.page.number));
  const unavailable = { identity: async () => f.archive.identity(), show: async () => { throw Error('Fixture offline'); } };
  await assert.rejects(refreshIndexedTopicCache(f.home, id, 'pm/example', memory(f.page.number),
    { archive: unavailable, now: () => Date.now() + TOPIC_CACHE_MAX_AGE_MS + 1 }), { code: 'memory-topic-unavailable' });
  assert.deepEqual(await readFile(topicCachePath(f.home, id, f.page.number)), before);
  await f.archive.retirePage(f.page.number, 'Fixture obsolete.');
  await assert.rejects(refreshIndexedTopicCache(f.home, id, 'pm/example', memory(f.page.number),
    { archive: f.archive, now: () => Date.now() + TOPIC_CACHE_MAX_AGE_MS + 1 }), { code: 'memory-topic-unavailable' });
});

test('linked cache destinations are refused without changing the target', async t => {
  const f = await fixture(t), target = join(f.root, 'unrelated.md'), path = topicCachePath(f.home, f.paths.id, f.page.number);
  await mkdir(join(f.paths.root, 'agentcontext', 'uwa'));
  await writeFile(target, 'Unrelated fixture text.');
  await symlink(target, path);
  await assert.rejects(writeTopicCache(f.home, f.paths.id, repository, f.page), { code: 'unsafe-path' });
  assert.equal(await readFile(target, 'utf8'), 'Unrelated fixture text.');
});

test('both native engines can read archived detail using their unchanged restricted tool surfaces', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), bin = join(f.root, 'bin');
  await mkdir(bin);
  await writeTopicCache(f.home, f.paths.id, repository, f.page);
  await writeFile(f.paths.working, index(f.page.number));
  const loaded = await loadNativeRoleMemory(f.home, f.scope);
  assert.ok(loaded.context.includes(`Local UWA page ${f.page.number}:`));
  assert.ok(!loaded.context.includes(f.page.body));
  const program = `#!${process.execPath}
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const id = '00000000-0000-0000-0000-000000000001';
function readPage(context) {
  const found = /^Local UWA page [0-9]+: (.+)$/m.exec(context);
  assert.ok(found);
  const file = JSON.parse(found[1]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o400);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes('Retry the fixture three times.'));
  return 'The archived retry count is three.';
}
const out = value => process.stdout.write(JSON.stringify(value) + '\\n');
if (path.basename(process.argv[1]) === 'claude') {
  const args = process.argv.slice(2);
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep');
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'Read,Glob,Grep');
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  let input = '';
  process.stdin.on('data', part => input += part);
  process.stdin.on('end', () => {
    const request = JSON.parse(input.slice(input.indexOf('\\n') + 1));
    out({ type: 'result', subtype: 'success', is_error: false, session_id: id, result: readPage(request.roleMemory) });
  });
} else {
  assert.deepEqual(process.argv.slice(2), ['app-server', '--listen', 'stdio://']);
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const request = JSON.parse(line);
    if (request.method === 'initialize') out({ id: request.id, result: { userAgent: 'fixture' } });
    else if (request.method === 'initialized') return;
    else if (request.method === 'thread/start') {
      assert.equal(request.params.sandbox, 'read-only');
      assert.equal(request.params.approvalPolicy, 'never');
      out({ id: request.id, result: { thread: { id, cwd: request.params.cwd, ephemeral: false } } });
    } else if (request.method === 'turn/start') {
      assert.deepEqual(request.params.sandboxPolicy, { type: 'readOnly' });
      assert.equal(request.params.approvalPolicy, 'never');
      const input = request.params.input[0].text;
      const answer = readPage(JSON.parse(input.slice(input.indexOf('\\n') + 1)).roleMemory);
      out({ id: request.id, result: { turn: { id: 'fixture-turn' } } });
      out({ method: 'item/completed', params: { threadId: id, turnId: 'fixture-turn', item: { id: 'fixture-message', type: 'agentMessage', text: answer } } });
      out({ method: 'turn/completed', params: { threadId: id, turn: { id: 'fixture-turn', status: 'completed' } } });
    } else throw Error('Unexpected provider request');
  });
}
`;
  for (const provider of ['claude', 'codex']) {
    const file = join(bin, provider); await writeFile(file, program); await chmod(file, 0o700);
  }
  const original = process.env.PATH;
  process.env.PATH = [bin, original ?? ''].join(delimiter);
  try {
    for (const provider of ['claude', 'codex']) {
      const result = await nativeSessionRunner(provider)({ cwd: f.root, prompt: 'What is the archived retry count?', context: loaded.context });
      assert.equal(result.text, 'The archived retry count is three.');
    }
  } finally { if (original === undefined) delete process.env.PATH; else process.env.PATH = original; }
});
