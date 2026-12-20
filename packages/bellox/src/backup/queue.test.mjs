import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createBackupQueue } from '../../dist/backup/queue.js';
import { verifySnapshot } from '../../dist/backup/snapshot.js';

import { fakeDrive } from './testing/fake-drive.mjs';

async function fixture(t, options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'bellox-queue-'));
  const queues = [];
  t.after(async () => {
    await Promise.all(queues.map((queue) => queue.stop()));
    await rm(home, { recursive: true, force: true });
  });
  await mkdir(join(home, 'artifacts'));
  const record = join(home, 'artifacts', 'artifacts.json');
  await writeFile(record, '{"version":1,"artifacts":[]}\n');
  const drive = fakeDrive();
  let time = 1_800_000_000_000;
  const config = { home, gwscli: drive.gwscli, now: () => time, retryMs: 10, maxRetryMs: 40, pollMs: 5, ...options };
  const makeQueue = (overrides = {}) => {
    const queue = createBackupQueue({ ...config, ...overrides });
    queues.push(queue);
    return queue;
  };
  return { home, record, drive, queue: makeQueue(), makeQueue, advance: (ms) => { time += ms; } };
}

async function until(predicate) {
  // Queue progress includes real file syncs and renames. Give loaded Windows
  // runners time for those writes, while returning as soon as the state exists.
  const timeoutMs = process.platform === 'win32' ? 10_000 : 1_000;
  const deadline = performance.now() + timeoutMs;
  while (true) {
    if (await predicate()) return;
    const remaining = deadline - performance.now();
    assert.ok(remaining > 0, `Background work did not reach the expected state within ${timeoutMs} ms.`);
    await delay(Math.min(5, remaining));
  }
}

test('enqueue is local; a new worker resumes durable snapshots in the managed backups folder', async (t) => {
  const { home, record, drive, queue, makeQueue } = await fixture(t);
  const original = await readFile(record);
  const id = await queue.enqueue();
  assert.equal(drive.calls.length, 0);
  assert.equal((await queue.status()).pending, 1);
  const resumed = makeQueue();
  await resumed.runOnce();
  const status = await resumed.status();
  assert.equal(status.pending, 0);
  assert.equal(status.lastSuccess.snapshotId, id);
  assert.equal(status.lastSuccess.owned, true);
  const remote = drive.files.get(status.lastSuccess.fileId);
  const backups = drive.files.get(remote.parentId);
  assert.equal(backups.title, 'backups');
  assert.equal(drive.files.get(backups.parentId).title, 'BellOx');
  assert.equal(remote.mimeType, 'application/gzip');
  const snapshot = await verifySnapshot(drive.bytes.get(remote.id));
  assert.deepEqual(snapshot.files.find((file) => file.path === 'artifacts/artifacts.json').data, original);
  assert.deepEqual(await readFile(record), original);
  const stored = JSON.parse(await readFile(join(home, 'backup', 'queue', `${id}.json`), 'utf8'));
  assert.equal(Object.hasOwn(stored, 'archive'), false, 'receipt replaces the local archive only after success');
});

test('failed upload leaves local work available and retries the saved bytes after restart', async (t) => {
  const { record, drive, queue, makeQueue, advance } = await fixture(t);
  const original = await readFile(record);
  drive.failUploads = 1;
  await queue.enqueue();
  await queue.runOnce();
  assert.equal((await queue.status()).lastFailure.kind, 'rate-limited');
  assert.match((await queue.status()).lastFailure.message, /rate limited/i);
  assert.deepEqual(await readFile(record), original);
  await writeFile(record, '{"version":1,"artifacts":[{"name":"later"}]}\n');
  const resumed = makeQueue();
  await resumed.runOnce();
  assert.equal(drive.uploads, 1, 'backoff survives restart');
  advance(10);
  await resumed.runOnce();
  const status = await resumed.status();
  assert.equal(drive.uploads, 2);
  assert.equal(status.pending, 0);
  assert.equal(status.lastFailure.kind, 'rate-limited', 'success keeps failure history');
  const uploaded = await verifySnapshot(drive.bytes.get(status.lastSuccess.fileId));
  assert.deepEqual(uploaded.files.find((file) => file.path === 'artifacts/artifacts.json').data, original);
  assert.match(await readFile(record, 'utf8'), /later/);
});

test('a slow upload does not hold local reads, writes or enqueue; repeated worker calls share one upload', async (t) => {
  const { record, drive, queue } = await fixture(t);
  let release;
  drive.block = new Promise((resolve) => { release = resolve; });
  await queue.enqueue();
  const running = queue.runOnce();
  try {
    await until(() => drive.uploads === 1);
    await writeFile(record, 'new local state');
    assert.equal(await readFile(record, 'utf8'), 'new local state');
    await queue.enqueue();
    const sameWorker = queue.runOnce();
    assert.equal(drive.uploads, 1);
    release();
    await Promise.all([running, sameWorker]);
  } finally { release(); await running; }
});

