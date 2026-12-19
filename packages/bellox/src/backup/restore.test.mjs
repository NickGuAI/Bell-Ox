import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createBackupQueue } from '../../dist/backup/queue.js';
import { restoreSnapshot } from '../../dist/backup/restore.js';
import { fakeDrive } from './testing/fake-drive.mjs';

async function put(root, path, bytes) {
  await fs.mkdir(dirname(join(root, path)), { recursive: true });
  await fs.writeFile(join(root, path), bytes);
}
async function fixture(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'bellox-restore-test-'));
  const home = join(root, 'source'), destination = join(root, 'restored');
  const drive = fakeDrive(), managed = drive.add('BellOx', 'root');
  const expected = new Map([
    ['artifacts/artifacts.json', Buffer.from('{"version":1,"artifacts":[]}\n')],
    ['google/drive-folder.json', Buffer.from(JSON.stringify({ account: drive.gwscli.account, id: managed.id, name: 'BellOx' }))],
  ]);
  for (const role of ['oldblue', 'project-test']) {
    expected.set(`commanders/${role}/COMMANDER.md`, Buffer.from(`# ${role}\n`));
    for (const file of ['0-observations.jsonl', '1-working-memory.md', '2-long-term-memory.md']) {
      expected.set(`commanders/${role}/agentcontext/memory/${file}`, Buffer.from(`Memory ${role}: ${file} — retained\r\n`));
    }
  }
  for (const [path, bytes] of expected) await put(home, path, bytes);
  await put(home, 'credentials.key', Buffer.alloc(32, 0xa5));
  const queue = createBackupQueue({ home, gwscli: drive.gwscli });
  t.after(async () => { await queue.stop(); await fs.rm(root, { recursive: true, force: true }); });
  const id = await queue.enqueue();
  await queue.runOnce();
  const { lastSuccess: receipt } = await queue.status();
  assert.ok(receipt, 'fixture upload succeeded');
  await queue.stop();
  drive.calls.length = 0;
  const options = { home, destination, gwscli: drive.gwscli };
  return { root, home, destination, drive, managed, expected, id, receipt, options };
}
async function assertFiles(destination, expected) {
  for (const [path, bytes] of expected) assert.deepEqual(await fs.readFile(join(destination, path)), bytes, path);
}
async function aliasedFixture(t) {
  const value = await fixture(t);
  const root = join(value.root, 'actual-parent'), alias = join(value.root, 'parent-alias');
  await fs.mkdir(root);
  await fs.symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const destination = join(alias, 'restored');
  // Match the path handed to fs.link after restore resolves the destination parent.
  const canonicalDestination = join(await fs.realpath(root), 'restored');
  assert.notEqual(resolve(destination), canonicalDestination, 'the test must exercise a parent path alias');
  return { ...value, root, destination, canonicalDestination, options: { ...value.options, destination } };
}
const hasMutation = (calls) => calls.some((call) => ['create_file', 'copy_file', 'trash_file'].includes(call.tool));

test('backup, wipe and restore preserves both role memories and records byte for byte', async (t) => {
  const { home, destination, drive, expected, id, options } = await fixture(t);
  await fs.rm(home, { recursive: true });
  const result = await restoreSnapshot(id, options);
  assert.equal(result.snapshotId, id);
  assert.equal(result.files, expected.size);
  assert.equal(result.destination, await fs.realpath(destination));
  await assertFiles(destination, expected);
  await assert.rejects(fs.lstat(join(destination, 'credentials.key')), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(home), { code: 'ENOENT' });
  assert.equal(hasMutation(drive.calls), false, 'restore only reads Drive');
});

