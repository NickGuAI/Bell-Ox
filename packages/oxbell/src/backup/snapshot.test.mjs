import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { gzipSync, gunzipSync } from 'node:zlib';
import { BACKUP_RECORD_PATHS, isBackupPath, packSnapshot, SNAPSHOT_LIMIT_BYTES, verifySnapshot } from '../../dist/backup/snapshot.js';

const layers = ['0-observations.jsonl', '1-working-memory.md', '2-long-term-memory.md'];
const role = (id) => [`commanders/${id}/COMMANDER.md`, ...layers.map((name) => `commanders/${id}/agentcontext/memory/${name}`)];
const metadata = { now: new Date('2026-01-01T00:00:00.000Z'), machine: 'example-machine' };
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'oxbell-snapshot-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const contents = new Map([...role('oldblue'), ...role('project-test'), ...BACKUP_RECORD_PATHS]
    .map((path, index) => [path, Buffer.from(`${index}: local state — retained\r\n`)]));
  for (const [path, bytes] of contents) await put(home, path, bytes);
  return { home, contents };
}
async function put(home, path, content) {
  await mkdir(dirname(join(home, path)), { recursive: true });
  await writeFile(join(home, path), content);
}
async function changed(archive, edit) {
  const value = JSON.parse(gunzipSync(archive));
  edit(value);
  return verifySnapshot(gzipSync(JSON.stringify(value)));
}

test('packs both roles and records byte-for-byte, with time, machine, sizes and hashes', async (t) => {
  const { home, contents } = await fixture(t);
  const { archive, manifest } = await packSnapshot(home, metadata);
  const verified = await verifySnapshot(archive);
  assert.deepEqual(verified.manifest, manifest);
  assert.equal(manifest.createdAt, metadata.now.toISOString());
  assert.equal(manifest.machine, metadata.machine);
  assert.equal(manifest.files.length, contents.size);
  for (const { path, data } of verified.files) {
    assert.deepEqual(data, contents.get(path));
    assert.deepEqual(await readFile(join(home, path)), data, 'packing leaves local state untouched');
    assert.deepEqual(manifest.files.find((entry) => entry.path === path), {
      path, size: data.length, sha256: createHash('sha256').update(data).digest('hex'),
    });
  }
});

test('allowlist excludes credential stores, keys, caches, logs, source artifacts and unknown memory', async (t) => {
  const { home, contents } = await fixture(t);
  const excluded = ['credentials.key', 'credentials/token.json', 'credential-pools/provider.json', 'keys/private.pem', '.env',
    'settings.json', 'logs/run.log', 'cache/data', 'backups/pending.gz', 'sessions/session.json',
    'google/tokens.json', 'artifacts/source.html', 'commanders/oldblue/agentcontext/memory/extra.md',
    'commanders/oldblue/agentcontext/memory/.env', 'commanders/oldblue/credentials/key'];
  for (const path of excluded) await put(home, path, 'SENSITIVE-EXCLUDED-CONTENT');
  const { archive } = await packSnapshot(home, metadata);
  assert.equal(gunzipSync(archive).includes(Buffer.from('SENSITIVE-EXCLUDED-CONTENT')), false);
  assert.equal(gunzipSync(archive).includes(Buffer.from('SENSITIVE-EXCLUDED-CONTENT').toString('base64')), false);
  assert.deepEqual((await verifySnapshot(archive)).files.map((file) => file.path), [...contents.keys()].sort());
  for (const path of excluded) assert.equal(isBackupPath(path), false);
});

test('the home credentials.key is never packed, read as text or changed', async (t) => {
  const { home } = await fixture(t);
  const key = Buffer.alloc(32, 0xab); // Synthetic binary key, invalid as snapshot text.
  await writeFile(join(home, 'credentials.key'), key);
  const { archive } = await packSnapshot(home, metadata);
  const verified = await verifySnapshot(archive);
  assert.equal(verified.files.some((file) => file.path === 'credentials.key'), false);
  assert.equal(gunzipSync(archive).includes(key.toString('base64')), false);
  assert.deepEqual(await readFile(join(home, 'credentials.key')), key);
});

test('detectable secrets in allowed files refuse the whole snapshot without printing or changing them', async (t) => {
  const { home } = await fixture(t);
  const path = role('oldblue')[1];
  const secrets = ['ghp_' + 'A'.repeat(36), 'password: example-value',
    ['-----BEGIN', 'PRIVATE KEY-----'].join(' '), 'ya29.' + 'A'.repeat(30)];
  for (const secret of secrets) {
    await put(home, path, secret);
    await assert.rejects(packSnapshot(home, metadata), (error) => {
      assert.match(error.message, /possible secret/);
      assert.equal(error.message.includes(secret), false);
      return true;
    });
    assert.equal(await readFile(join(home, path), 'utf8'), secret);
  }
});

