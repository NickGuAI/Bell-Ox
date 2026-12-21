import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8'));
const npmCli = process.env.npm_execpath;
const read = file => JSON.parse(readFileSync(file, 'utf8'));

function fixture(t) {
  assert.ok(npmCli, 'Run through npm test');
  const root = mkdtempSync(join(tmpdir(), 'bellox-pack-check-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['scripts', 'home', 'tmp', 'config']) mkdirSync(join(root, name));
  for (const name of ['pack-check-all.mjs', 'pack-check.mjs', 'release.mjs']) {
    copyFileSync(join(repository, 'scripts', name), join(root, 'scripts', name));
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    private: true, workspaces: manifest.workspaces, scripts: { 'pack:check': manifest.scripts['pack:check'] },
  }));
  const source = join(root, 'packages/bellox');
  mkdirSync(join(source, 'scripts'), { recursive: true });
  copyFileSync(join(repository, 'packages/bellox/scripts/check-internal-package.cjs'), join(source, 'scripts/check-internal-package.cjs'));
  const internalNames = [];
  for (const workspace of manifest.workspaces.filter(path => path !== 'packages/bellox')) {
    const path = join(root, workspace);
    const original = read(join(repository, workspace, 'package.json'));
    internalNames.push(original.name);
    mkdirSync(join(path, 'dist'), { recursive: true });
    writeFileSync(join(path, 'dist/index.js'), '');
    writeFileSync(join(path, 'package.json'), JSON.stringify({
      name: original.name, version: '1.0.0', private: true, main: 'dist/index.js',
      scripts: { 'pack:check': original.scripts['pack:check'] },
    }));
    if (original.name === 'happyherd-server-self-host') {
      mkdirSync(join(path, 'prisma/migrations'), { recursive: true });
      writeFileSync(join(path, 'dist/standalone.mjs'), '');
      writeFileSync(join(path, 'prisma/schema.prisma'), '');
    }
  }
  const log = join(root, 'events.jsonl');
  const common = `import { appendFileSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
const record = value => appendFileSync(process.env.FIXTURE_LOG, JSON.stringify(value) + '\\n');\n`;
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    name: 'bellox', version: '1.2.3', type: 'module', bin: { bellox: 'cli.js' },
    files: ['cli.js', 'build.json', 'installed.mjs'], scripts: {
      prepack: 'node stamp.mjs', postinstall: 'node installed.mjs',
      'pack:check': 'node ../../scripts/pack-check.mjs', 'test:packed': 'node scripts/home-fixture.mjs',
    },
  }));
  writeFileSync(join(source, 'stamp.mjs'), common + `
if (process.env.FIXTURE_FAILURE === 'pack') throw new Error('fixture pack failure');
const build = existsSync('build.json') ? JSON.parse(readFileSync('build.json', 'utf8')).build + 1 : 1;
writeFileSync('build.json', JSON.stringify({ build }));
record({ event: 'pack', build });
`);
  writeFileSync(join(source, 'installed.mjs'), common + `
record({ event: 'lifecycle', cwd: process.cwd(), home: process.env.HOME });
if (process.env.FIXTURE_FAILURE === 'lifecycle') throw new Error('fixture lifecycle failure');
`);
  writeFileSync(join(source, 'cli.js'), '#!/usr/bin/env node\n' + common + `
const { build } = JSON.parse(readFileSync(new URL('build.json', import.meta.url), 'utf8'));
record({ event: 'version', file: import.meta.url, home: process.env.HOME, build });
if (process.env.FIXTURE_PHASE === 'home' && process.env.FIXTURE_FAILURE === 'home') mkdirSync(join(process.env.HOME, '.bellox'));
console.log(process.env.FIXTURE_FAILURE === 'version' ? 'wrong-version' : 'bellox version: 1.2.3');
`);
  // Only the aggregate's second-check boundary is a fixture. Real npm packs,
  // both installs, pre/postinstall, and the installed version commands execute.
  writeFileSync(join(source, 'scripts/home-fixture.mjs'), common + `
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
const tarball = process.env.BELLOX_TARBALL;
assert.equal(process.env.BELLOX_KEEP_TEST_DIR, undefined);
assert.ok(tarball && existsSync(tarball));
record({ event: 'home-check', tarball, sha256: createHash('sha256').update(readFileSync(tarball)).digest('hex') });
const temp = resolve(mkdtempSync(join(tmpdir(), 'separate-home-')));
const home = join(temp, 'home'), prefix = join(temp, 'prefix');
mkdirSync(home);
const env = { ...process.env, HOME: home, USERPROFILE: home, FIXTURE_PHASE: 'home' };
try {
  const installed = spawnSync(process.execPath, [process.env.npm_execpath, 'install', '--global', '--prefix', prefix, tarball], { cwd: temp, env, encoding: 'utf8' });
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);
  assert.ok(!existsSync(join(home, '.bellox')));
  const cli = join(prefix, process.platform === 'win32' ? 'node_modules' : 'lib/node_modules', 'bellox/cli.js');
  const version = spawnSync(process.execPath, [cli, '--version'], { env, encoding: 'utf8' });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), 'bellox version: 1.2.3');
  assert.ok(!existsSync(join(home, '.bellox')), 'version created a home');
  if (process.env.FIXTURE_FAILURE === 'tamper') writeFileSync(tarball, 'changed after second check');
} finally { rmSync(temp, { recursive: true, force: true }); }
`);
  const env = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'ComSpec', 'PATHEXT'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
  for (const name of ['npmrc', 'global-npmrc']) writeFileSync(join(root, 'config', name), '');
  Object.assign(env, {
    HOME: join(root, 'home'), USERPROFILE: join(root, 'home'), TMPDIR: join(root, 'tmp'), TMP: join(root, 'tmp'), TEMP: join(root, 'tmp'),
    npm_config_cache: join(root, 'cache'), npm_config_offline: 'true', npm_config_update_notifier: 'false',
    npm_config_audit: 'false', npm_config_fund: 'false', NO_UPDATE_NOTIFIER: '1',
    NODE_COMPILE_CACHE: join(root, 'compile-cache'),
    npm_config_userconfig: join(root, 'config/npmrc'), npm_config_globalconfig: join(root, 'config/global-npmrc'),
    FIXTURE_LOG: log, BELLOX_TARBALL: join(root, 'ambient.tgz'), BELLOX_KEEP_TEST_DIR: '1',
  });
  writeFileSync(env.BELLOX_TARBALL, 'ambient archive must never be consumed');
  return {
    root, source, internalNames,
    events: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [],
    run: (failure, overrides = {}) => spawnSync(process.execPath, [npmCli, 'run', 'pack:check'], {
      cwd: root, env: { ...env, ...overrides, FIXTURE_FAILURE: failure ?? '' }, encoding: 'utf8', timeout: 90_000,
    }),
  };
}

