import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { test } from 'node:test';
import { x as extract } from 'tar';
import { handleBackupCommand } from '../../dist/backup/command.js';
import { createBackupQueue } from '../../dist/backup/queue.js';
import { startBackupWorker } from '../../dist/backup/worker.js';
import { fakeDrive } from './testing/fake-drive.mjs';
import { cleanup, fakeGwscli, PROFILE } from '../google/testing/fake.mjs';
import { fakeGitHub } from '../archive/fake-github.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'oxbell-archive-command-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home'), file = join(root, 'report.bin'), folder = join(root, 'finished');
  await mkdir(join(home, 'google'), { recursive: true });
  await mkdir(join(home, 'artifacts'));
  await writeFile(join(home, 'artifacts', 'artifacts.json'), '{"version":1,"artifacts":[]}');
  await mkdir(join(folder, 'empty'), { recursive: true });
  await writeFile(file, Buffer.from([0, 1, 127, 255]));
  await writeFile(join(folder, 'result.txt'), 'Finished result.\n');
  await writeFile(join(root, 'unselected.txt'), 'Not selected.');
  const drive = fakeDrive(), managed = drive.add('Renamed OxBell', 'moved-parent');
  await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'owner@example.com', id: managed.id, name: 'OxBell' }));
  return { root, home, file, folder, drive, managed, io: { home, gwscli: drive.gwscli } };
}

async function json(args, io) {
  const stdout = [], stderr = [];
  const code = await handleBackupCommand([...args, '--json'], {
    ...io, print: (text) => stdout.push(text), error: (text) => stderr.push(text),
  });
  assert.equal(stdout.length, 1, 'one complete JSON document');
  assert.deepEqual(stderr, []);
  return { code, value: JSON.parse(stdout[0]) };
}

async function retry(t, home, drive) {
  const accounts = [];
  const worker = startBackupWorker({
    home, intervalMs: 3_600_000, queue: { now: () => Date.now() + 61_000 },
    gwscliFor: (account) => { accounts.push(account); return drive.gwscli; },
  });
  t.after(() => worker.stop());
  await worker.runOnce();
  await worker.stop();
  assert.deepEqual(accounts, ['owner@example.com']);
}

test('archive uploads only the named file and folder under the saved Project folder and returns their locations', async (t) => {
  const { root, file, folder, drive, managed, io } = await fixture(t);
  const before = await stat(file), bytes = await readFile(file);
  const args = ['archive', file, folder, '--project', 'project-one'];
  const result = await json(args, io);
  assert.equal(result.code, 0);
  assert.deepEqual(result.value.archives.map(({ path, name, kind, project, queued, uploaded }) => ({ path, name, kind, project, queued, uploaded })), [
    { path: file, name: 'report.bin', kind: 'file', project: 'project-one', queued: true, uploaded: true },
    { path: folder, name: 'finished', kind: 'directory', project: 'project-one', queued: true, uploaded: true },
  ]);
  const area = [...drive.files.values()].find(({ title, parentId }) => title === 'archive' && parentId === managed.id);
  assert.ok(area, 'archive area uses the saved folder ID even after rename and move');
  const project = [...drive.files.values()].find(({ title, parentId }) => title === 'project-one' && parentId === area.id);
  assert.ok(project);
  for (const item of result.value.archives) {
    const remote = drive.files.get(item.destination.fileId);
    assert.equal(remote.parentId, project.id);
    assert.equal(item.destination.folderId, project.id);
    assert.equal(item.destination.name, remote.title);
    assert.equal(item.destination.path, `archive/project-one/${remote.title}`);
    assert.ok(item.destination.url.includes(item.destination.fileId));
    assert.match(item.archiveId, /^[0-9a-f-]{36}$/);
  }
  assert.deepEqual(drive.bytes.get(result.value.archives[0].destination.fileId), bytes);
  const unpacked = join(root, 'unpacked');
  await mkdir(unpacked);
  await pipeline(Readable.from(drive.bytes.get(result.value.archives[1].destination.fileId)), extract({ cwd: unpacked }));
  assert.deepEqual(await readdir(unpacked), ['finished']);
  assert.deepEqual((await readdir(join(unpacked, 'finished'))).sort(), ['empty', 'result.txt']);
  assert.equal(await readFile(join(unpacked, 'finished', 'result.txt'), 'utf8'), 'Finished result.\n');
  assert.deepEqual(await readFile(file), bytes);
  assert.equal((await stat(file)).mtimeMs, before.mtimeMs);
  assert.equal(drive.uploads, 2);

  const repeated = await json(args, io);
  assert.equal(repeated.code, 0);
  assert.deepEqual(repeated.value.archives.map(({ destination }) => destination.fileId), result.value.archives.map(({ destination }) => destination.fileId));
  assert.equal(drive.uploads, 2, 'unchanged work never creates a second remote copy');
  assert.deepEqual((await json(['list'], io)).value.snapshots, [], 'finished work is separate from memory snapshots');

  const other = await json(['archive', file, '--project', 'project-two'], io);
  assert.equal(other.code, 0);
  assert.notEqual(other.value.archives[0].destination.folderId, project.id);
  assert.equal(drive.uploads, 3, 'the same work can belong to another Project');
});

