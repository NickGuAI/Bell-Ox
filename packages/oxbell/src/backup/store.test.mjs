import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBackupQueue } from '../../dist/backup/queue.js';
import { listSnapshots, restoreSnapshot } from '../../dist/backup/restore.js';
import { verifySnapshot } from '../../dist/backup/snapshot.js';
import { BackupStoreError } from '../../dist/backup/store.js';

function fakeStore(identity = 'fixture-repo-a', kind = 'github') {
  const files = new Map();
  const state = { uploads: 0, failures: 0, owned: true, checks: 0, removals: [] };
  const matching = (receipt) => {
    const file = files.get(receipt.snapshotId);
    return receipt.owned && file?.owned && receipt.fileId === file.fileId && receipt.folderId === identity ? file : undefined;
  };
  const store = {
    kind, identity,
    requireIdentity() { assert.ok(identity); },
    async prepare() {},
    async upload(snapshotId, bytes) {
      state.uploads++;
      if (state.failures-- > 0) throw new BackupStoreError('rate-limited', 'Fixture upload rate limited.');
      const file = { fileId: `${identity}/${snapshotId}`, folderId: identity, owned: state.owned, bytes: Buffer.from(bytes), removed: false };
      files.set(snapshotId, file);
      return { fileId: file.fileId, folderId: file.folderId, owned: file.owned };
    },
    async list() { return [...files].filter(([, file]) => !file.removed).map(([snapshotId, file]) => ({ snapshotId, fileId: file.fileId })); },
    async download(snapshotId, destination) { await writeFile(destination, files.get(snapshotId).bytes); },
    async retention() { return {
      async current(receipt) { state.checks++; const file = matching(receipt); return file ? file.removed ? 'removed' : 'live' : undefined; },
      async remove(receipt) {
        const file = matching(receipt);
        if (!file) return false;
        file.removed = true; state.removals.push(receipt.snapshotId); return true;
      },
    }; },
  };
  return { store, files, state };
}
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'oxbell-backup-store-'));
  const queues = [], fake = fakeStore();
  let clock = 1_800_000_000_000;
  await mkdir(join(home, 'artifacts'));
  const record = join(home, 'artifacts', 'artifacts.json');
  await writeFile(record, '{"version":1,"artifacts":[]}\n');
  const makeQueue = (options = {}) => {
    const queue = createBackupQueue({ home, store: fake.store, now: () => clock, retryMs: 10, maxRetryMs: 40, ...options });
    queues.push(queue); return queue;
  };
  t.after(async () => { await Promise.all(queues.map((queue) => queue.stop())); await rm(home, { recursive: true, force: true }); });
  const queue = makeQueue();
  return { home, record, ...fake, queue, makeQueue, advance: () => { clock += 10; },
    jobPath: (id) => join(home, 'backup', 'queue', `${id}.json`),
    async upload() { clock++; const id = await queue.enqueue(); await queue.runOnce(); return id; } };
}

test('a non-Drive store uses shared packing, listing and checked restore', async (t) => {
  const f = await fixture(t), original = await readFile(f.record);
  const id = await f.upload();
  assert.deepEqual(await listSnapshots({ home: f.home, store: f.store }), [{ snapshotId: id, fileId: f.files.get(id).fileId }]);
  const checked = await verifySnapshot(f.files.get(id).bytes);
  assert.deepEqual(checked.files.find((file) => file.path === 'artifacts/artifacts.json').data, original);
  const destination = join(f.home, 'restored');
  assert.equal((await restoreSnapshot(id, { home: f.home, store: f.store, destination })).files, 1);
  assert.deepEqual(await readFile(join(destination, 'artifacts', 'artifacts.json')), original);
  f.files.get(id).bytes = Buffer.from('corrupt fixture archive');
  const rejected = join(f.home, 'rejected');
  await assert.rejects(restoreSnapshot(id, { home: f.home, store: f.store, destination: rejected }));
  await assert.rejects(stat(rejected), { code: 'ENOENT' });
});

test('non-Drive upload failures retry durable snapshot bytes after restart', async (t) => {
  const f = await fixture(t), original = await readFile(f.record);
  f.state.failures = 1;
  const id = await f.upload();
  assert.equal((await f.queue.status()).lastFailure.kind, 'rate-limited');
  await f.queue.stop();
  await writeFile(f.record, '{"version":1,"artifacts":[{"name":"later"}]}\n');
  const resumed = f.makeQueue();
  await resumed.runOnce(); assert.equal(f.state.uploads, 1);
  f.advance(); await resumed.runOnce();
  assert.equal((await resumed.status()).pending, 0);
  assert.equal(f.state.uploads, 2);
  assert.deepEqual((await verifySnapshot(f.files.get(id).bytes)).files[0].data, original);
});

test('shared retention defaults to ten, accepts keepLast and preserves unowned snapshots', async (t) => {
  const f = await fixture(t);
  f.state.owned = false; const unowned = await f.upload(); f.state.owned = true;
  const ids = [];
  for (let i = 0; i < 11; i++) ids.push(await f.upload());
  assert.deepEqual(ids.map((id) => f.files.get(id).removed), [true, ...Array(10).fill(false)]);
  await f.queue.stop(); await f.makeQueue({ keepLast: 2 }).runOnce();
  assert.deepEqual(ids.map((id) => f.files.get(id).removed), [...Array(9).fill(true), false, false]);
  assert.equal(f.files.get(unowned).removed, false);
});

test('switching store kind or identity cannot redirect queued jobs or prune another store receipts', async (t) => {
  const f = await fixture(t), first = await f.upload(), second = await f.upload();
  const pending = await f.queue.enqueue();
  const saved = await Promise.all([first, second, pending].map((id) => readFile(f.jobPath(id))));
  await f.queue.stop();
  for (const other of [fakeStore('fixture-repo-b'), fakeStore(f.store.identity, 'drive')]) {
    await f.makeQueue({ store: other.store, keepLast: 1 }).runOnce();
    assert.equal(other.state.uploads, 0);
    assert.equal(other.state.checks, 0);
    assert.deepEqual(other.state.removals, []);
    assert.deepEqual(await Promise.all([first, second, pending].map((id) => readFile(f.jobPath(id)))), saved);
  }
  await f.makeQueue().runOnce();
  assert.equal(f.files.has(pending), true);
  assert.equal(f.files.get(first).removed, false);
});

test('a legacy job without a store remains Drive even when its account matches the repository identity', async (t) => {
  const f = await fixture(t), id = await f.queue.enqueue();
  const path = f.jobPath(id), job = JSON.parse(await readFile(path, 'utf8'));
  delete job.store;
  job.account = f.store.identity;
  await writeFile(path, JSON.stringify(job));
  const before = await readFile(path);
  await f.queue.runOnce();
  assert.equal(f.state.uploads, 0);
  assert.equal((await f.queue.status()).pending, 1);
  assert.deepEqual(await readFile(path), before);
});