function clean(f) {
  assert.deepEqual(readdirSync(join(f.root, 'tmp')), [], 'all aggregate, install and home-check temporaries must be removed');
  for (const directory of [f.root, f.source]) {
    assert.deepEqual(readdirSync(directory).filter(name => /^(?:bellox-pack-|separate-home-)/.test(name)), [],
      'relative temporary directories must not remain in the root or workspace');
  }
  assert.equal(readFileSync(join(f.root, 'ambient.tgz'), 'utf8'), 'ambient archive must never be consumed');
}

test('root command packs once per invocation for independent no-lifecycle and lifecycle installs', t => {
  const f = fixture(t);
  for (let invocation = 1; invocation <= 2; invocation++) {
    const result = f.run(undefined, invocation === 2 ? { TMPDIR: '.', TMP: '.', TEMP: '.' } : {});
    assert.equal(result.status, 0, result.stdout + result.stderr);
    for (const name of f.internalNames) assert.ok(result.stdout.includes(`Verified internal workspace artifacts for ${name}`));
    assert.equal(read(join(f.source, 'build.json')).build, invocation);
    const events = f.events();
    assert.equal(events.filter(e => e.event === 'pack').length, invocation);
    assert.equal(events.filter(e => e.event === 'lifecycle').length, invocation, 'only the second prefix runs lifecycle scripts');
    assert.equal(events.filter(e => e.event === 'version').length, invocation * 2);
    const versions = events.filter(e => e.event === 'version').slice(-2);
    assert.deepEqual(versions.map(e => e.build), [invocation, invocation]);
    assert.notEqual(versions[0].file, versions[1].file);
    assert.notEqual(versions[0].home, versions[1].home);
    clean(f);
  }
  const consumed = f.events().filter(e => e.event === 'home-check');
  assert.notEqual(consumed[0].tarball, consumed[1].tarball, 'each invocation owns a fresh artifact directory');
  assert.notEqual(consumed[0].sha256, consumed[1].sha256, 'the second invocation must not reuse stale bytes');
  for (const { tarball } of consumed) assert.ok(!existsSync(dirname(tarball)));
});

test('refuses disabled lifecycle scripts before packing', t => {
  const f = fixture(t);
  const result = f.run(undefined, { NPM_CONFIG_IGNORE_SCRIPTS: 'true' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /requires npm lifecycle scripts/);
  assert.deepEqual(f.events(), []);
  clean(f);
});

test('internal workspace failure stops the aggregate before packing', t => {
  const f = fixture(t);
  rmSync(join(f.root, manifest.workspaces[0], 'dist/index.js'));
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /Missing .* artifact/);
  assert.deepEqual(f.events(), []);
  clean(f);
});

for (const failure of ['pack', 'version', 'lifecycle', 'home', 'tamper']) {
  test(`${failure} failure is propagated and all owned temporary directories are removed`, t => {
    const f = fixture(t);
    const result = f.run(failure);
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    const events = f.events();
    if (['pack', 'version'].includes(failure)) assert.ok(!events.some(e => e.event === 'home-check'));
    else assert.equal(events.filter(e => e.event === 'home-check').length, 1);
    if (failure === 'tamper') assert.match(result.stdout + result.stderr, /SHA256SUMS does not match/);
    if (failure === 'home') assert.match(result.stdout + result.stderr, /version created a home/);
    clean(f);
  });
}
