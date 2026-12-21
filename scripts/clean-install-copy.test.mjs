import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { copyBuiltCheckout } from './clean-install-copy.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bellox-built-copy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source'), destination = join(root, 'copy');
  mkdirSync(source);
  const write = (path, text) => {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), text);
  };
  return { root, source, destination, write };
}

test('built-checkout copy retains source and build outputs without sharing dependency files', t => {
  const { root, source, destination, write } = fixture(t);
  const retained = ['package.json', 'package-lock.json', 'packages/bellox/src/index.ts',
    'packages/bellox/dist/native/command.js', 'packages/bellox/dist/native/workerCommand.js',
    'packages/bellox/dist/native/roleCommandsRouter.js', 'packages/bellox/dist/native/watch.js',
    'packages/bellox/dist/index.mjs', 'packages/bellox/vendor/server/prisma/schema.prisma',
    'packages/happyherd-server-self-host/prisma/schema.prisma'];
  for (const path of retained) write(path, `fixture ${path}`);
  write('.git/config', 'source git metadata');
  write('node_modules/prisma/query_engine-windows.dll.node', 'original dependency');
  write('packages/bellox/node_modules/local-dependency/index.js', 'nested dependency');
  // Workspace node_modules links must be skipped before links are considered.
  symlinkSync(join(source, 'packages/bellox'), join(source, 'node_modules/bellox'), process.platform === 'win32' ? 'junction' : 'dir');
  mkdirSync(join(root, 'shared-dependencies'));
  symlinkSync(join(root, 'shared-dependencies'), join(source, 'packages/happyherd-server-self-host/node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  copyBuiltCheckout(source, destination);
  for (const path of retained) assert.equal(readFileSync(join(destination, path), 'utf8'), `fixture ${path}`);
  for (const path of ['.git', 'node_modules', 'packages/bellox/node_modules', 'packages/happyherd-server-self-host/node_modules']) {
    assert.equal(existsSync(join(destination, path)), false, path);
  }
  writeFileSync(join(destination, 'packages/bellox/dist/index.mjs'), 'copy changed');
  assert.equal(readFileSync(join(source, 'packages/bellox/dist/index.mjs'), 'utf8'), 'fixture packages/bellox/dist/index.mjs');
  assert.equal(readFileSync(join(source, 'node_modules/prisma/query_engine-windows.dll.node'), 'utf8'), 'original dependency');
});

test('built-checkout copy rejects a source alias instead of sharing state with the original tree', t => {
  const { source, destination } = fixture(t);
  mkdirSync(join(source, 'data'));
  symlinkSync(join(source, 'data'), join(source, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => copyBuiltCheckout(source, destination), /refuses source links/);
});
