import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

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

test('Windows namespace aliases use native realpath and keep prefix writes allowed and home writes denied', () => {
  // Exercise the real guard with Windows path rules on every host. The fake
  // filesystem models realpath preserving the namespace of an existing parent.
  for (const prefix of [String.raw`D:\fixture\prefix`, String.raw`\\server\share\fixture\prefix`]) {
    const home = win32.join(win32.dirname(prefix), 'home');
    const sibling = prefix + '-sibling';
    const namespace = value => win32.toNamespacedPath(value).toLowerCase();
    const existing = new Set([prefix, home, sibling].map(namespace));
    const writes = [], violations = [], resolutions = [];
    function nativeRealpath(value) {
      resolutions.push(value);
      if (namespace(value) === namespace(win32.join(prefix, 'escape'))) return win32.toNamespacedPath(home);
      if (existing.has(namespace(value))) return value;
      throw Object.assign(new Error('missing fixture path'), { code: 'ENOENT' });
    }
    const fs = {
      promises: {},
      openSync: () => 1,
      appendFileSync: (_fd, message) => violations.push(message),
      writeFileSync: value => writes.push(value),
      realpathSync(value) {
        // Node 20's JS realpath can lstat a namespaced drive as "C:" and fail.
        if (value.startsWith('\\\\?\\')) throw Object.assign(new Error('lstat drive fixture'), { code: 'EISDIR' });
        return nativeRealpath(value);
      },
    };
    fs.realpathSync.native = nativeRealpath;
    runInNewContext(readFileSync(guard, 'utf8'), {
      require: name => ({ 'node:fs': fs, 'node:path': win32,
        'node:module': { syncBuiltinESMExports() {} }, 'node:url': { fileURLToPath } })[name],
      process: { platform: 'win32', env: { BELLOX_WRITE_ROOTS: JSON.stringify([prefix]), BELLOX_WRITE_LOG: 'fixture.log' } },
      URL, Buffer,
    });
    const target = win32.join(prefix, 'node_modules', 'bellox', 'node_modules', 'socket.io', 'new.js');
    fs.writeFileSync(win32.toNamespacedPath(target), 'ok');
    fs.writeFileSync(target.toUpperCase(), 'ok');
    assert.equal(writes.length, 2);
    const deepTail = Array.from({ length: 8 }, (_, index) => `nested-${index}-${'x'.repeat(32)}`);
    const deepTarget = win32.join(prefix, ...deepTail, 'resources', 'new.js');
    assert.ok(deepTarget.length > 260);
    resolutions.length = 0;
    fs.writeFileSync(deepTarget, 'ok');
    const plainResolutions = [...resolutions];
    resolutions.length = 0;
    fs.writeFileSync(win32.toNamespacedPath(deepTarget), 'ok');
    assert.deepEqual(resolutions, plainResolutions, 'plain and already-namespaced paths must resolve identically');
    for (const deepDenied of [win32.join(home, ...deepTail, 'new.js'), win32.join(prefix, 'escape', ...deepTail, 'new.js')]) {
      assert.ok(deepDenied.length > 260);
      assert.throws(() => fs.writeFileSync(win32.toNamespacedPath(deepDenied), 'bad'), { code: 'BELLOX_WRITE_OUTSIDE_HOME' });
    }
    for (const target of [win32.join(home, '.bellox', 'new'), win32.join(sibling, 'new'), win32.join(prefix, 'escape', 'new')]) {
      assert.throws(() => fs.writeFileSync(win32.toNamespacedPath(target), 'bad'), { code: 'BELLOX_WRITE_OUTSIDE_HOME' });
    }
    assert.equal(writes.length, 4, 'denied paths must never reach the filesystem');
    assert.equal(violations.length, 5);
  }
});