test('a failed archive remains queued and the daemon retries captured bytes without the source', async (t) => {
  const { home, file, drive, io } = await fixture(t);
  const original = await readFile(file);
  drive.failUploads = 1;
  const result = await json(['archive', file], io);
  assert.equal(result.code, 0);
  const item = result.value.archives[0];
  assert.equal(item.uploaded, false);
  assert.equal(item.failure.kind, 'rate-limited');
  assert.match(item.destination.path, /^archive\/[^/]+$/);
  assert.equal((await json(['status'], io)).value.pending, 1);
  await rm(file);
  await retry(t, home, drive);
  const status = (await json(['status'], io)).value;
  assert.equal(status.pending, 0);
  assert.deepEqual(drive.bytes.get(status.lastSuccess.fileId), original);
  assert.equal(drive.uploads, 2);
});

test('a lost create response is reconciled on retry instead of duplicating an archive', async (t) => {
  const { home, file, drive, io } = await fixture(t);
  drive.loseReply = true;
  const failed = await json(['archive', file, '--project', 'project-one'], io);
  assert.equal(failed.value.archives[0].uploaded, false);
  assert.equal(drive.uploads, 1);
  await retry(t, home, drive);
  assert.equal((await json(['status'], io)).value.pending, 0);
  assert.equal(drive.uploads, 1);
  assert.equal(drive.bytes.size, 1);
});

test('missing input refuses the entire request before queueing or contacting Drive', async (t) => {
  const { home, root, file, drive, io } = await fixture(t);
  const before = await readdir(home);
  const result = await json(['archive', file, join(root, 'missing')], io);
  assert.equal(result.code, 1);
  assert.equal(result.value.code, 'path-not-found');
  assert.equal(drive.calls.length, 0);
  assert.deepEqual(await readdir(home), before);
});

test('archive validates its options before any side effect', async (t) => {
  const { home, file, drive, io } = await fixture(t);
  const before = await readdir(home);
  for (const args of [
    ['archive'], ['archive', file, '--to', 'destination'], ['archive', file, '--overwrite'],
    ['archive', file, '--project', '../outside'], ['archive', file, '--project', ''],
    ['archive', file, '--project', 'one', '--project', 'two'], ['now', '--project', 'one'],
    ['list', '--project', 'one'], ['status', '--project', 'one'],
    ['archive', file, '--repository', 'example-org/archive-a'], ['archive', file, '--credential', 'archive-token'],
    ['store', '--project', 'one'], ['store', 'drive', '--project', 'one'],
    ['store', 'github', '--repository', 'example-org/archive-a', '--credential', 'archive-token', '--project', 'one'],
  ]) {
    const result = await json(args, io);
    assert.equal(result.code, 2, JSON.stringify(args));
    assert.equal(result.value.code, 'usage');
  }
  assert.equal(drive.calls.length, 0);
  assert.deepEqual(await readdir(home), before);
});

