import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const guard = fileURLToPath(new URL('clean-install-guard.cjs', import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bellox-write-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const allowed = join(root, 'allowed');
  const outside = join(root, 'outside');
  const log = join(root, 'guard.log');
  mkdirSync(allowed);
  mkdirSync(outside);
  writeFileSync(join(outside, 'existing'), 'original');
  const run = source => spawnSync(process.execPath, ['--require', guard, '--input-type=module', '-e', [
    "import fs from 'node:fs';",
    "import { writeFileSync } from 'node:fs';",
    "import { promisify } from 'node:util';",
    "import { pathToFileURL } from 'node:url';",
    `const allowed = ${JSON.stringify(allowed)}, outside = ${JSON.stringify(outside)};`,
    source,
  ].join('\n')], {
    env: { ...process.env, BELLOX_WRITE_ROOTS: JSON.stringify([allowed]), BELLOX_WRITE_LOG: log },
    encoding: 'utf8',
  });
  return { root, allowed, outside, log, run };
}

test('write guard permits own-home writes and outside reads through Node APIs', t => {
  const { allowed, log, run } = fixture(t);
  const result = run(`
    writeFileSync(allowed + '/sync', 'ok');
    await fs.promises.writeFile(pathToFileURL(allowed + '/promise'), 'ok');
    await promisify(fs.writeFile)(Buffer.from(allowed + '/callback'), 'ok');
    const fd = fs.openSync(outside + '/existing', 'r');
    fs.closeSync(fd);
    const handle = await fs.promises.open(outside + '/existing', fs.constants.O_RDONLY);
    await handle.close();
    fs.copyFileSync(outside + '/existing', allowed + '/copy');
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(allowed, 'copy'), 'utf8'), 'original');
  assert.equal(readFileSync(log, 'utf8'), '');
});

test('write guard rejects mutations through sync, callback, promises, ESM and writable open', t => {
  const { outside, log, run } = fixture(t);
  for (const source of [
    "writeFileSync(outside + '/new', 'bad')",
    "fs.writeFile(outside + '/new', 'bad', () => {})",
    "await fs.promises.writeFile(pathToFileURL(outside + '/new'), 'bad')",
    "await promisify(fs.writeFile)(Buffer.from(outside + '/new'), 'bad')",
    "fs.openSync(outside + '/existing', 'r+')",
    "await fs.promises.open(outside + '/existing', fs.constants.O_RDWR)",
    "fs.createWriteStream(outside + '/new')",
    "fs.createReadStream(outside + '/existing', { flags: 'w' })",
    "fs.mkdirSync(outside + '/new')",
    "fs.rmSync(outside + '/existing')",
    "fs.renameSync(outside + '/existing', allowed + '/renamed')",
    "fs.copyFileSync(outside + '/existing', outside + '/new')",
  ]) {
    const result = run(source);
    assert.notEqual(result.status, 0, source);
    assert.match(result.stderr, /Filesystem write outside allowed roots/, source);
  }
  assert.equal(readFileSync(join(outside, 'existing'), 'utf8'), 'original');
  assert.ok(!existsSync(join(outside, 'new')));
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 12);
});

test('write guard rejects a symlink escape and permits an aliased allowed root', t => {
  const { root, allowed, outside, log, run } = fixture(t);
  const alias = join(root, 'alias');
  symlinkSync(outside, join(allowed, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  symlinkSync(allowed, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const escaped = run("await fs.promises.writeFile(allowed + '/escape/new', 'bad')");
  assert.notEqual(escaped.status, 0);
  assert.match(escaped.stderr, /Filesystem write outside allowed roots/);
  assert.ok(!existsSync(join(outside, 'new')));
  const permitted = run(`writeFileSync(${JSON.stringify(join(alias, 'new'))}, 'ok')`);
  assert.equal(permitted.status, 0, permitted.stderr);
  assert.equal(readFileSync(join(allowed, 'new'), 'utf8'), 'ok');
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 1);
});