test('Windows deleted-object resolutions use an allowed lexical path without admitting outside writes', () => {
  const prefix = String.raw`D:\fixture\prefix`;
  const home = String.raw`D:\fixture\home`;
  const deleted = String.raw`\\?\D:\$Extend\$Deleted\000100000002e1c839ec8879`;
  const namespace = value => win32.toNamespacedPath(value).toLowerCase();
  const inside = win32.join(prefix, 'node_modules', '@types', 'lodash');
  const missing = win32.join(inside, 'new');
  const redirected = new Map([
    [inside, deleted],
    [win32.join(home, 'deleted'), deleted],
    [prefix + '-sibling', deleted],
    [win32.join(prefix, 'other-volume'), String.raw`C:\$Extend\$Deleted\object`],
    [win32.join(prefix, 'lookalike'), String.raw`D:\$Extend\$Deleted-other\object`],
    [win32.join(prefix, 'nested'), String.raw`D:\outside\$Extend\$Deleted\object`],
    [win32.join(prefix, 'escape'), home],
    [win32.join(prefix, 'escape', 'deleted'), deleted],
    [win32.join(prefix, 'deleted-link'), deleted],
  ].map(([from, to]) => [namespace(from), to]));
  const writes = [], violations = [];
  const absent = () => { throw Object.assign(new Error('missing fixture path'), { code: 'ENOENT' }); };
  const fs = {
    promises: {},
    openSync: () => 1,
    appendFileSync: (_fd, message) => violations.push(message),
    writeFileSync: value => writes.push(value),
    lstatSync(value) {
      if (namespace(value) === namespace(missing)) return absent();
      return { isSymbolicLink: () => namespace(value) === namespace(win32.join(prefix, 'deleted-link')) };
    },
    realpathSync: Object.assign(() => { throw new Error('Windows must use native realpath'); }, {
      native(value) {
        if (namespace(value) === namespace(missing)) return absent();
        return redirected.get(namespace(value)) ?? value;
      },
    }),
  };
  runInNewContext(readFileSync(guard, 'utf8'), {
    require: name => ({ 'node:fs': fs, 'node:path': win32,
      'node:module': { syncBuiltinESMExports() {} }, 'node:url': { fileURLToPath } })[name],
    process: { platform: 'win32', env: { BELLOX_WRITE_ROOTS: JSON.stringify([prefix]), BELLOX_WRITE_LOG: 'fixture.log' } },
    URL, Buffer,
  });
  for (const target of [inside, win32.toNamespacedPath(inside), missing]) fs.writeFileSync(target, 'ok');
  assert.equal(writes.length, 3, 'deleted in-prefix paths and missing descendants remain allowed');
  const denied = [win32.join(home, 'deleted'), prefix + '-sibling', deleted,
    ...['other-volume', 'lookalike', 'nested', 'escape', 'deleted-link'].map(name => win32.join(prefix, name)),
    win32.join(prefix, 'escape', 'deleted')];
  for (const target of denied) {
    assert.throws(() => fs.writeFileSync(win32.toNamespacedPath(target), 'bad'), { code: 'BELLOX_WRITE_OUTSIDE_HOME' }, target);
  }
  assert.equal(writes.length, 3, 'denied paths never reach the filesystem');
  assert.equal(violations.length, denied.length);
});

test('native Windows namespaced global install paths permit writes and cleanup but reject home and junction escapes', {
  skip: process.platform !== 'win32',
}, t => {
  const { allowed, outside, log, run } = fixture(t);
  symlinkSync(outside, join(allowed, 'escape'), 'junction');
  const result = run(`
    import assert from 'node:assert/strict';
    import { join, toNamespacedPath } from 'node:path';
    const target = toNamespacedPath(join(allowed, 'node_modules', 'bellox', 'node_modules', 'socket.io'));
    fs.mkdirSync(target, { recursive: true });
    await fs.promises.writeFile(join(target, 'new.js'), 'ok');
    fs.rmSync(target, { recursive: true });
    assert.equal(fs.existsSync(target), false);
    const deepTail = Array.from({ length: 8 }, (_, index) => 'nested-' + index + '-' + 'x'.repeat(32));
    const deepTarget = join(allowed, ...deepTail, 'resources');
    const deepHome = join(outside, 'home', ...deepTail, 'new');
    assert.ok(deepTarget.length > 260);
    assert.ok(deepHome.length > 260);
    const namespacedTarget = toNamespacedPath(deepTarget);
    fs.mkdirSync(namespacedTarget, { recursive: true });
    await fs.promises.writeFile(join(namespacedTarget, 'new.js'), 'ok');
    assert.equal(fs.readFileSync(join(namespacedTarget, 'new.js'), 'utf8'), 'ok');
    fs.rmSync(namespacedTarget, { recursive: true });
    assert.equal(fs.existsSync(namespacedTarget), false);
    assert.throws(() => fs.mkdirSync(toNamespacedPath(deepHome), { recursive: true }), { code: 'BELLOX_WRITE_OUTSIDE_HOME' });
    assert.equal(fs.existsSync(toNamespacedPath(deepHome)), false);
    assert.throws(() => fs.mkdirSync(toNamespacedPath(join(allowed, 'escape', ...deepTail, 'new')), { recursive: true }), { code: 'BELLOX_WRITE_OUTSIDE_HOME' });
    for (const target of [join(outside, '.bellox', 'new'), allowed + '-sibling', join(allowed, 'escape', 'new')]) {
      assert.throws(() => fs.mkdirSync(toNamespacedPath(target), { recursive: true }), { code: 'BELLOX_WRITE_OUTSIDE_HOME' });
    }
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(outside, '.bellox')), false);
  assert.equal(existsSync(join(outside, 'new')), false);
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 5);
});