test('one uploader per home: a held upload lock skips the pass, and a dead holder\'s lock is taken over', async (t) => {
  const { home, drive, queue, makeQueue } = await fixture(t);
  let release;
  drive.block = new Promise((resolve) => { release = resolve; });
  await queue.enqueue();
  const first = queue.runOnce();
  await until(() => drive.uploads === 1);
  const other = makeQueue(); // another process with the same home, such as the daemon's worker
  await other.runOnce();
  assert.equal(drive.uploads, 1, 'no second upload while the first holds the lock');
  release();
  await first;
  drive.block = undefined;
  assert.equal((await queue.status()).pending, 0);
  assert.equal([...drive.files.values()].filter((file) => file.title === 'backups').length, 1);
  const lock = join(home, 'backup', 'queue', 'upload.lock');
  await assert.rejects(stat(lock), { code: 'ENOENT' }, 'the holder removes its lock');

  await other.enqueue();
  await writeFile(lock, ''); // held and fresh: another process is uploading
  await other.runOnce();
  assert.equal((await other.status()).pending, 1);
  const old = new Date(Date.now() - 10 * 60_000); // not refreshed for ten minutes: its holder died
  await utimes(lock, old, old);
  await other.runOnce();
  assert.equal((await other.status()).pending, 0);
  assert.equal(drive.uploads, 2);
  await assert.rejects(stat(lock), { code: 'ENOENT' });
});

test('background worker retries without a caller awaiting Drive and stops its timer', async (t) => {
  const { drive, queue, advance } = await fixture(t);
  drive.failUploads = 1;
  queue.start();
  assert.equal(queue.request(), undefined);
  await until(async () => Boolean((await queue.status()).lastFailure));
  advance(10);
  await until(async () => Boolean((await queue.status()).lastSuccess));
  await queue.stop();
  const calls = drive.calls.length;
  await delay(30);
  assert.equal(drive.calls.length, calls);
  assert.equal((await queue.status()).pending, 0);
});

test('lost upload reply is reconciled by downloaded bytes without duplicate upload or deletion ownership', async (t) => {
  const { drive, queue, advance } = await fixture(t);
  drive.loseReply = true;
  await queue.enqueue();
  await queue.runOnce();
  assert.equal((await queue.status()).pending, 1);
  advance(10);
  await queue.runOnce();
  const status = await queue.status();
  assert.equal(status.pending, 0);
  assert.equal(drive.uploads, 1);
  assert.equal(status.lastSuccess.owned, false);
  assert.ok(drive.calls.some((call) => call.tool === 'download_file_content'));
});

test('a same-name remote file with different bytes is refused and never replaced', async (t) => {
  const { drive, queue, advance } = await fixture(t);
  drive.loseReply = true;
  await queue.enqueue();
  await queue.runOnce();
  const remoteId = [...drive.bytes.keys()][0];
  drive.bytes.set(remoteId, Buffer.from('foreign bytes'));
  advance(10);
  await queue.runOnce();
  assert.equal((await queue.status()).pending, 1);
  assert.equal(drive.uploads, 1);
  assert.deepEqual(drive.bytes.get(remoteId), Buffer.from('foreign bytes'));
});

test('duplicate backups folders and changed account both refuse upload', async (t) => {
  const { drive, queue, makeQueue, advance } = await fixture(t);
  const parent = drive.add('BellOx', 'root');
  drive.add('backups', parent.id); drive.add('backups', parent.id);
  await queue.enqueue();
  await queue.runOnce();
  assert.equal((await queue.status()).pending, 1);
  assert.equal(drive.uploads, 0);
  advance(10);
  const other = makeQueue({ gwscli: { ...drive.gwscli, account: 'other@example.com' } });
  const calls = drive.calls.length;
  await other.runOnce();
  assert.equal(drive.calls.length, calls, 'account mismatch is refused before any network call');
  assert.equal((await other.status()).lastFailure.kind, 'wrong-account');
});

test('partial temporary jobs are ignored and corrupt durable jobs never upload', async (t) => {
  const { home, drive, queue } = await fixture(t);
  const id = await queue.enqueue();
  const directory = join(home, 'backup', 'queue');
  await writeFile(join(directory, 'partial.tmp'), '{');
  await writeFile(join(directory, `${id}.json`), '{');
  await queue.runOnce();
  assert.equal(drive.uploads, 0);
  assert.ok((await queue.status()).lastFailure);
  assert.ok((await readdir(directory)).includes('partial.tmp'));
});