test('an existing empty folder is accepted; nonempty state needs explicit overwrite', async (t) => {
  const { destination, expected, id, options } = await fixture(t);
  await fs.mkdir(destination);
  await restoreSnapshot(id, options);
  await fs.writeFile(join(destination, 'artifacts', 'artifacts.json'), 'existing local state');
  await assert.rejects(restoreSnapshot(id, options));
  assert.equal(await fs.readFile(join(destination, 'artifacts', 'artifacts.json'), 'utf8'), 'existing local state');
  const key = Buffer.alloc(32, 0xb6);
  await put(destination, 'credentials.key', key);
  await put(destination, 'notes.txt', 'keep this');
  await restoreSnapshot(id, { ...options, overwrite: true });
  await assertFiles(destination, expected);
  assert.deepEqual(await fs.readFile(join(destination, 'credentials.key')), key);
  assert.equal(await fs.readFile(join(destination, 'notes.txt'), 'utf8'), 'keep this');
});

test('every corrupted, partial or mismatched snapshot is refused before changing the destination', async (t) => {
  const { root, destination, drive, id, receipt, options } = await fixture(t);
  const original = drive.bytes.get(receipt.fileId);
  const mutations = [
    (value) => value.contents.pop(),
    (value) => value.manifest.files[0].sha256 = '0'.repeat(64),
    (value) => value.manifest.files.at(-1).sha256 = '0'.repeat(64),
    (value) => value.manifest.files[0].size++,
    (value) => value.manifest.files[0].path = '../escape.md',
    (value) => value.manifest.files[0].path = 'credentials.key',
    (value) => value.manifest.id = '00000000-0000-0000-0000-000000000000',
  ];
  const archives = [original.subarray(0, original.length - 4), Buffer.from('partial download')];
  for (const mutate of mutations) {
    const value = JSON.parse(gunzipSync(original)); mutate(value);
    archives.push(gzipSync(JSON.stringify(value)));
  }
  await put(destination, 'marker', 'unchanged');
  const before = (await fs.readdir(root)).sort();
  for (const archive of archives) {
    drive.bytes.set(receipt.fileId, archive);
    await assert.rejects(restoreSnapshot(id, { ...options, overwrite: true }));
    assert.deepEqual(await fs.readdir(destination), ['marker']);
    assert.equal(await fs.readFile(join(destination, 'marker'), 'utf8'), 'unchanged');
    assert.deepEqual((await fs.readdir(root)).sort(), before, 'no abandoned staging directory');
  }
});

test('saved managed-folder ID still works after its folder is renamed or moved', async (t) => {
  const { managed, drive, expected, destination, id, options } = await fixture(t);
  managed.title = 'Renamed'; managed.parentId = 'different-parent';
  await restoreSnapshot(id, options);
  await assertFiles(destination, expected);
  assert.ok(drive.calls.some((call) => call.tool === 'get_file_metadata' && call.flags.fileId === managed.id));
  assert.equal(drive.calls.some((call) => call.tool === 'search_files' && call.flags.query.includes("parentId = 'root'")), false);
  assert.equal(hasMutation(drive.calls), false);
});

for (const duplicate of ['backups', 'snapshot']) {
  test(`duplicate ${duplicate} matches refuse restore`, async (t) => {
    const { destination, drive, managed, id, receipt, options } = await fixture(t);
    if (duplicate === 'backups') drive.add('backups', managed.id);
    else drive.add(`bellox-${id}.json.gz`, receipt.folderId, 'application/gzip');
    await assert.rejects(restoreSnapshot(id, options));
    await assert.rejects(fs.lstat(destination), { code: 'ENOENT' });
    assert.equal(hasMutation(drive.calls), false);
  });
}

test('no account, invalid name and unavailable Drive leave local state alone', async (t) => {
  const { destination, drive, id, options } = await fixture(t);
  await assert.rejects(restoreSnapshot('../escape', options));
  await assert.rejects(restoreSnapshot(id, { ...options, gwscli: { ...drive.gwscli, account: undefined } }));
  assert.equal(drive.calls.length, 0);
  const call = drive.gwscli.call;
  drive.gwscli.call = async (service, tool, flags) => tool === 'download_file_content'
    ? { ok: false, error: { kind: 'no-access', message: 'Not accessible.', hint: 'Check access.' } }
    : call(service, tool, flags);
  await assert.rejects(restoreSnapshot(id, options));
  await assert.rejects(fs.lstat(destination), { code: 'ENOENT' });
  assert.equal(hasMutation(drive.calls), false);
});