test('archive uses the checked Google adapter and queues a wrong-account failure', async (t) => {
  const { home, file } = await fixture(t);
  t.after(cleanup);
  const fake = fakeGwscli({ 'people get_user_profile': { stdout: { emailAddress: 'different@example.com' } } });
  const result = await json(['archive', file], { home, gwscli: fake.gwscli });
  assert.equal(result.code, 0);
  assert.equal(result.value.archives[0].uploaded, false);
  assert.equal(result.value.archives[0].failure.kind, 'wrong-account');
  assert.deepEqual(fake.calls(), [PROFILE]);
});

test('snapshot retention preserves archived work', async (t) => {
  const { file, drive, io } = await fixture(t);
  const archived = (await json(['archive', file], io)).value.archives[0];
  const queue = createBackupQueue({ ...io, keepLast: 1 });
  t.after(() => queue.stop());
  await queue.enqueue();
  await queue.runOnce();
  await queue.enqueue();
  await queue.runOnce();
  assert.equal(drive.files.get(archived.destination.fileId).trashed, false);
  assert.equal([...drive.files.values()].filter(({ trashed }) => trashed).length, 1, 'only the older memory snapshot is pruned');
});

test('queue-full rejects the whole archive batch before accepting any path', async (t) => {
  const { root, home, drive, io } = await fixture(t);
  const paths = [];
  for (let index = 0; index < 11; index++) {
    const path = join(root, `result-${index}.txt`);
    await writeFile(path, `Result ${index}.`);
    paths.push(path);
  }
  const result = await json(['archive', ...paths], io);
  assert.equal(result.code, 1);
  assert.equal(result.value.code, 'queue-full');
  assert.equal((await json(['status'], io)).value.pending, 0);
  assert.equal((await readdir(join(home, 'backup', 'queue'))).filter((name) => /^[0-9a-f-]{36}\.json$/.test(name)).length, 0);
  assert.equal(drive.calls.length, 0);
});

test('a repeated path in the same command gets two receipts but only one job and upload', async (t) => {
  const { home, file, drive, io } = await fixture(t);
  const result = await json(['archive', file, file], io);
  assert.equal(result.code, 0);
  assert.equal(result.value.archives.length, 2);
  assert.deepEqual(result.value.archives[0], result.value.archives[1]);
  assert.equal((await readdir(join(home, 'backup', 'queue'))).filter((name) => /^[0-9a-f-]{36}\.json$/.test(name)).length, 1);
  assert.equal(drive.uploads, 1);
});

test('repeating a pending archive reuses its job without bypassing retry backoff', async (t) => {
  const { home, file, drive, io } = await fixture(t);
  drive.failUploads = 1;
  const first = (await json(['archive', file], io)).value.archives[0];
  const jobPath = join(home, 'backup', 'queue', `${first.archiveId}.json`);
  const before = JSON.parse(await readFile(jobPath, 'utf8'));
  const repeated = (await json(['archive', file], io)).value.archives[0];
  assert.equal(repeated.archiveId, first.archiveId);
  assert.equal(repeated.uploaded, false);
  assert.equal(repeated.failure.kind, 'rate-limited');
  const after = JSON.parse(await readFile(jobPath, 'utf8'));
  assert.equal(after.nextAttemptAt, before.nextAttemptAt);
  assert.equal(after.attempts, 1);
  assert.equal((await json(['status'], io)).value.pending, 1);
  assert.equal(drive.uploads, 1);
});

test('retry refuses mismatching remote bytes after a lost create response', async (t) => {
  const { home, file, drive, io } = await fixture(t);
  drive.loseReply = true;
  await json(['archive', file], io);
  const [fileId] = drive.bytes.keys();
  const changed = Buffer.from('Changed remote content.');
  drive.bytes.set(fileId, changed);
  await retry(t, home, drive);
  const status = (await json(['status'], io)).value;
  assert.equal(status.pending, 1);
  assert.equal(status.lastFailure.kind, 'invalid-remote');
  assert.equal(drive.uploads, 1);
  assert.deepEqual(drive.bytes.get(fileId), changed, 'the existing remote file is preserved');
});