test('corrupt, truncated, missing, duplicate and modified files are refused', async (t) => {
  const { home } = await fixture(t);
  const { archive } = await packSnapshot(home, metadata);
  await assert.rejects(verifySnapshot(archive.subarray(0, archive.length - 4)), /incomplete/);
  const corrupt = Buffer.from(archive); corrupt[20] ^= 255;
  await assert.rejects(verifySnapshot(corrupt));
  const mutations = [
    (value) => value.contents.pop(),
    (value) => value.manifest.files[0].size++,
    (value) => value.manifest.files[0].sha256 = '0'.repeat(64),
    (value) => value.contents[0] = Buffer.from('modified').toString('base64'),
    (value) => value.contents[0] += '\n',
    (value) => value.manifest.files[1] = value.manifest.files[0],
    (value) => { value.manifest.files.splice(1, 1); value.contents.splice(1, 1); },
    (value) => value.manifest.version = 2,
    (value) => value.manifest.createdAt = 'not-a-time',
    (value) => value.secret = 'extra metadata',
    (value) => value.manifest.secret = 'extra metadata',
    (value) => value.manifest.files[0].secret = 'extra metadata',
    (value) => {
      const index = value.manifest.files.findIndex((entry) => entry.path.includes('/oldblue/'));
      const entry = value.manifest.files[index];
      value.manifest.files.push({ ...entry, path: entry.path.replace('/oldblue/', '/OLDBLUE/') });
      value.contents.push(value.contents[index]);
    },
  ];
  for (const mutate of mutations) await assert.rejects(changed(archive, mutate));
});

test('secret-shaped role names and rehashed secret content are refused', async (t) => {
  const { home } = await fixture(t);
  const { archive } = await packSnapshot(home, metadata);
  const secret = 'ghp_' + 'A'.repeat(36);
  await assert.rejects(changed(archive, (value) => {
    const bytes = Buffer.from(secret);
    value.contents[0] = bytes.toString('base64');
    value.manifest.files[0].size = bytes.length;
    value.manifest.files[0].sha256 = createHash('sha256').update(bytes).digest('hex');
  }), /possible secret/);
  for (const path of role(secret)) await put(home, path, 'safe state');
  await assert.rejects(packSnapshot(home, metadata), /possible secret/);
});

test('unsafe and unknown restore paths cannot pass verification', async (t) => {
  const { home } = await fixture(t);
  const { archive } = await packSnapshot(home, metadata);
  for (const path of ['../escape', '/absolute', 'C:/escape', 'google\\drive-folder.json',
    'commanders/../COMMANDER.md', 'commanders/CON/COMMANDER.md', 'commanders/name./COMMANDER.md',
    'credentials/token.json', 'google/drive-folder.json:stream']) {
    assert.equal(isBackupPath(path), false);
    await assert.rejects(changed(archive, (value) => value.manifest.files[0].path = path));
  }
});

test('missing role layers, hard links and symbolic links fail closed', async (t) => {
  const { home } = await fixture(t);
  const path = join(home, role('oldblue')[1]);
  await rm(path);
  await assert.rejects(packSnapshot(home, metadata), /incomplete/);
  await link(join(home, role('oldblue')[2]), path);
  await assert.rejects(packSnapshot(home, metadata), /hard-linked/);
  await rm(path);
  try { await symlink(join(home, role('oldblue')[2]), path); }
  catch (error) { if (error.code === 'EPERM') { t.diagnostic('File symlink privilege unavailable; directory links tested separately.'); return; } throw error; }
  await assert.rejects(packSnapshot(home, metadata), /linked/);
});

test('linked parent folders are refused on every platform', async (t) => {
  const { home } = await fixture(t);
  await rm(join(home, 'google'), { recursive: true });
  await symlink(join(home, 'artifacts'), join(home, 'google'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(packSnapshot(home, metadata), /linked/);
});

test('oversized expansion and oversized files are refused before extraction or reading', async (t) => {
  const { home } = await fixture(t);
  await writeFile(join(home, role('oldblue')[1]), Buffer.alloc(SNAPSHOT_LIMIT_BYTES + 1));
  await assert.rejects(packSnapshot(home, metadata), /size limit/);
  await assert.rejects(verifySnapshot(gzipSync(Buffer.alloc(96 * 1024 * 1024 + 1))), /incomplete/);
});
