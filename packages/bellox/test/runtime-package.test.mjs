import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const npmCli = process.env.npm_execpath;

test('the package carries no HappyHerd runtime: three dependencies, no install script, no library entry', () => {
  assert.deepEqual(Object.keys(manifest.dependencies).sort(), ['@modelcontextprotocol/sdk', 'tar', 'zod']);
  assert.equal(manifest.optionalDependencies, undefined);
  assert.deepEqual(manifest.bin, { bellox: './bin/bellox.mjs' });
  for (const field of ['main', 'module', 'types', 'exports']) assert.equal(manifest[field], undefined, `${field} must not exist`);
  for (const script of ['preinstall', 'install', 'postinstall', 'prepare']) assert.equal(manifest.scripts[script], undefined, `${script} must not run on install`);
  assert.doesNotMatch(manifest.scripts.build, /pkgroll|assemble-server|bundle:server|build:runtime/);
  for (const file of manifest.files) {
    if (['skills/memory-archive/SKILL.md', 'skills/uwa-cleanup/SKILL.md'].includes(file)) continue;
    assert.doesNotMatch(file, /^(?:tools|native|hub|skills|vendor|scripts)(?:\/|$)/, `${file} must not ship`);
  }
  const lock = JSON.parse(readFileSync(path.join(root, '../../package-lock.json'), 'utf8'));
  assert.deepEqual(lock.packages['packages/bellox'].dependencies, manifest.dependencies);
  assert.deepEqual(lock.packages['packages/bellox'].devDependencies, manifest.devDependencies);
  assert.deepEqual(lock.packages[''].workspaces, ['packages/bellox']);
  for (const key of Object.keys(lock.packages)) assert.doesNotMatch(key, /happyherd|prisma|pglite|ioredis|elevenlabs|expo-server-sdk/, key);
});

test('the packed files are the native modules, the launcher and the memory jobs only', { skip: npmCli ? false : 'needs npm test' }, () => {
  const result = spawnSync(process.execPath, [npmCli, 'pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const files = JSON.parse(result.stdout)[0].files.map((file) => file.path);
  assert.ok(files.includes('bin/bellox.mjs') && files.includes('dist/native/cli.js'), 'the launcher and its router ship');
  const allowed = /^(?:dist\/(?:archive|artifacts|backup|commands|credentials|google|memory|native|resourceGuard)\/[^/]+\.js|bin\/bellox\.mjs|memory\/.+|skills\/(?:memory-archive|uwa-cleanup)\/SKILL\.md|LICENSE|README\.md|package\.json)$/;
  for (const name of ['memory-archive', 'uwa-cleanup']) assert.ok(files.includes(`skills/${name}/SKILL.md`));
  assert.deepEqual(files.filter((file) => !allowed.test(file)), []);
});