test('missing managed folder on a new machine is refused without creating folders', async (t) => {
  const { root, destination, id, options } = await fixture(t);
  const drive = fakeDrive(), absentHome = join(root, 'new-home');
  await assert.rejects(restoreSnapshot(id, { ...options, home: absentHome, gwscli: drive.gwscli }));
  await assert.rejects(fs.lstat(absentHome), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(destination), { code: 'ENOENT' });
  assert.equal(hasMutation(drive.calls), false);
});

test('linked destination directories and included files are refused, even with overwrite', async (t) => {
  const { root, destination, id, options } = await fixture(t);
  const outside = join(root, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(join(outside, 'marker'), 'unchanged');
  await fs.symlink(outside, destination, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(restoreSnapshot(id, { ...options, overwrite: true }));
  await fs.unlink(destination);
  await fs.mkdir(destination);
  await fs.symlink(outside, join(destination, 'artifacts'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(restoreSnapshot(id, { ...options, overwrite: true }));
  assert.deepEqual(await fs.readdir(outside), ['marker']);
  await fs.unlink(join(destination, 'artifacts'));
  await fs.mkdir(join(destination, 'artifacts'));
  await fs.link(join(outside, 'marker'), join(destination, 'artifacts', 'artifacts.json'));
  await assert.rejects(restoreSnapshot(id, { ...options, overwrite: true }));
  assert.equal(await fs.readFile(join(outside, 'marker'), 'utf8'), 'unchanged');
});

test('all destination conflicts are checked before any snapshot file is installed', async (t) => {
  const { destination, id, options } = await fixture(t);
  await put(destination, 'artifacts/artifacts.json', 'keep prior record');
  await put(destination, 'google', 'a file, not a directory');
  await assert.rejects(restoreSnapshot(id, { ...options, overwrite: true }));
  assert.equal(await fs.readFile(join(destination, 'artifacts/artifacts.json'), 'utf8'), 'keep prior record');
  assert.equal(await fs.readFile(join(destination, 'google'), 'utf8'), 'a file, not a directory');
});

test('a publication failure rolls back installed files and preserves unrelated state', async (t) => {
  const { root, destination, canonicalDestination, expected, id, options } = await aliasedFixture(t);
  for (const path of expected.keys()) await put(destination, path, Buffer.from(`old ${path}`));
  await put(destination, 'notes.txt', 'keep');
  const before = (await fs.readdir(root)).sort();
  const originalLink = fs.link, failAt = join(canonicalDestination, 'google', 'drive-folder.json');
  let injected = false;
  const mock = t.mock.method(fs, 'link', async (source, target) => {
    if (!injected && resolve(target) === failAt) {
      injected = true;
      throw Object.assign(new Error('Simulated disk failure.'), { code: 'EIO' });
    }
    return originalLink(source, target);
  });
  syncBuiltinESMExports();
  try { await assert.rejects(restoreSnapshot(id, { ...options, overwrite: true })); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(injected, true);
  for (const path of expected.keys()) assert.equal(await fs.readFile(join(destination, path), 'utf8'), `old ${path}`);
  assert.equal(await fs.readFile(join(destination, 'notes.txt'), 'utf8'), 'keep');
  assert.deepEqual((await fs.readdir(root)).sort(), before, 'rollback scratch is cleaned');
});

test('a concurrent leaf is preserved and prior data stays in a private recovery folder', async (t) => {
  const { root, destination, canonicalDestination, expected, id, options } = await aliasedFixture(t);
  for (const path of expected.keys()) await put(destination, path, `old ${path}`);
  const originalLink = fs.link, conflict = join(canonicalDestination, 'google', 'drive-folder.json');
  let injected = false;
  const mock = t.mock.method(fs, 'link', async (source, target) => {
    if (!injected && resolve(target) === conflict) {
      injected = true;
      await fs.writeFile(target, 'concurrent data');
    }
    return originalLink(source, target);
  });
  syncBuiltinESMExports();
  try { await assert.rejects(restoreSnapshot(id, { ...options, overwrite: true }), { code: 'rollback-incomplete' }); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(injected, true);
  assert.equal(await fs.readFile(conflict, 'utf8'), 'concurrent data');
  const recovery = (await fs.readdir(root)).find((name) => name.startsWith('.bellox-restore-'));
  assert.ok(recovery);
  const recovered = await Promise.all((await fs.readdir(join(root, recovery))).map((name) => fs.readFile(join(root, recovery, name), 'utf8')));
  assert.ok(recovered.includes('old google/drive-folder.json'));
});

test('rollback never follows a parent directory replaced by a link', async (t) => {
  const { root, destination, canonicalDestination, expected, id, options } = await aliasedFixture(t);
  for (const path of expected.keys()) await put(destination, path, `old ${path}`);
  const outside = join(root, 'outside'), moved = join(root, 'moved-artifacts');
  await fs.mkdir(outside);
  const originalLink = fs.link, failAt = join(canonicalDestination, 'google', 'drive-folder.json');
  let injected = false;
  const mock = t.mock.method(fs, 'link', async (source, target) => {
    if (!injected && resolve(target) === failAt) {
      injected = true;
      await fs.rename(join(destination, 'artifacts'), moved);
      await fs.symlink(outside, join(destination, 'artifacts'), process.platform === 'win32' ? 'junction' : 'dir');
      throw Object.assign(new Error('Simulated concurrent change.'), { code: 'EIO' });
    }
    return originalLink(source, target);
  });
  syncBuiltinESMExports();
  let failure;
  try { await restoreSnapshot(id, { ...options, overwrite: true }); }
  catch (error) { failure = error; }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(injected, true);
  assert.deepEqual(await fs.readdir(outside), []);
  assert.equal(failure?.code, 'rollback-incomplete');
  assert.deepEqual(await fs.readFile(join(moved, 'artifacts.json')), expected.get('artifacts/artifacts.json'));
});

for (const code of ['ENOTSUP', 'EXDEV']) {
  for (const overwrite of [false, true]) {
    test(`unavailable hard links (${code}) leave ${overwrite ? 'existing' : 'missing'} state untouched`, async (t) => {
      const { root, destination, expected, id, options } = await fixture(t);
      if (overwrite) {
        for (const path of expected.keys()) await put(destination, path, `old ${path}`);
        await put(destination, 'notes.txt', 'keep');
      }
      const before = (await fs.readdir(root)).sort();
      let injected = false;
      const mock = t.mock.method(fs, 'link', async () => {
        injected = true;
        throw Object.assign(new Error('Simulated unavailable hard links.'), { code });
      });
      syncBuiltinESMExports();
      let failure;
      try { await restoreSnapshot(id, { ...options, overwrite }); }
      catch (error) { failure = error; }
      finally { mock.mock.restore(); syncBuiltinESMExports(); }
      assert.equal(injected, true);
      if (overwrite) {
        for (const path of expected.keys()) assert.equal(await fs.readFile(join(destination, path), 'utf8'), `old ${path}`);
        assert.equal(await fs.readFile(join(destination, 'notes.txt'), 'utf8'), 'keep');
      } else {
        await assert.rejects(fs.lstat(destination), { code: 'ENOENT' });
      }
      assert.deepEqual((await fs.readdir(root)).sort(), before, 'no abandoned staging directory');
      assert.equal(failure?.code, 'hard-link-unavailable');
    });
  }
}
