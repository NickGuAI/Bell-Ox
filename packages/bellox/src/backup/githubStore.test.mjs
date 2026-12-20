import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fakeGitHub } from '../archive/fake-github.mjs';
import { handleBackupCommand } from '../../dist/backup/command.js';
import { createBackupQueue } from '../../dist/backup/queue.js';
import { createGitHubBackupStore } from '../../dist/backup/githubStore.js';
import { verifySnapshot } from '../../dist/backup/snapshot.js';
import { startBackupWorker } from '../../dist/backup/worker.js';

const writes = (f) => f.state.calls.filter(({ operationName }) => ['BackupPutContent', 'BackupDeleteContent'].includes(operationName));
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'bellox-github-transfer-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, 'google'));
  await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'owner@example.com', id: 'fixture-folder', name: 'BellOx' }));
  await mkdir(join(home, 'artifacts'));
  await writeFile(join(home, 'artifacts', 'artifacts.json'), '{"version":1,"artifacts":[]}');
  const fake = await fakeGitHub(t), repo = fake.state.repositories[0];
  const io = { home, credentials: fake.credentials, fetch: fake.fetch, gwscli: { account: 'owner@example.com', call() { throw new Error('Unexpected Drive call'); } } };
  async function command(args, overrides = {}) {
    const out = [];
    const code = await handleBackupCommand([...args, '--json'], { ...io, ...overrides, print: (text) => out.push(text), error: () => assert.fail('unexpected stderr') });
    assert.equal(out.length, 1);
    return { code, ...JSON.parse(out[0]) };
  }
  assert.equal((await command(['store', 'github', '--repository', 'example-org/archive-a', '--credential', 'archive-token'])).code, 0);
  const backend = () => createGitHubBackupStore({ ...fake.options, repositoryId: repo.id });
  return { home, fake, repo, io, command, backend };
}

test('commands upload a snapshot, list it and restore only after the check passes', async (t) => {
  const f = await fixture(t), original = await readFile(join(f.home, 'artifacts', 'artifacts.json'));
  const now = await f.command(['now']);
  assert.equal(now.uploaded, true);
  const path = `.bellox/backups/bellox-${now.snapshotId}.json.gz`;
  const checked = await verifySnapshot(f.repo.files.get(path).bytes);
  assert.equal(checked.manifest.id, now.snapshotId);
  assert.equal((await f.command(['list'])).snapshots[0].snapshotId, now.snapshotId);
  const destination = join(f.home, 'restored');
  assert.equal((await f.command(['restore', now.snapshotId, '--to', destination])).code, 0);
  assert.deepEqual(await readFile(join(destination, 'artifacts', 'artifacts.json')), original);
  const before = f.fake.state.calls.length;
  assert.equal((await f.command(['status'], { credentials: undefined, fetch() { assert.fail('status contacted GitHub'); } })).lastSuccess.snapshotId, now.snapshotId);
  assert.equal(f.fake.state.calls.length, before);
  f.repo.files.get(path).bytes = Buffer.from('corrupt snapshot');
  const rejected = join(f.home, 'rejected');
  assert.equal((await f.command(['restore', now.snapshotId, '--to', rejected])).code, 'invalid-remote');
  await assert.rejects(stat(rejected), { code: 'ENOENT' });
  assert.equal(f.fake.state.repositories[1].files.size, 0);
});

test('public or mismatched repositories refuse all transfer commands without writes or Drive fallback', async (t) => {
  for (const [change, kind] of [
    [repo => { repo.isPrivate = false; repo.visibility = 'PUBLIC'; }, 'not-private'],
    [repo => { repo.id = 'fixture-other-id'; }, 'scope'],
    [repo => { repo.nameWithOwner = 'example-org/archive-b'; }, 'request'],
  ]) {
    const f = await fixture(t); change(f.repo);
    for (const args of [['now'], ['archive', join(f.home, 'artifacts', 'artifacts.json')]]) {
      const result = await f.command(args), upload = result.archives?.[0] ?? result;
      assert.equal(result.code, 0);
      assert.equal(upload.queued, true);
      assert.equal(upload.uploaded, false);
      assert.equal(upload.failure.kind, kind);
    }
    for (const args of [['list'], ['restore', '00000000-0000-0000-0000-000000000000', '--to', join(f.home, 'restored')]]) {
      assert.ok(['not-private', 'scope', 'request'].includes((await f.command(args)).code));
    }
    assert.equal(writes(f.fake).length, 0);
    assert.equal((await f.command(['status'])).pending, 2);
    assert.equal((await f.command(['archive', join(f.home, 'missing')])).code, 'path-not-found');
    assert.equal((await f.command(['status'])).pending, 2);
    assert.equal(writes(f.fake).length, 0);
  }
});

