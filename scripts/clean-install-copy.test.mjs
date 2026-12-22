import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { copyBuiltCheckout } from './clean-install-copy.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'oxbell-built-copy-'));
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
  const retained = ['package.json', 'package-lock.json', 'packages/oxbell/src/native/cli.ts',
    'packages/oxbell/dist/native/command.js', 'packages/oxbell/dist/native/workerCommand.js',
    'packages/oxbell/dist/native/roleCommandsRouter.js', 'packages/oxbell/dist/native/watch.js',
    'packages/oxbell/dist/native/cli.js', 'packages/demo/dist/generated/schema.txt'];
  for (const path of retained) write(path, `fixture ${path}`);
  write('.git/config', 'source git metadata');
  write('node_modules/native-addon/addon-windows.dll.node', 'original dependency');
  write('packages/oxbell/node_modules/local-dependency/index.js', 'nested dependency');
  // Workspace node_modules links must be skipped before links are considered.
  symlinkSync(join(source, 'packages/oxbell'), join(source, 'node_modules/oxbell'), process.platform === 'win32' ? 'junction' : 'dir');
  mkdirSync(join(root, 'shared-dependencies'));
  symlinkSync(join(root, 'shared-dependencies'), join(source, 'packages/demo/node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  copyBuiltCheckout(source, destination);
  for (const path of retained) assert.equal(readFileSync(join(destination, path), 'utf8'), `fixture ${path}`);
  for (const path of ['.git', 'node_modules', 'packages/oxbell/node_modules', 'packages/demo/node_modules']) {
    assert.equal(existsSync(join(destination, path)), false, path);
  }
  writeFileSync(join(destination, 'packages/oxbell/dist/native/cli.js'), 'copy changed');
  assert.equal(readFileSync(join(source, 'packages/oxbell/dist/native/cli.js'), 'utf8'), 'fixture packages/oxbell/dist/native/cli.js');
  assert.equal(readFileSync(join(source, 'node_modules/native-addon/addon-windows.dll.node'), 'utf8'), 'original dependency');
});

test('built-checkout copy rejects a source alias instead of sharing state with the original tree', t => {
  const { source, destination } = fixture(t);
  mkdirSync(join(source, 'data'));
  symlinkSync(join(source, 'data'), join(source, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => copyBuiltCheckout(source, destination), /refuses source links/);
});