test('GitHub archives named files and folders without falling back to Drive', async (t) => {
  const { root, file, folder, drive, io } = await fixture(t);
  const github = await fakeGitHub(t);
  const storeIO = { ...io, credentials: github.credentials, fetch: github.fetch };
  assert.equal((await json(['store', 'github', '--repository', 'example-org/archive-a', '--credential', 'archive-token'], storeIO)).code, 0);
  const before = await readFile(file);
  const archived = await json(['archive', file, folder, '--project', 'project-one'], storeIO);
  assert.equal(archived.code, 0);
  assert.ok(archived.value.archives.every((item) => item.uploaded));
  for (const item of archived.value.archives) {
    assert.equal(item.destination.url, `https://github.com/example-org/archive-a/blob/main/${item.destination.path}`);
  }
  const files = github.state.repositories[0].files;
  assert.deepEqual(files.get(archived.value.archives[0].destination.path).bytes, before);
  const unpacked = join(root, 'github-unpacked');
  await mkdir(unpacked);
  await pipeline(Readable.from(files.get(archived.value.archives[1].destination.path).bytes), extract({ cwd: unpacked }));
  assert.equal(await readFile(join(unpacked, 'finished', 'result.txt'), 'utf8'), 'Finished result.\n');
  const writes = github.state.calls.filter((item) => item.operationName === 'BackupPutContent').length;
  const again = await json(['archive', file, folder, '--project', 'project-one'], storeIO);
  assert.deepEqual(again.value.archives.map((item) => item.archiveId), archived.value.archives.map((item) => item.archiveId));
  assert.equal(github.state.calls.filter((item) => item.operationName === 'BackupPutContent').length, writes);
  assert.equal(drive.calls.length, 0);
  assert.equal(github.state.repositories[1].files.size, 0);
  assert.deepEqual(await readFile(file), before);
  assert.equal((await json(['store', 'drive'], storeIO)).code, 0);
  const onDrive = (await json(['archive', file, '--project', 'project-one'], storeIO)).value.archives[0];
  assert.equal(onDrive.uploaded, true);
  assert.deepEqual(drive.bytes.get(onDrive.destination.fileId), before);
});

test('GitHub selection pauses a pending archive and Drive selection resumes its captured upload', async (t) => {
  const { home, file, drive, io } = await fixture(t);
  const original = await readFile(file);
  drive.failUploads = 1;
  const archived = (await json(['archive', file], io)).value.archives[0];
  assert.equal(archived.uploaded, false);
  const jobPath = join(home, 'backup', 'queue', `${archived.archiveId}.json`);
  const queued = await readFile(jobPath);
  await rm(file);
  const github = await fakeGitHub(t);
  const storeIO = { ...io, credentials: github.credentials, fetch: github.fetch };
  assert.equal((await json(['store', 'github', '--repository', 'example-org/archive-a', '--credential', 'archive-token'], storeIO)).code, 0);
  drive.calls.length = 0;
  const accounts = [];
  const worker = startBackupWorker({
    home, credentials: github.credentials, fetch: github.fetch, intervalMs: 3_600_000, queue: { now: () => Date.now() + 61_000 },
    gwscliFor: (account) => { accounts.push(account); return drive.gwscli; },
  });
  t.after(() => worker.stop());
  await worker.runOnce();
  assert.deepEqual(accounts, []);
  assert.equal(drive.calls.length, 0);
  assert.deepEqual(await readFile(jobPath), queued, 'pausing preserves bytes, attempts and retry timing');
  assert.equal((await json(['status'], storeIO)).value.pending, 1);

  assert.equal((await json(['store', 'drive'], storeIO)).code, 0);
  await worker.runOnce();
  await worker.stop();
  const status = (await json(['status'], storeIO)).value;
  assert.equal(status.pending, 0);
  assert.deepEqual(accounts, ['owner@example.com']);
  assert.deepEqual(drive.bytes.get(status.lastSuccess.fileId), original);
  assert.equal(drive.uploads, 2);
  assert.equal(github.state.calls.some((item) => item.operationName === 'BackupPutContent'), false);
});