test('privacy is rechecked after lookup immediately before creating a file', async (t) => {
  const f = await fixture(t);
  f.fake.state.response = (request) => {
    if (request.operationName === 'BackupGetContent') f.repo.visibility = 'PUBLIC';
  };
  const now = await f.command(['now']);
  assert.equal(now.uploaded, false);
  assert.equal(now.failure.kind, 'not-private');
  assert.equal(writes(f.fake).length, 0);
  assert.equal((await f.command(['status'])).pending, 1);
});

test('worker retries lost upload replies without duplicate creation or deletion ownership', async (t) => {
  const f = await fixture(t);
  let lose = true;
  f.fake.state.response = (request) => {
    if (request.operationName === 'BackupPutContent' && lose) { lose = false; return { disconnect: true }; }
  };
  const now = await f.command(['now']);
  assert.equal(now.uploaded, false);
  const worker = startBackupWorker({ ...f.io, intervalMs: 3_600_000, queue: { now: () => Date.now() + 61_000 } });
  t.after(() => worker.stop());
  await worker.runOnce(); await worker.stop();
  assert.equal((await f.command(['status'])).pending, 0);
  const job = JSON.parse(await readFile(join(f.home, 'backup', 'queue', `${now.snapshotId}.json`), 'utf8'));
  assert.equal(job.receipt.owned, false);
  assert.equal(writes(f.fake).length, 1);
  assert.equal(f.repo.files.size, 1);
});

test('archives retry their frozen bytes through the worker after the source is removed', async (t) => {
  const f = await fixture(t), source = join(f.home, 'finished.bin'), content = Buffer.from([0, 255, 17]);
  await writeFile(source, content);
  let fail = true;
  f.fake.state.response = (request) => request.operationName === 'BackupGetContent' && fail ? { status: 503 } : undefined;
  const archived = (await f.command(['archive', source, '--project', 'project-one'])).archives[0];
  assert.equal(archived.uploaded, false);
  await rm(source); fail = false;
  const worker = startBackupWorker({ ...f.io, intervalMs: 3_600_000, queue: { now: () => Date.now() + 61_000 } });
  t.after(() => worker.stop()); await worker.runOnce(); await worker.stop();
  assert.deepEqual(f.repo.files.get(archived.destination.path).bytes, content);
});

test('retention preserves changed files and keeps lost-delete receipts available for rechecking', async (t) => {
  const f = await fixture(t), store = await f.backend();
  let clock = Date.now();
  const queue = createBackupQueue({ home: f.home, store, keepLast: 1, retryMs: 10, now: () => ++clock });
  t.after(() => queue.stop());
  const first = await queue.enqueue(); await queue.runOnce();
  const firstPath = `.bellox/backups/bellox-${first}.json.gz`, original = f.repo.files.get(firstPath);
  let lose = true;
  f.fake.state.response = (request) => {
    if (request.operationName === 'BackupDeleteContent' && lose) { lose = false; return { disconnect: true }; }
  };
  const second = await queue.enqueue(); await queue.runOnce();
  assert.equal((await queue.status()).lastFailure.kind, 'retention-failure');
  await queue.stop();
  const resumed = createBackupQueue({ home: f.home, store: await f.backend(), keepLast: 1, retryMs: 10, now: () => ++clock });
  t.after(() => resumed.stop());
  clock += 20; await resumed.runOnce();
  const job = JSON.parse(await readFile(join(f.home, 'backup', 'queue', `${first}.json`), 'utf8'));
  assert.equal(job.receipt.trashed, undefined, '404 alone cannot permanently retire a receipt');
  assert.equal(f.repo.files.size, 1);
  assert.equal(writes(f.fake).filter((item) => item.operationName === 'BackupDeleteContent').length, 1);
  // A changed known file becomes ineligible; unrelated repository files also survive.
  f.repo.files.get(`.bellox/backups/bellox-${second}.json.gz`).sha = 'a'.repeat(40);
  f.repo.files.set('.bellox/backups/notes.txt', { bytes: Buffer.from('keep'), sha: 'b'.repeat(40) });
  f.repo.files.set(firstPath, original);
  await resumed.enqueue(); await resumed.runOnce();
  assert.equal(f.repo.files.has(firstPath), false, 'a reappearing owned blob is rechecked and pruned');
  assert.equal(f.repo.files.has(`.bellox/backups/bellox-${second}.json.gz`), true);
  assert.equal(f.repo.files.has('.bellox/backups/notes.txt'), true);
});

