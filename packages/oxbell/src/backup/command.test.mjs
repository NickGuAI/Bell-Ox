import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { handleBackupCommand } from '../../dist/backup/command.js';
import { createBackupQueue } from '../../dist/backup/queue.js';
import { startBackupWorker } from '../../dist/backup/worker.js';
import { fakeDrive } from './testing/fake-drive.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'oxbell-command-test-'));
  const home = join(root, 'home'), record = join(home, 'artifacts', 'artifacts.json');
  await mkdir(join(home, 'artifacts'), { recursive: true });
  await writeFile(record, '{"version":1,"artifacts":[]}\n');
  const drive = fakeDrive(), io = { home, gwscli: drive.gwscli };
  const worker = createBackupQueue(io);
  t.after(async () => { await worker.stop(); await rm(root, { recursive: true, force: true }); });
  return { root, home, record, drive, io, worker };
}

async function run(args, io = {}) {
  const stdout = [], stderr = [];
  const code = await handleBackupCommand(args, { ...io, print: (text) => stdout.push(text), error: (text) => stderr.push(text) });
  return { code, stdout, stderr };
}
async function json(args, io) {
  const result = await run([...args, '--json'], io);
  assert.equal(result.stdout.length, 1, 'JSON is one complete output document');
  assert.deepEqual(result.stderr, []);
  return { code: result.code, value: JSON.parse(result.stdout[0]) };
}
const mutations = (calls) => calls.filter(({ tool }) => ['create_file', 'copy_file', 'trash_file'].includes(tool));

test('now drains a full offline native queue before capturing the latest state', async (t) => {
  const { io, worker, drive } = await fixture(t);
  const pending = [];
  for (let i = 0; i < 10; i++) pending.push(await worker.enqueue());
  assert.equal(drive.uploads, 0);
  const result = await json(['now'], io);
  assert.equal(result.code, 0);
  assert.equal(result.value.uploaded, true);
  assert.equal(drive.uploads, 11);
  assert.equal((await worker.status()).pending, 0);
  for (const id of pending) assert.equal((await worker.snapshot(id)).uploaded, true);
});

test('now uploads right away; list, restore and status compose', async (t) => {
  const { root, home, record, drive, io } = await fixture(t);
  const original = await readFile(record);
  const queued = await json(['now'], io);
  assert.equal(queued.code, 0);
  assert.equal(queued.value.queued, true);
  assert.equal(queued.value.uploaded, true);
  assert.equal(queued.value.failure, undefined);
  const { snapshotId } = queued.value;
  assert.equal(drive.uploads, 1, 'now uploads in its own process');
  assert.equal(JSON.parse(await readFile(join(home, 'backup', 'queue', `${snapshotId}.json`), 'utf8')).id, snapshotId);
  const status = await json(['status'], io);
  assert.equal(status.value.pending, 0);
  assert.equal(status.value.lastSuccess.snapshotId, snapshotId);
  drive.calls.length = 0;
  const listed = await json(['list'], io);
  assert.deepEqual(listed, { code: 0, value: { snapshots: [{ snapshotId, fileId: status.value.lastSuccess.fileId }] } });
  assert.equal(drive.calls.some(({ tool }) => tool === 'download_file_content'), false, 'list does not download snapshots');
  const destination = join(root, 'restored');
  const restored = await json(['restore', snapshotId, '--to', destination], io);
  assert.equal(restored.code, 0);
  assert.equal(restored.value.snapshotId, snapshotId);
  assert.equal(restored.value.destination, await realpath(destination));
  assert.deepEqual(await readFile(join(destination, 'artifacts', 'artifacts.json')), original);
  await writeFile(join(destination, 'artifacts', 'artifacts.json'), 'keep existing state');
  assert.equal((await json(['restore', snapshotId, '--to', destination], io)).code, 1);
  assert.equal(await readFile(join(destination, 'artifacts', 'artifacts.json'), 'utf8'), 'keep existing state');
  assert.equal((await json(['restore', snapshotId, '--to', destination, '--overwrite'], io)).code, 0);
  assert.deepEqual(await readFile(record), original);
  assert.equal(mutations(drive.calls).length, 0, 'list and restore never mutate Drive');
});