test('pending limit bounds offline storage and request failures stay out of local operations', async (t) => {
  const { drive, queue } = await fixture(t, { maxPending: 1 });
  const concurrent = await Promise.allSettled([queue.enqueue(), queue.enqueue()]);
  assert.equal(concurrent.filter((item) => item.status === 'fulfilled').length, 1);
  await assert.rejects(queue.enqueue());
  assert.equal(queue.request(), undefined);
  await until(async () => Boolean((await queue.status()).lastFailure));
  assert.equal((await queue.status()).pending, 1);
  assert.equal(drive.calls.length, 0);
});

test('notifications received during capture cause one follow-up snapshot', async (t) => {
  const { queue, drive } = await fixture(t);
  queue.request(); queue.request(); queue.request();
  await until(async () => (await queue.status()).pending === 2);
  assert.equal(drive.calls.length, 0);
});

test('a linked queue folder refuses work and reports the error without touching its target', async (t) => {
  const { home, queue, drive } = await fixture(t);
  await mkdir(join(home, 'backup'));
  const target = join(home, 'outside');
  await mkdir(target);
  await writeFile(join(target, 'marker'), 'unchanged');
  await symlink(target, join(home, 'backup', 'queue'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(queue.request(), undefined);
  await until(async () => (await queue.status()).lastFailure?.kind === 'unsafe-path');
  await queue.runOnce();
  assert.equal(drive.calls.length, 0);
  assert.deepEqual(await readdir(target), ['marker']);
  assert.equal(await readFile(join(target, 'marker'), 'utf8'), 'unchanged');
});

test('stop waits for an in-flight upload and its receipt before shutdown completes', async (t) => {
  const { home, drive, queue } = await fixture(t);
  let release;
  drive.block = new Promise((resolve) => { release = resolve; });
  const id = await queue.enqueue();
  const running = queue.runOnce();
  try {
    await until(() => drive.uploads === 1);
    let stopped = false;
    const draining = queue.stop();
    assert.equal(queue.stop(), draining, 'repeated stop calls share the drain');
    assert.throws(() => queue.start(), /shutdown/);
    const stopping = draining.then(() => { stopped = true; });
    await delay(10);
    assert.equal(stopped, false, 'shutdown must wait while the upload is held');
    release();
    await stopping;
    const job = JSON.parse(await readFile(join(home, 'backup', 'queue', `${id}.json`), 'utf8'));
    assert.equal(job.receipt.fileId, [...drive.bytes.keys()][0]);
  } finally { release(); await running; }
});

test('stop drains accepted captures, coalesced notifications and failure writes', async (t) => {
  const { home, drive, queue } = await fixture(t, { maxPending: 1 });
  queue.request(); queue.request(); // Capture, then a coalesced queue-full failure.
  await queue.stop();
  const directory = join(home, 'backup', 'queue');
  const names = await readdir(directory);
  assert.equal(names.filter((name) => name.endsWith('.json')).length, 2);
  assert.equal(names.some((name) => name.endsWith('.tmp')), false);
  assert.equal(JSON.parse(await readFile(join(directory, 'failure.json'), 'utf8')).kind, 'queue-full');
  assert.equal(queue.request(), undefined);
  await assert.rejects(queue.enqueue(), /stopped/);
  await queue.runOnce();
  assert.equal(drive.calls.length, 0);
  queue.start(); // Restart is allowed after shutdown has finished.
  await until(async () => Boolean((await queue.status()).lastSuccess));
  await queue.stop();
});

test('status reads never create state folders, before start or after stop', async (t) => {
  const { home, queue } = await fixture(t);
  assert.equal((await queue.status()).pending, 0);
  await queue.stop();
  assert.equal((await queue.status()).pending, 0);
  assert.deepEqual(await readdir(home), ['artifacts']);
});

async function uploadNext(fixture) {
  fixture.advance(1);
  const id = await fixture.queue.enqueue();
  await fixture.queue.runOnce();
  const job = JSON.parse(await readFile(join(fixture.home, 'backup', 'queue', `${id}.json`), 'utf8'));
  return job.receipt;
}

test('retention defaults to ten snapshots and a changed keepLast applies after restart', async (t) => {
  const f = await fixture(t);
  const receipts = [];
  for (let index = 0; index < 11; index++) receipts.push(await uploadNext(f));
  assert.deepEqual(receipts.map((receipt) => f.drive.files.get(receipt.fileId).trashed), [true, ...Array(10).fill(false)]);
  await f.queue.stop();
  const resumed = f.makeQueue({ keepLast: 2 });
  await resumed.runOnce();
  assert.deepEqual(receipts.map((receipt) => f.drive.files.get(receipt.fileId).trashed), [...Array(9).fill(true), false, false]);
  assert.equal((await resumed.status()).lastSuccess.snapshotId, receipts.at(-1).snapshotId);
  const calls = f.drive.calls.length;
  await resumed.runOnce();
  assert.equal(f.drive.calls.length, calls, 'completed retention does not repeat remote operations');
  for (const keepLast of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => f.makeQueue({ keepLast }), /keepLast/);
});

test('retention only counts owned snapshots with unchanged metadata in this account and folder', async (t) => {
  const f = await fixture(t, { keepLast: 100 });
  const receipts = [];
  for (let index = 0; index < 7; index++) receipts.push(await uploadNext(f));
  f.drive.files.get(receipts[1].fileId).parentId = 'elsewhere';
  f.drive.files.get(receipts[2].fileId).title = 'kept-by-user.gz';
  f.drive.files.get(receipts[3].fileId).owner = 'other@example.com';
  delete f.drive.files.get(receipts[4].fileId).parentId;
  const foreignPath = join(f.home, 'backup', 'queue', `${receipts[5].snapshotId}.json`);
  const foreign = JSON.parse(await readFile(foreignPath, 'utf8'));
  foreign.account = 'other@example.com';
  await writeFile(foreignPath, JSON.stringify(foreign));
  f.drive.loseReply = true;
  const adoptedId = await f.queue.enqueue();
  await f.queue.runOnce();
  f.advance(10);
  await f.queue.runOnce();
  const adopted = JSON.parse(await readFile(join(f.home, 'backup', 'queue', `${adoptedId}.json`), 'utf8')).receipt;
  assert.equal(adopted.owned, false);
  const unknown = f.drive.add('bellox-00000000-0000-0000-0000-000000000000.json.gz', receipts[0].folderId, 'application/gzip');
  await f.queue.stop();
  await f.makeQueue({ keepLast: 1 }).runOnce();
  assert.deepEqual(f.drive.calls.filter((call) => call.tool === 'trash_file').map((call) => call.flags.fileId), [receipts[0].fileId]);
  for (const receipt of [...receipts.slice(1), adopted]) assert.equal(f.drive.files.get(receipt.fileId).trashed, false);
  assert.equal(unknown.trashed, false);
});

test('retention rechecks metadata immediately before trashing an old snapshot', async (t) => {
  const f = await fixture(t, { keepLast: 100 });
  const old = await uploadNext(f);
  await uploadNext(f);
  const call = f.drive.gwscli.call;
  let reads = 0;
  f.drive.gwscli.call = async (service, tool, flags) => {
    if (tool === 'get_file_metadata' && flags.fileId === old.fileId && ++reads === 2) {
      f.drive.files.get(old.fileId).parentId = 'moved-before-trash';
    }
    return call(service, tool, flags);
  };
  await f.queue.stop();
  await f.makeQueue({ keepLast: 1 }).runOnce();
  assert.equal(reads, 2);
  assert.equal(f.drive.files.get(old.fileId).trashed, false);
  assert.equal(f.drive.calls.some((entry) => entry.tool === 'trash_file'), false);
});

for (const failure of ['failTrash', 'loseTrashReply']) {
  test(`retention ${failure} is recorded and retried without changing local work`, async (t) => {
    const f = await fixture(t, { keepLast: 1 });
    const old = await uploadNext(f);
    f.drive[failure] = 1;
    const latest = await uploadNext(f);
    const status = await f.queue.status();
    assert.equal(status.pending, 0);
    assert.equal(status.lastSuccess.snapshotId, latest.snapshotId);
    assert.equal(status.lastFailure.kind, 'retention-failure');
    assert.match(status.lastFailure.message, /Trash/);
    await writeFile(f.record, '{"version":1,"artifacts":[{"name":"local-change"}]}\n');
    const calls = f.drive.calls.length;
    await f.queue.runOnce();
    assert.equal(f.drive.calls.length, calls, 'retention failure is throttled between uploads');
    if (failure === 'failTrash') {
      f.advance(10);
      await f.queue.runOnce();
      assert.equal(f.drive.files.get(old.fileId).trashed, true, 'the same worker retries when backoff expires');
    }
    await f.queue.stop();
    const resumed = f.makeQueue({ keepLast: 1 });
    await resumed.runOnce();
    assert.equal(f.drive.files.get(old.fileId).trashed, true);
    assert.equal(f.drive.files.get(latest.fileId).trashed, false);
    assert.equal((await resumed.status()).lastFailure.kind, 'retention-failure', 'success preserves failure history');
    assert.equal(f.drive.calls.filter((entry) => entry.tool === 'trash_file').length, failure === 'failTrash' ? 2 : 1);
    const saved = JSON.parse(await readFile(join(f.home, 'backup', 'queue', `${old.snapshotId}.json`), 'utf8'));
    assert.equal(saved.receipt.trashed, true);
    assert.match(await readFile(f.record, 'utf8'), /local-change/);
  });
}