test('a transient retention 404 cannot retire an existing snapshot or prevent later pruning', async (t) => {
  const f = await fixture(t), store = await f.backend();
  let clock = Date.now();
  const options = { home: f.home, store, keepLast: 1, retryMs: 10, now: () => ++clock };
  const queue = createBackupQueue(options); t.after(() => queue.stop());
  const first = await queue.enqueue(); await queue.runOnce();
  const firstPath = `.bellox/backups/bellox-${first}.json.gz`;
  let miss = true;
  f.fake.state.response = request => {
    if (miss && request.operationName === 'BackupGetContent' && request.variables.path === firstPath) {
      miss = false; return { status: 404 };
    }
  };
  const second = await queue.enqueue(); await queue.runOnce();
  assert.equal(miss, false);
  assert.equal((await queue.snapshot(first)).receipt.trashed, undefined);
  assert.equal(f.repo.files.size, 2);
  await queue.stop(); clock += 20;
  const resumed = createBackupQueue({ ...options, store: await f.backend() }); t.after(() => resumed.stop());
  await resumed.runOnce();
  assert.equal((await resumed.snapshot(first)).receipt.trashed, true);
  assert.deepEqual([...f.repo.files.keys()], [`.bellox/backups/bellox-${second}.json.gz`]);
});

test('retention retries a dropped DELETE without losing the owned receipt', async (t) => {
  const f = await fixture(t);
  let drop = true, clock = Date.now();
  const store = await createGitHubBackupStore({ ...f.fake.options, repositoryId: f.repo.id,
    fetch: async (url, init) => {
      if (init.method === 'DELETE' && drop) { drop = false; throw new Error('Offline before request'); }
      return f.fake.fetch(url, init);
    } });
  const queue = createBackupQueue({ home: f.home, store, keepLast: 1, retryMs: 10, now: () => ++clock });
  t.after(() => queue.stop());
  const first = await queue.enqueue(); await queue.runOnce();
  const second = await queue.enqueue(); await queue.runOnce();
  assert.equal(drop, false); assert.equal(f.repo.files.size, 2);
  assert.equal((await queue.snapshot(first)).receipt.trashed, undefined);
  assert.equal((await queue.status()).lastFailure.kind, 'retention-failure');
  clock += 20; await queue.runOnce();
  assert.equal((await queue.snapshot(first)).receipt.trashed, true);
  assert.deepEqual([...f.repo.files.keys()], [`.bellox/backups/bellox-${second}.json.gz`]);
  assert.equal(writes(f.fake).filter(item => item.operationName === 'BackupDeleteContent').length, 1);
});

test('archive links encode the selected branch and stored filename', async (t) => {
  const f = await fixture(t);
  f.repo.default_branch = 'backups/topic#one';
  assert.equal((await f.command(['store', 'github', '--repository', 'example-org/archive-a', '--credential', 'archive-token'])).code, 0);
  const source = join(f.home, 'Quarter #1%.txt'); await writeFile(source, 'Finished work.');
  const archived = (await f.command(['archive', source, '--project', 'project-one'])).archives[0];
  assert.equal(archived.uploaded, true);
  assert.equal(archived.destination.url, `https://github.com/example-org/archive-a/blob/backups%2Ftopic%23one/${archived.destination.path.split('/').map(encodeURIComponent).join('/')}`);
  assert.match(archived.destination.url, /Quarter%20%231%25\.txt/);
  assert.equal(f.repo.files.get(archived.destination.path).bytes.toString(), 'Finished work.');
});

