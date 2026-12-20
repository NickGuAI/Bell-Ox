import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const prepare = fileURLToPath(new URL('../packages/bellox/scripts/prepare-server.cjs', import.meta.url));

function fixture(t, prismaSource, { schema = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bellox-prepare-server-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, 'scripts', 'prepare-server.cjs');
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(prepare, script);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'bellox', version: '1.2.3' }));
  if (schema) {
    const schemaFile = join(root, 'vendor', 'server', 'prisma', 'schema.prisma');
    mkdirSync(dirname(schemaFile), { recursive: true });
    writeFileSync(schemaFile, '// fixture schema');
  }
  const prisma = join(root, 'node_modules', 'prisma', 'build', 'index.js');
  mkdirSync(dirname(prisma), { recursive: true });
  writeFileSync(prisma, `
    const fs = require('node:fs');
    const path = require('node:path');
    const attemptsFile = path.join(process.cwd(), 'attempts');
    const attempts = fs.existsSync(attemptsFile) ? Number(fs.readFileSync(attemptsFile, 'utf8')) + 1 : 1;
    fs.writeFileSync(attemptsFile, String(attempts));
    require('node:assert/strict').deepEqual(process.argv.slice(2), [
      'generate', '--schema=' + path.join(process.cwd(), 'vendor', 'server', 'prisma', 'schema.prisma'),
    ]);
    ${prismaSource}
  `);
  const home = join(root, 'home');
  mkdirSync(home);
  const run = ({ env = {}, ...options } = {}) => spawnSync(process.execPath, [script], {
    cwd: root,
    env: { ...process.env, HOME: home, USERPROFILE: home, BELLOX_HOME_DIR: join(home, '.bellox'), ...env },
    encoding: 'utf8',
    timeout: 20_000,
    ...options,
  });
  return { root, home, run };
}

test('server preparation skips a checkout before its runtime has been built', t => {
  const { root, run } = fixture(t, 'process.exit(99);', { schema: false });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /skipping installed-server preparation/);
  assert.equal(existsSync(join(root, 'attempts')), false);
});

test('server preparation generates once when the engine is available', t => {
  const { root, run } = fixture(t, "console.log('Client generated');");
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(root, 'attempts'), 'utf8'), '1');
  assert.match(result.stdout, /Client generated/);
  assert.doesNotMatch(result.stderr, /Retrying/);
});

test('server preparation retries a missing engine and succeeds when the download recovers', t => {
  const { root, run } = fixture(t, `
    if (attempts < 3) {
      console.error('ENOENT: missing libquery_engine fixture; download failed');
      process.exit(1);
    }
    fs.writeFileSync(path.join(process.cwd(), 'generated-client'), 'ready');
  `);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(root, 'attempts'), 'utf8'), '3');
  assert.equal(readFileSync(join(root, 'generated-client'), 'utf8'), 'ready');
  assert.match(result.stderr, /ENOENT: missing libquery_engine/);
  assert.match(result.stderr, /attempt 2\/3 failed/);
  assert.doesNotMatch(result.stderr, /npm installation has failed/);
});

test('server preparation fails after bounded retries and preserves errors and reinstall instructions', t => {
  const { root, run } = fixture(t, "console.error('engine download blocked'); process.exit(1);");
  const result = run();
  assert.equal(result.status, 1, result.stderr);
  assert.equal(readFileSync(join(root, 'attempts'), 'utf8'), '3');
  assert.equal(result.stderr.match(/engine download blocked/g).length, 3);
  assert.match(result.stderr, /attempt 3\/3 failed/);
  assert.match(result.stderr, /npm installation has failed/);
  assert.match(result.stderr, /https:\/\/binaries\.prisma\.sh/);
  assert.match(result.stderr, /rerun your original npm install command with --foreground-scripts/);
  assert.match(result.stderr, /same version or tarball and any --prefix option/);
  assert.match(result.stderr, /npm install --global bellox@1\.2\.3 --foreground-scripts/);
});

test('server preparation bounds hung engine generation and reports the timeout', t => {
  const { root, run } = fixture(t, 'process.exit(99);');
  const mock = join(root, 'timeout.cjs');
  writeFileSync(mock, `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    let attempts = 0;
    require('node:child_process').spawnSync = (command, args, options) => {
      assert.equal(command, process.execPath);
      assert.equal(args[1], 'generate');
      assert.equal(options.timeout, 120_000);
      assert.equal(options.killSignal, 'SIGKILL');
      assert.equal(options.stdio, 'inherit');
      fs.writeFileSync(path.join(process.cwd(), 'attempts'), String(++attempts));
      return { status: null, signal: 'SIGKILL', error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) };
    };
    require('node:timers/promises').setTimeout = async () => {};
  `);
  const result = run({ env: { NODE_OPTIONS: `--require ${JSON.stringify(mock)}` } });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(readFileSync(join(root, 'attempts'), 'utf8'), '3');
  assert.equal(result.stderr.match(/timed out after 120s/g).length, 3);
  assert.match(result.stderr, /rerun your original npm install/);
});
