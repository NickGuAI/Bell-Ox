import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createBackupQueue } from '../../dist/backup/queue.js';
import { verifySnapshot } from '../../dist/backup/snapshot.js';

const account = 'owner@example.com';
const folderMime = 'application/vnd.google-apps.folder';
const ok = (value) => ({ ok: true, value });
const failed = (kind, message) => ({ ok: false, error: { kind, message, hint: 'Try again.' } });

// Fake transport beneath the real Workspace adapter. No subprocess or service call.
function fakeDrive() {
  const files = new Map(), bytes = new Map(), calls = [];
  const fake = { files, bytes, calls, uploads: 0, failUploads: 0, loseReply: false, block: undefined };
  fake.add = (title, parentId, mimeType = folderMime) => {
    const file = { id: `file-${files.size + 1}`, title, parentId, mimeType, owner: account, trashed: false };
    files.set(file.id, file);
    return file;
  };
  fake.gwscli = { account, async call(service, tool, flags = {}) {
    calls.push({ service, tool, flags });
    assert.equal(service, 'drive');
    if (tool === 'search_files') {
      const matches = [...files.values()].filter((file) => !file.trashed && ['title', 'parentId', 'mimeType'].every((key) => {
        const value = new RegExp(`${key} = '([^']*)'`).exec(flags.query)?.[1];
        return value === undefined || file[key] === value;
      }));
      return ok({ files: matches });
    }
    if (tool === 'get_file_metadata') return files.has(flags.fileId) ? ok(files.get(flags.fileId)) : failed('not-found', 'Missing file.');
    if (tool === 'create_file') {
      if (!flags.filePath) return ok(fake.add(flags.title, flags.parentId, flags.contentMimeType));
      fake.uploads++;
      if (fake.block) await fake.block;
      if (fake.failUploads-- > 0) return failed('rate-limited', 'Upload rate limited.');
      const file = fake.add(flags.title, flags.parentId, flags.contentMimeType);
      bytes.set(file.id, await readFile(flags.filePath));
      if (fake.loseReply) { fake.loseReply = false; return failed('failed', 'Upload response was lost.'); }
      return ok(file);
    }
    if (tool === 'download_file_content') {
      await writeFile(flags.destinationPath, bytes.get(flags.fileId));
      return ok({});
    }
    throw new Error(`Unexpected fake operation ${tool}`);
  } };
  return fake;
}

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
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await predicate()) return;
    await delay(5);
  }
  assert.fail('Background work did not reach the expected state.');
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
