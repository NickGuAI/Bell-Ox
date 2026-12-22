// Run when verification is authorized: npm run test:packed --workspace oxbell
// Packing performs one clean build through prepack; no separate build is needed.
// OXBELL_TARBALL reuses an already built tarball. OXBELL_KEEP_TEST_DIR retains
// the isolated installation for inspection. This check never launches a provider.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run through npm run test:packed');
const root = mkdtempSync(join(tmpdir(), 'oxbell-native-package-'));
const prefix = join(root, 'prefix');
const home = join(root, 'home');
const staleModule = `${basename(root)}-stale.js`;
const stalePath = join(packageRoot, 'dist', staleModule);
let wroteStaleProbe = false;
mkdirSync(home);
// Do not inherit provider settings or the operator's OxBell/HappyHerd homes.
const env = Object.fromEntries(['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'TMP', 'TEMP', 'LANG']
  .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
Object.assign(env, { HOME: home, USERPROFILE: home, npm_config_audit: 'false', npm_config_fund: 'false' });
if (process.env.npm_config_cache) env.npm_config_cache = process.env.npm_config_cache;

function run(command, args, timeout = 30_000) {
  const result = spawnSync(command, args, { cwd: root, env, encoding: 'utf8', timeout, maxBuffer: 1 << 24 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

try {
  let tarball = process.env.OXBELL_TARBALL && resolve(process.env.OXBELL_TARBALL);
  if (!tarball) {
    // A removed module from a previous build must not survive into the tarball.
    mkdirSync(join(packageRoot, 'dist'), { recursive: true });
    writeFileSync(stalePath, 'throw new Error("stale build output");\n', { flag: 'wx' });
    wroteStaleProbe = true;
    const packed = JSON.parse(run(process.execPath, [npmCli, 'pack', packageRoot,
      '--foreground-scripts=false', '--json', '--pack-destination', root], 300_000));
    tarball = join(root, packed[0].filename);
    assert.ok(!existsSync(stalePath), 'The package build must clean obsolete dist files');
  }
  console.log('[packed-native] Installing with lifecycle scripts enabled');
  run(process.execPath, [npmCli, 'install', '--global', '--prefix', prefix, tarball], 300_000);
  const installed = join(prefix, process.platform === 'win32' ? 'node_modules/oxbell' : 'lib/node_modules/oxbell');
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  assert.ok(!existsSync(join(installed, 'dist', staleModule)), 'Stale output must not ship');
  // No HappyHerd runtime: no server, legacy bundle, tool archives or install-time unpacking.
  for (const path of ['vendor/server', 'dist/index.mjs', 'dist/lib.mjs', 'tools', 'native', 'hub']) {
    assert.ok(!existsSync(join(installed, path)), `The package must not contain ${path}`);
  }
  assert.deepEqual(readdirSync(join(installed, 'skills')).sort(), ['memory-archive', 'uwa-cleanup']);
  for (const skill of ['memory-archive', 'uwa-cleanup']) {
    assert.deepEqual(readdirSync(join(installed, 'skills', skill)), ['SKILL.md']);
    assert.match(readFileSync(join(installed, 'skills', skill, 'SKILL.md'), 'utf8'), new RegExp(`name: ${skill}`));
  }
  for (const dependency of ['prisma', '@prisma/client', '@prisma/engines', '@electric-sql/pglite', 'ioredis', 'elevenlabs',
    'fastify', 'socket.io-client', '@anthropic-ai/claude-agent-sdk', '@lydell/node-pty']) {
    assert.ok(!existsSync(join(installed, 'node_modules', dependency)), `Installed runtime dependency: ${dependency}`);
  }
  for (const file of ['native/cli.js', 'native/command.js', 'native/workerCommand.js', 'native/sessions.js',
    'native/store.js', 'native/codex.js', 'native/happyherdWorker.js', 'artifacts/record.js', 'memory/roster.js']) {
    assert.ok(existsSync(join(installed, 'dist', file)), `Missing shipped module: ${file}`);
  }
  // These commands load the real installed native graph without creating a
  // provider session. No repository node_modules or source loader is available.
  const entry = join(installed, 'bin/oxbell.mjs');
  const setup = run(process.execPath, [entry, 'setup', '--independent', '--help']);
  assert.match(setup, /oxbell setup/);
  const worker = run(process.execPath, [entry, 'worker', '--help']);
  assert.match(worker, /oxbell worker/);
  const version = run(process.execPath, [entry, '--version']);
  assert.equal(version.trim(), `oxbell version: ${manifest.version}`);
  const help = run(process.execPath, [entry, '--help']);
  for (const removed of ['oxbell daemon', 'oxbell session', 'oxbell auth', 'oxbell machine', 'setup google-workspace']) {
    assert.ok(!help.includes(removed), `Help must not list ${removed}`);
  }
  assert.deepEqual(JSON.parse(run(process.execPath, [entry, 'commander', 'list', '--json'])).commanders, []);
  assert.ok(!existsSync(join(home, '.oxbell')), 'Read-only probes must not create user state');
  assert.ok(!existsSync(join(home, '.happyherd')), 'Probes must not touch a HappyHerd home');
  console.log('[packed-native] PASS: installed native commands, version, help, runtime exclusion and empty home');
} finally {
  if (wroteStaleProbe) rmSync(stalePath, { force: true });
  if (process.env.OXBELL_KEEP_TEST_DIR) console.log(`[packed-native] Kept ${root}`);
  else rmSync(root, { recursive: true, force: true });
}