test('a failed upload stays queued and the worker uploads it later as the saved account', async (t) => {
  const { home, drive, io } = await fixture(t);
  drive.failUploads = 1;
  const queued = await json(['now'], io);
  assert.equal(queued.code, 0);
  assert.equal(queued.value.uploaded, false);
  assert.equal(queued.value.failure.kind, 'rate-limited');
  const text = await run(['now'], { ...io });
  assert.match(text.stdout.join('\n'), /^Uploaded snapshot [0-9a-f-]{36} to Drive\.$/, 'the next now uploads its own snapshot');
  assert.equal((await json(['status'], io)).value.pending, 1, 'the failed snapshot waits for its retry time');
  // The failed attempt saved the managed folder, as oxbell drive ensure does; the worker reads that account.
  const accounts = [];
  const worker = startBackupWorker({
    home, intervalMs: 3_600_000, queue: { now: () => Date.now() + 61_000 },
    gwscliFor: (account) => { accounts.push(account); return drive.gwscli; },
  });
  t.after(() => worker.stop());
  await worker.runOnce();
  assert.deepEqual(accounts, ['owner@example.com']);
  const status = await json(['status'], io);
  assert.equal(status.value.pending, 0);
  assert.equal(drive.uploads, 3);
});

test('now leaves its snapshot to an upload in progress in another process', async (t) => {
  const { home, drive, io } = await fixture(t);
  await mkdir(join(home, 'backup', 'queue'), { recursive: true });
  await writeFile(join(home, 'backup', 'queue', 'upload.lock'), '');
  const queued = await json(['now'], io);
  assert.equal(queued.code, 0);
  assert.deepEqual([queued.value.uploaded, queued.value.failure], [false, undefined]);
  assert.match((await run(['now'], io)).stdout.join('\n'), /It goes up on the next upload pass/);
  assert.equal(drive.uploads, 0);
  assert.equal((await json(['status'], io)).value.pending, 2);
});

test('list is read-only for empty Drive and a fresh machine; saved folder IDs survive a rename', async (t) => {
  const { root, home, drive, io, worker } = await fixture(t);
  const before = await readdir(home);
  assert.deepEqual(await json(['list'], io), { code: 0, value: { snapshots: [] } });
  assert.deepEqual(await readdir(home), before);
  assert.equal(drive.files.size, 0);
  await json(['now'], io);
  await worker.runOnce();
  const freshHome = join(root, 'new-machine');
  drive.calls.length = 0;
  assert.equal((await json(['list'], { ...io, home: freshHome })).value.snapshots.length, 1);
  await assert.rejects(stat(freshHome), { code: 'ENOENT' });
  const managed = [...drive.files.values()].find(({ title }) => title === 'OxBell');
  managed.title = 'Renamed'; managed.parentId = 'different-parent';
  const folderId = (await worker.status()).lastSuccess.folderId;
  drive.add('unrelated.txt', folderId, 'text/plain');
  drive.add('oxbell-not-a-snapshot.json.gz', folderId, 'application/gzip');
  assert.equal((await json(['list'], io)).value.snapshots.length, 1);
  assert.equal(mutations(drive.calls).length, 0);
});

test('status exposes upload failure and reason without changing local work', async (t) => {
  const { record, drive, io, worker } = await fixture(t);
  const original = await readFile(record);
  drive.failUploads = 1;
  await json(['now'], io);
  await worker.runOnce();
  const result = await json(['status'], io);
  assert.equal(result.code, 0);
  assert.equal(result.value.pending, 1);
  assert.equal(result.value.lastFailure.kind, 'rate-limited');
  assert.match(result.value.lastFailure.message, /rate limited/i);
  const text = await run(['status'], io);
  assert.equal(text.code, 0);
  assert.match(text.stdout.join('\n'), /rate limited/i);
  assert.deepEqual(await readFile(record), original);
});

test('status and help work without sign-in or creating an absent home', async (t) => {
  const { root } = await fixture(t);
  const io = { home: join(root, 'absent') };
  assert.equal((await json(['status'], io)).value.pending, 0);
  await assert.rejects(stat(io.home), { code: 'ENOENT' });
  for (const args of [[], ['help'], ['--help'], ['-h']]) {
    const result = await run(args, io);
    assert.equal(result.code, 0);
    assert.match(result.stdout.join('\n'), /oxbell backup/);
  }
  assert.match((await json(['help'], io)).value.help, /oxbell backup/);
  const globalJson = await run(['--json', 'status'], io);
  assert.equal(JSON.parse(globalJson.stdout[0]).pending, 0);
});

