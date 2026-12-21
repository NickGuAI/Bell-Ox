import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

test('the default package has no bundled server or engine preparation', () => {
  assert.ok(!manifest.files.includes('vendor/server'));
  assert.doesNotMatch(manifest.scripts.build, /assemble-server|build:runtime|bundle:server/);
  assert.equal(manifest.scripts.postinstall, 'node scripts/unpack-tools.cjs');
  for (const dependency of ['prisma', '@prisma/client', '@electric-sql/pglite', 'ioredis',
    '@socket.io/redis-streams-adapter', 'elevenlabs', 'sharp', 'socket.io']) {
    assert.ok(!manifest.dependencies[dependency], `${dependency} must not be a default runtime dependency`);
    assert.ok(!manifest.optionalDependencies?.[dependency], `${dependency} must not install implicitly`);
  }
  const lock = JSON.parse(readFileSync(path.join(root, '../../package-lock.json'), 'utf8'));
  assert.deepEqual(lock.packages['packages/bellox'].dependencies, manifest.dependencies);
  assert.deepEqual(lock.packages['packages/bellox'].devDependencies, manifest.devDependencies);
});

function installationCalls(args) {
  const calls = [];
  vm.runInNewContext(readFileSync(path.join(root, 'scripts/install-local.cjs'), 'utf8'), {
    require: (name) => name === 'path' ? path : {
      spawnSync: (command, argv) => { calls.push([command, ...argv]); return { status: 0 }; },
    },
    __dirname: path.join(root, 'scripts'),
    console: { log() {}, error() {} },
    process: { argv: ['node', 'install-local.cjs', ...args], platform: 'linux', env: { PATH: '/usr/bin' },
      exit: (code) => { throw new Error(`exit ${code}`); } },
  });
  return calls;
}

test('local installation leaves services alone by default', () => {
  assert.deepEqual(installationCalls([]), [
    ['npm', 'run', 'build'], ['npm', 'link'], ['bellox', '--version'],
  ]);
});

test('explicit legacy installation retains daemon restart', () => {
  assert.deepEqual(installationCalls(['--legacy-daemon']), [
    ['npm', 'run', 'build'], ['bellox', 'daemon', 'stop'], ['npm', 'link'],
    ['bellox', 'daemon', 'start'], ['bellox', '--version'],
  ]);
  assert.throws(() => installationCalls(['--unknown']), /exit 2/);
});
