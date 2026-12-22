import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fakeGitHub } from '../archive/fake-github.mjs';
import { createCredentialStore } from '../../dist/credentials/store.js';
import { fakeCredentialsGoogle } from '../credentials/fake.mjs';
import { fakeDrive } from './testing/fake-drive.mjs';
import { handleBackupCommand } from '../../dist/backup/command.js';
import { readBackupSelection, writeBackupSelection } from '../../dist/backup/selection.js';
import { createBackupQueue } from '../../dist/backup/queue.js';
import { startBackupWorker } from '../../dist/backup/worker.js';

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'oxbell-selection-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const fake = await fakeGitHub(t), drive = fakeDrive();
  await mkdir(join(home, 'google'));
  await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'owner@example.com', id: 'fixture-folder', name: 'OxBell' }));
  const io = { home, credentials: fake.options.credentials, fetch: fake.options.fetch, gwscli: drive.gwscli };
  const select = ['store', 'github', '--repository', 'example-org/archive-a', '--credential', fake.options.credentialName];
  return { home, fake, drive, io, select, path: join(home, 'backup', 'store.json') };
}
async function run(args, io) {
  const output = [], errors = [];
  const code = await handleBackupCommand([...args, '--json'], { ...io, print: (text) => output.push(text), error: (text) => errors.push(text) });
  assert.equal(output.length, 1);
  assert.deepEqual(errors, []);
  return { code, value: JSON.parse(output[0]) };
}

test('Drive defaults and offline display need no GitHub, credential or Google call', async (t) => {
  const { home } = await fixture(t);
  const absent = join(home, 'absent');
  const io = { home: absent, credentials: { withValues() { throw new Error('unexpected credential access'); } }, fetch() { throw new Error('unexpected GitHub access'); } };
  assert.deepEqual(await run(['store'], io), { code: 0, value: { version: 1, store: 'drive' } });
  assert.deepEqual((await run(['status'], io)).value, { pending: 0 });
  await assert.rejects(stat(absent), { code: 'ENOENT' });
  assert.equal((await run(['store', 'drive'], io)).code, 0);
  assert.deepEqual(await readBackupSelection(absent), { version: 1, store: 'drive' });
});

test('private choice persists repo identity and named credential; switching resumes unchanged Drive jobs', async (t) => {
  const { home, fake, drive, io, select, path } = await fixture(t);
  const queue = createBackupQueue({ home, gwscli: drive.gwscli });
  const id = await queue.enqueue();
  await queue.stop();
  const jobPath = join(home, 'backup', 'queue', `${id}.json`), original = await readFile(jobPath);
  const chosen = await run(select, io);
  assert.equal(chosen.code, 0);
  assert.equal(chosen.value.repositoryId, 'fixture-repo-a');
  assert.equal(chosen.value.googleAccount, 'owner@example.com');
  const bytes = await readFile(path, 'utf8');
  assert.equal(bytes.includes('fixture-token'), false);
  assert.deepEqual(await readBackupSelection(home), chosen.value);
  assert.equal((await run(['status'], io)).value.store.repository, 'example-org/archive-a');
  const calls = fake.state.calls.length;
  assert.deepEqual((await run(['store'], { home })).value, chosen.value);
  assert.equal(fake.state.calls.length, calls, 'display stays offline');
  assert.deepEqual((await run(['list'], io)).value.snapshots, []);
  assert.equal((await run(['restore', id, '--to', join(home, 'restored')], io)).value.code, 'not-found');
  assert.equal(drive.calls.length, 0);
  const worker = startBackupWorker({ home, credentials: fake.credentials, fetch: fake.fetch, intervalMs: 3_600_000, gwscliFor: () => drive.gwscli });
  t.after(() => worker.stop());
  await worker.runOnce();
  assert.equal(drive.calls.length, 0, 'worker does not fall back to Drive');
  assert.deepEqual(await readFile(jobPath), original);
  assert.equal((await run(['store', 'drive'], io)).code, 0);
  await worker.runOnce();
  await worker.stop();
  assert.equal(drive.uploads, 1);
  assert.equal((await run(['status'], io)).value.pending, 0);
  assert.equal((await run(['list'], io)).value.snapshots[0].snapshotId, id);
  assert.equal((await run(['restore', id, '--to', join(home, 'restored')], io)).code, 0);
});

test('public repositories, foreign replies and failed credential access preserve the previous choice', async (t) => {
  const { fake, io, select, path } = await fixture(t);
  await run(['store', 'drive'], io);
  const before = await readFile(path);
  fake.state.repositories[0].isPrivate = false;
  assert.equal((await run(select, io)).value.code, 'not-private');
  fake.state.repositories[0].isPrivate = true;
  fake.state.transform = (data) => { data.data.repository.nameWithOwner = 'example-org/archive-b'; };
  assert.equal((await run(select, io)).value.code, 'scope');
  const failed = await run(select, { ...io, credentials: { withValues() { throw new Error('secret value'); } } });
  assert.equal(failed.value.code, 'credential-unavailable');
  assert.equal(JSON.stringify(failed).includes('secret value'), false);
  assert.deepEqual(await readFile(path), before);
  assert.ok(fake.state.calls.every(({ operationName }) => ['GitHubRepository', 'BackupGetRepository'].includes(operationName)));
});