test('usage errors are typed, do not echo arguments and have no effects', async (t) => {
  const { home, drive, io } = await fixture(t);
  const before = await readdir(home);
  for (const args of [
    ['unexpected-input'], ['now', 'unexpected-input'], ['list', '--overwrite'], ['status', '--to', 'unexpected-input'],
    ['restore'], ['restore', 'unexpected-input'], ['now', '--unknown'], ['now', '--json'], ['restore', 'unexpected-input', '--to', 'a', '--to', 'b'],
  ]) {
    const result = await json(args, io);
    assert.equal(result.code, 2, JSON.stringify(args));
    assert.equal(result.value.code, 'usage');
    assert.equal(result.value.error.includes('unexpected-input'), false);
  }
  const text = await run(['unknown'], io);
  assert.equal(text.code, 2);
  assert.deepEqual(text.stdout, []);
  assert.equal(text.stderr.length, 1);
  assert.equal(drive.calls.length, 0);
  assert.deepEqual(await readdir(home), before);
});

test('remote commands use the saved Google account; missing and damaged selections say what to run', async (t) => {
  const { root, home, drive, io } = await fixture(t);
  const remote = [['now'], ['list'], ['restore', '00000000-0000-0000-0000-000000000000', '--to', join(root, 'restored')]];
  for (const args of remote) {
    const result = await json(args, { home });
    assert.equal(result.code, 1);
    assert.equal(result.value.code, 'setup-required');
    assert.match(result.value.error, /oxbell drive ensure --account EMAIL/);
  }
  const text = await run(['now'], { home });
  assert.match(text.stderr.join('\n'), /^Error: No Google account and OxBell folder are selected for OxBell yet\. Run oxbell setup, or: oxbell drive ensure --account EMAIL/);
  await assert.rejects(readdir(join(home, 'backup')), { code: 'ENOENT' }, 'nothing is captured without an account');

  const saved = join(home, 'google', 'drive-folder.json');
  await mkdir(join(home, 'google'));
  await writeFile(saved, '{"account":');
  for (const args of remote) {
    const result = await json(args, { home });
    assert.equal(result.code, 1);
    assert.equal(result.value.code, 'selection-damaged');
    assert.ok(result.value.error.includes(`Fix or delete ${saved}`), result.value.error);
  }
  assert.equal((await json(['status'], { home })).code, 0, 'status stays offline and ignores the selection');

  // A saved selection is used: no gwscli on PATH, so the upload fails, but the snapshot is queued as that account.
  await writeFile(saved, JSON.stringify({ account: 'saved@example.com', id: 'folder-id', name: 'OxBell' }));
  const env = { PATH: join(root, 'no-gwscli') };
  const queued = await json(['now'], { home, env });
  assert.equal(queued.code, 0);
  assert.equal(queued.value.uploaded, false);
  assert.equal(queued.value.failure.kind, 'not-installed');
  const job = JSON.parse(await readFile(join(home, 'backup', 'queue', `${queued.value.snapshotId}.json`), 'utf8'));
  assert.equal(job.account, 'saved@example.com');
  assert.equal((await json(['list'], { home, env })).value.code, 'not-installed');
  drive.gwscli.call = async () => ({ ok: false, error: { kind: 'no-access', message: 'Not accessible.', hint: 'Check access.' } });
  const failure = await json(['list'], io);
  assert.equal(failure.code, 1);
  assert.equal(failure.value.code, 'no-access');
});

test('scheduled backup fails closed without setup consent and uploads with it', async (t) => {
  const { home, drive, io } = await fixture(t);
  const skipped = await json(['now', '--scheduled'], { home });
  assert.equal(skipped.code, 0, 'the weekly chain is not failed by a missing consent');
  assert.deepEqual(skipped.value, { skipped: 'consent-required' });
  await assert.rejects(stat(join(home, 'backup')), 'nothing is queued without consent');
  assert.equal((await run(['status', '--scheduled'], { home })).code, 2, '--scheduled belongs to now only');
  const uploaded = await json(['now', '--scheduled'], io);
  assert.equal(uploaded.code, 0);
  assert.equal(drive.uploads, 1, 'with consent the scheduled run uploads like now');
});