test('default branch changes hold pending jobs and cannot prune another branch', async (t) => {
  const f = await fixture(t), store = await f.backend();
  const queue = createBackupQueue({ home: f.home, store }); t.after(() => queue.stop());
  const id = await queue.enqueue();
  f.repo.default_branch = 'different';
  await queue.runOnce(); assert.equal((await queue.snapshot(id)).failure.kind, 'wrong-destination');
  const other = createBackupQueue({ home: f.home, store: await f.backend() }); t.after(() => other.stop());
  await other.runOnce(); assert.equal((await other.status()).pending, 1);
  assert.equal(writes(f.fake).length, 0);
});

test('an offline GitHub now durably queues bytes and a later worker uploads them', async (t) => {
  const f = await fixture(t);
  const original = await readFile(join(f.home, 'artifacts', 'artifacts.json'));
  const now = await f.command(['now'], { fetch: async () => new globalThis.Response('', { status: 503 }) });
  assert.equal(now.queued, true); assert.equal(now.uploaded, false); assert.equal(now.failure.kind, 'request');
  assert.equal((await f.command(['status'])).pending, 1);
  await writeFile(join(f.home, 'artifacts', 'artifacts.json'), '{"later":true}');
  const worker = startBackupWorker({ ...f.io, intervalMs: 3_600_000, queue: { now: () => Date.now() + 61_000 } });
  t.after(() => worker.stop()); await worker.runOnce(); await worker.stop();
  const checked = await verifySnapshot(f.repo.files.get(`.bellox/backups/bellox-${now.snapshotId}.json.gz`).bytes);
  assert.deepEqual(checked.files.find((file) => file.path === 'artifacts/artifacts.json').data, original);
  assert.equal((await f.command(['status'])).pending, 0);
});

test('foreign metadata, symlinks, redirects and truncated listing cannot be trusted', async (t) => {
  const f = await fixture(t), now = await f.command(['now']);
  const destination = join(f.home, 'refused');
  for (const change of [data => { data.path = '.bellox/archive/foreign'; }, data => { data.type = 'symlink'; }]) {
    f.fake.state.transform = (data, request) => { if (request.operationName === 'BackupGetContent') change(data); };
    assert.equal((await f.command(['restore', now.snapshotId, '--to', destination])).code, 'invalid-remote');
  }
  f.fake.state.transform = undefined;
  f.fake.state.response = (request) => request.operationName === 'BackupRawContent' ? { status: 302, headers: { location: 'https://example.invalid/private' } } : undefined;
  assert.equal((await f.command(['restore', now.snapshotId, '--to', destination])).code, 'request');
  await assert.rejects(stat(destination), { code: 'ENOENT' });
  f.fake.state.response = undefined;
  f.fake.state.transform = (data, request) => { if (request.operationName === 'BackupGetContent') data.entries = Array(1000).fill({}); };
  assert.equal((await f.command(['list'])).code, 'limit');
  assert.equal(writes(f.fake).length, 1);
});

test('earlier selections pin their branch once; unavailable credentials still allow durable capture', async (t) => {
  const f = await fixture(t), path = join(f.home, 'backup', 'store.json');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  delete saved.branch;
  await writeFile(path, JSON.stringify(saved));
  assert.deepEqual((await f.command(['list'])).snapshots, []);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).branch, 'main');
  const count = f.fake.state.calls.length;
  const result = await f.command(['now'], { credentials: { withValues() { throw new Error('Credential unavailable'); } } });
  assert.equal(result.uploaded, false);
  assert.equal(result.failure.kind, 'credential-unavailable');
  assert.equal((await f.command(['status'])).pending, 1);
  assert.equal(f.fake.state.calls.length, count);
});