test('strict selection arguments and missing setup stop before GitHub', async (t) => {
  const { home, fake, io, select } = await fixture(t);
  for (const args of [
    ['store', 'unknown'], ['store', 'github'], ['store', 'drive', '--credential', 'unexpected-input'],
    ['store', 'github', '--repository', 'a/../b', '--credential', 'name'],
    ['store', 'github', '--repository', 'a/..', '--credential', 'name'],
    [...select, '--repository', 'example-org/archive-b'], [...select, '--to', 'unexpected-input'],
    ['now', '--repository', 'example-org/archive-a'], ['store', '--overwrite'],
  ]) {
    const result = await run(args, io);
    assert.equal(result.code, 2, JSON.stringify(args));
    assert.equal(result.value.code, 'usage');
    assert.equal(JSON.stringify(result).includes('unexpected-input'), false);
  }
  assert.equal((await run(select, { ...io, home: join(home, 'absent') })).value.code, 'setup-required');
  assert.equal(fake.state.calls.length, 0);
  assert.deepEqual(await readdir(home), ['google']);
});

test('damaged or linked settings fail closed for commands and worker', async (t) => {
  const { home, io, path, drive } = await fixture(t);
  await run(['store', 'drive'], io);
  for (const data of ['{', '{"version":2,"store":"drive"}', '{"version":1,"store":"drive","extra":1}', 'x'.repeat(4097)]) {
    await writeFile(path, data);
    assert.equal((await run(['now'], io)).value.code, 'selection-damaged');
    assert.equal((await run(['store'], io)).value.code, 'selection-damaged');
  }
  const worker = startBackupWorker({ home, gwscliFor: () => { throw new Error('unexpected adapter'); } });
  await worker.runOnce();
  await worker.stop();
  await rm(path);
  const target = join(home, 'target');
  await writeFile(target, '{"version":1,"store":"drive"}');
  await link(target, path);
  assert.equal((await run(['store'], io)).value.code, 'selection-damaged');
  assert.equal((await run(['store', 'drive'], io)).value.code, 'selection-damaged');
  await rm(path);
  if (process.platform !== 'win32') {
    await symlink(target, path);
    assert.equal((await run(['store'], io)).value.code, 'selection-damaged');
  }
  assert.equal(drive.calls.length, 0);
});

test('selection reuses the real named credential store without creating remote Google state', async (t) => {
  const { home, io, select, fake } = await fixture(t);
  const google = fakeCredentialsGoogle();
  const credentials = createCredentialStore({ ...google, keyPath: join(home, 'credentials.key') });
  const real = { ...io, credentials: undefined, gwscli: google.gwscli };
  assert.equal((await run(select, real)).value.code, 'setup-required');
  assert.equal(google.state.calls.length, 0);
  await credentials.add('archive-token', 'fixture-token-broad');
  google.state.calls.length = 0;
  assert.equal((await run(select, real)).code, 0);
  assert.ok(google.state.calls.every(({ command }) => !['create_file', 'update_values'].includes(command)));
  google.state.sheets = [];
  google.state.calls.length = 0;
  const before = fake.state.calls.length;
  assert.equal((await run(select, real)).value.code, 'credential-unavailable');
  assert.equal(fake.state.calls.length, before);
  assert.ok(google.state.calls.every(({ command }) => !['create_file', 'update_values'].includes(command)));
});

test('branchless worker migration cannot overwrite a later explicit Drive selection', async (t) => {
  const { home, fake, drive, io, select, path } = await fixture(t);
  const saved = (await run(select, io)).value;
  delete saved.branch;
  await writeFile(path, JSON.stringify(saved));
  let started, release;
  const entering = new Promise(resolve => { started = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const worker = startBackupWorker({ home, credentials: fake.credentials, intervalMs: 3_600_000,
    fetch: async (url, init) => { started(); await blocked; return fake.fetch(url, init); },
    gwscliFor: () => drive.gwscli });
  t.after(() => { release(); return worker.stop(); });
  const migrating = worker.runOnce();
  await entering;
  assert.equal((await run(['store', 'drive'], io)).code, 0);
  release(); await migrating; await worker.stop();
  assert.deepEqual(await readBackupSelection(home), { version: 1, store: 'drive' });
  const source = join(home, 'finished.txt'); await writeFile(source, 'Finished work.');
  const archived = (await run(['archive', source], io)).value.archives[0];
  assert.equal(archived.uploaded, true);
  assert.equal(drive.uploads, 1);
  assert.equal(fake.state.repositories[0].files.size, 0);
});

test('concurrent conditional selection writes have exactly one winner', async (t) => {
  const { home, io, select, path } = await fixture(t);
  const saved = (await run(select, io)).value;
  delete saved.branch;
  await writeFile(path, JSON.stringify(saved));
  const updates = ['one', 'two', 'three'].map(branch => ({ ...saved, branch }));
  const results = await Promise.all(updates.map(value => writeBackupSelection(home, value, saved)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.deepEqual(await readBackupSelection(home), updates[results.indexOf(true)]);
  await assert.rejects(stat(`${path}.lock`), { code: 'ENOENT' });
});
