import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { assertNativePackage } from './clean-install.mjs';

// Source only until verification is authorized. Importing the installer exposes
// its package contract without starting npm, building or launching any CLI.
function fixture(t) {
  const installed = mkdtempSync(join(tmpdir(), 'oxbell-native-contract-'));
  t.after(() => rmSync(installed, { recursive: true, force: true }));
  const write = (file, text = '// installed fixture\n') => {
    mkdirSync(dirname(join(installed, file)), { recursive: true });
    writeFileSync(join(installed, file), text);
  };
  const manifest = { name: 'oxbell', version: '0.0.0-test', bin: { oxbell: './bin/oxbell.mjs' }, dependencies: { tar: '1.0.0' } };
  write('package.json', JSON.stringify(manifest));
  for (const file of ['bin/oxbell.mjs', 'dist/native/cli.js', 'dist/memory/roster.js',
    'dist/native/command.js', 'dist/native/setup.js', 'dist/native/workerCommand.js',
    'dist/native/sessions.js', 'dist/native/store.js', 'dist/native/codex.js', 'dist/native/claude.js',
    'dist/native/provider.js', 'dist/native/roleCommandsRouter.js', 'dist/native/roleCommands.js',
    'dist/native/watch.js', 'dist/native/delivery.js', 'dist/native/happyherdWorker.js',
    'dist/native/coworkPlugin.js', 'dist/artifacts/record.js']) write(file);
  write('node_modules/tar/package.json', JSON.stringify({ name: 'tar', version: '1.0.0' }));
  return { installed, manifest, write };
}

test('accepts an installed native package without a server or generated client', t => {
  const { installed, manifest, write } = fixture(t);
  write('node_modules/@example/helper/package.json', JSON.stringify({ name: '@example/helper' }));
  assert.deepEqual(assertNativePackage(installed), manifest);
});

test('rejects a bundled server even if the manifest does not declare it', t => {
  const { installed, write } = fixture(t);
  write('vendor/server/prisma/schema.prisma', 'fixture schema');
  assert.throws(() => assertNativePackage(installed), /must not bundle a server/);
});

test('rejects the HappyHerd runtime bundle', t => {
  const { installed, write } = fixture(t);
  write('dist/index.mjs');
  assert.throws(() => assertNativePackage(installed), /must not ship the HappyHerd runtime bundle/);
});

for (const file of ['bin/oxbell.mjs', 'dist/native/cli.js', 'dist/memory/roster.js', 'dist/native/command.js',
  'dist/native/claude.js', 'dist/native/roleCommandsRouter.js', 'dist/native/watch.js']) {
  test(`rejects incomplete native discovery: ${file}`, t => {
    const { installed } = fixture(t);
    rmSync(join(installed, file));
    assert.throws(() => assertNativePackage(installed), /Missing installed native CLI file/);
  });
}

for (const field of ['dependencies', 'optionalDependencies']) {
  test(`rejects service dependencies declared in ${field}, even when not installed`, t => {
    const { installed, manifest, write } = fixture(t);
    manifest[field] = { prisma: '1.0.0' };
    write('package.json', JSON.stringify(manifest));
    assert.throws(() => assertNativePackage(installed), /Declared server dependency: prisma/);
  });
}

for (const name of ['happyherd-server', 'happyherd-server-self-host', 'prisma', '@prisma/client',
  '@prisma/engines', '@electric-sql/pglite', 'pglite-prisma-adapter', 'ioredis', 'elevenlabs']) {
  test(`rejects transitive installed service dependency: ${name}`, t => {
    const { installed, write } = fixture(t);
    write('node_modules/@example/helper/package.json', JSON.stringify({ name: '@example/helper' }));
    write(`node_modules/@example/helper/node_modules/${name}/package.json`, JSON.stringify({ name }));
    assert.throws(() => assertNativePackage(installed), /Installed server dependency/);
  });
}

test('rejects a generated Prisma client even with no Prisma package manifest', t => {
  const { installed, write } = fixture(t);
  write('node_modules/tar/node_modules/.prisma/client/default.js');
  assert.throws(() => assertNativePackage(installed), /generated Prisma client/);
});

test('rejects a package that exposes a substitute command instead of the public shim', t => {
  const { installed, manifest, write } = fixture(t);
  manifest.bin.oxbell = './source-only.mjs';
  write('package.json', JSON.stringify(manifest));
  assert.throws(() => assertNativePackage(installed), /bin\/oxbell.mjs/);
});
