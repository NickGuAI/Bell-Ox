import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { extract, list } from 'tar';
import { prepareArchives } from '../../dist/backup/archive.js';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'oxbell-archive-input-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('captures only named files and folders, including binary bytes and empty directories, without source writes', async (t) => {
  const root = await fixture(t), file = join(root, 'result.bin'), folder = join(root, 'finished');
  const binary = Buffer.from([0, 255, 128, 1, 13, 10]);
  await writeFile(file, binary);
  await mkdir(join(folder, 'empty'), { recursive: true });
  await writeFile(join(folder, 'report.txt'), 'Finished report.\n');
  await writeFile(join(root, 'not-selected.txt'), 'Unrelated work.\n');
  const before = await stat(file);
  const prepared = await prepareArchives([file, folder], 'project-a');
  assert.deepEqual(prepared.map(({ name, kind, project }) => ({ name, kind, project })), [
    { name: 'result.bin', kind: 'file', project: 'project-a' },
    { name: 'finished', kind: 'directory', project: 'project-a' },
  ]);
  assert.deepEqual(prepared[0].bytes, binary);
  assert.equal(prepared[0].mimeType, 'application/octet-stream');
  assert.equal(prepared[1].mimeType, 'application/gzip');
  for (const archive of prepared) {
    assert.match(archive.digest, /^[a-f0-9]{64}$/);
    assert.ok(archive.title.includes(archive.name));
    assert.ok(archive.title.includes(archive.digest));
  }
  const names = [];
  const listing = list({ onReadEntry: (entry) => names.push(entry.path.replace(/^\.\//, '')) });
  const listed = new Promise((resolve, reject) => { listing.on('end', resolve); listing.on('error', reject); });
  listing.end(prepared[1].bytes);
  await listed;
  assert.deepEqual(names, ['finished/', 'finished/empty/', 'finished/report.txt']);

  const output = join(root, 'extracted');
  await mkdir(output);
  const extraction = extract({ cwd: output });
  const extracted = new Promise((resolve, reject) => { extraction.on('close', resolve); extraction.on('error', reject); });
  extraction.end(prepared[1].bytes);
  await extracted;
  assert.equal(await readFile(join(output, 'finished', 'report.txt'), 'utf8'), 'Finished report.\n');
  assert.deepEqual(await readdir(join(output, 'finished', 'empty')), []);
  assert.deepEqual(await readFile(file), binary);
  const after = await stat(file);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(after.ctimeMs, before.ctimeMs);
  assert.equal(await readFile(join(root, 'not-selected.txt'), 'utf8'), 'Unrelated work.\n');
});

test('folder bytes and titles are deterministic across source metadata changes and preserve at-sign names', async (t) => {
  const root = await fixture(t), folder = join(root, '@finished'), file = join(folder, 'report.txt');
  await mkdir(folder);
  await writeFile(file, 'Same finished work.');
  const [first] = await prepareArchives([folder]);
  await utimes(file, new Date(0), new Date(0));
  await chmod(file, 0o600);
  await utimes(folder, new Date(0), new Date(0));
  const [second] = await prepareArchives([folder]);
  assert.deepEqual(second, first);
  await writeFile(file, 'Updated finished work.');
  const [updated] = await prepareArchives([folder]);
  assert.notEqual(updated.digest, first.digest);
  assert.notEqual(updated.title, first.title);
});

test('missing named paths and invalid projects refuse the whole preparation', async (t) => {
  const root = await fixture(t), file = join(root, 'result.txt');
  await writeFile(file, 'Finished.');
  await assert.rejects(prepareArchives([file, join(root, 'missing')]), { code: 'path-not-found' });
  for (const project of ['', '../project', 'project/a', 'two projects', '-project', 'a'.repeat(129)]) {
    await assert.rejects(prepareArchives([file], project), { code: 'usage' });
  }
  await assert.rejects(prepareArchives([]), { code: 'usage' });
  assert.deepEqual(await readdir(root), ['result.txt']);
});

test('refuses named and nested links and special files without following or changing them', async (t) => {
  const root = await fixture(t), target = join(root, 'outside.txt'), folder = join(root, 'finished');
  await writeFile(target, 'Do not follow this link.');
  await mkdir(folder);
  await symlink(target, join(root, 'linked.txt'));
  await assert.rejects(prepareArchives([join(root, 'linked.txt')]), { code: 'unsafe-path' });
  await symlink(target, join(folder, 'linked.txt'));
  await assert.rejects(prepareArchives([folder]), { code: 'unsafe-path' });
  await link(target, join(root, 'hardlinked.txt'));
  await assert.rejects(prepareArchives([join(root, 'hardlinked.txt')]), { code: 'unsafe-path' });
  const pipe = join(root, 'pipe');
  execFileSync('mkfifo', [pipe]);
  await assert.rejects(prepareArchives([pipe]), { code: 'unsafe-path' });
  assert.equal(await readFile(target, 'utf8'), 'Do not follow this link.');
});

test('bounds total file bytes across paths and directory depth before making archives', async (t) => {
  const root = await fixture(t), oversized = join(root, 'oversized.bin');
  await writeFile(oversized, '');
  await truncate(oversized, 64 * 1024 * 1024 + 1);
  await assert.rejects(prepareArchives([oversized]), { code: 'archive-limit' });
  const parts = [join(root, 'part-a.bin'), join(root, 'part-b.bin')];
  for (const part of parts) { await writeFile(part, ''); await truncate(part, 33 * 1024 * 1024); }
  await assert.rejects(prepareArchives(parts), { code: 'archive-limit' });
  let deepest = join(root, 'deep');
  for (let index = 0; index < 66; index++) deepest = join(deepest, 'd');
  await mkdir(deepest, { recursive: true });
  await assert.rejects(prepareArchives([join(root, 'deep')]), { code: 'archive-limit' });
});
