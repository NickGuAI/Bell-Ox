// Installs the packed bellox tarball into a clean global prefix with an empty
// home, then checks that the installed command keeps all of its state in
// ~/.bellox: --version, --help, doctor, the bundled local sync server, and a
// daemon start and stop against that server. A preloaded guard records every
// file system call that touches a HappyHerd or older Happy home, including the
// homes named by HAPPYHERD_HOME_DIR and HAPPY_HOME_DIR, in every Node process.
//
// Historical bundled-server check, retained for an explicit legacy tarball:
//   BELLOX_TARBALL=<legacy.tgz> npm run test:packed:legacy --workspace bellox
// The default CLI has no bundled server; use test:packed for its installed check.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const npmCli = process.env.npm_execpath;
const isWindows = process.platform === 'win32';

const guardSource = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const { fileURLToPath } = require('node:url');
const forbidden = JSON.parse(process.env.BELLOX_GUARD_PATHS || '[]').map((entry) => path.resolve(entry).toLowerCase());
const log = process.env.BELLOX_GUARD_LOG;
const traceLog = process.env.BELLOX_SUBPROCESS_TRACE;
const append = fs.appendFileSync;
function traceProbe(event) {
  try { append(traceLog, JSON.stringify({ pid: process.pid, at: Date.now(), ...event }) + '\\n'); }
  catch { /* Diagnostics must not alter the command's result. */ }
}
const originalExecSync = childProcess.execSync;
childProcess.execSync = function tracedExecSync(...args) {
  const command = args[0];
  if (!traceLog || typeof command !== 'string' || !/^powershell(?:\\.exe)?\\s/i.test(command)) {
    return originalExecSync.apply(this, args);
  }
  const started = Date.now();
  traceProbe({ event: 'start', command });
  try {
    const result = originalExecSync.apply(this, args);
    traceProbe({ event: 'end', command, elapsedMs: Date.now() - started, status: 0 });
    return result;
  } catch (error) {
    traceProbe({ event: 'end', command, elapsedMs: Date.now() - started, status: error.status ?? null, signal: error.signal ?? null, code: error.code ?? null });
    throw error;
  }
};
// Named ESM imports must observe the same forwarding wrapper as require().
syncBuiltinESMExports();
function check(value) {
  let text;
  if (typeof value === 'string') text = value;
  else if (value instanceof URL && value.protocol === 'file:') text = fileURLToPath(value);
  else if (Buffer.isBuffer(value)) text = value.toString();
  else return;
  const full = path.resolve(text).toLowerCase();
  if (forbidden.some((entry) => full === entry || full.startsWith(entry + path.sep))) {
    append(log, process.pid + ' ' + process.argv.slice(1, 3).join(' ') + ' -> ' + text + '\\n');
  }
}
function guardFunction(original, positions) {
  const guarded = function guarded(...args) {
    for (const position of positions) check(args[position]);
    return original.apply(this, args);
  };
  // Keep properties such as realpath.native and the promisify hooks.
  for (const key of Reflect.ownKeys(original)) {
    if (key === 'length' || key === 'name' || key === 'prototype') continue;
    const descriptor = Object.getOwnPropertyDescriptor(original, key);
    if (typeof descriptor.value === 'function' && key === 'native') descriptor.value = guardFunction(descriptor.value, positions);
    Object.defineProperty(guarded, key, descriptor);
  }
  return guarded;
}
function wrap(target, names, positions) {
  for (const name of names) {
    const original = target[name];
    if (typeof original === 'function') target[name] = guardFunction(original, positions);
  }
}
const onePath = ['access', 'appendFile', 'chmod', 'chown', 'exists', 'lstat', 'mkdir', 'mkdtemp', 'open', 'opendir',
  'readdir', 'readFile', 'readlink', 'realpath', 'rm', 'rmdir', 'stat', 'statfs', 'truncate', 'unlink', 'utimes',
  'watch', 'watchFile', 'writeFile', 'createReadStream', 'createWriteStream'];
const twoPaths = ['copyFile', 'cp', 'link', 'rename', 'symlink'];
wrap(fs, onePath.flatMap((name) => [name, name + 'Sync']), [0]);
wrap(fs, twoPaths.flatMap((name) => [name, name + 'Sync']), [0, 1]);
wrap(fs.promises, onePath, [0]);
wrap(fs.promises, twoPaths, [0, 1]);
`;

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.on('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

async function waitFor(what, check, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${last.message}` : ''}`);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function fixtureLogDiagnostics(belloxHome, traceLog) {
  const sections = [];
  try {
    const logs = join(belloxHome, 'logs');
    const files = readdirSync(logs).filter((file) => file.endsWith('.log')).sort().slice(-4);
    if (files.length === 0) sections.push('No fixture CLI or daemon logs were written.');
    // Only this test's synthetic home, with bounded output before cleanup.
    sections.push(...files.map((file) => `Fixture log ${file} (last 8192 characters):\n${readFileSync(join(logs, file), 'utf8').slice(-8192)}`));
  } catch (error) {
    sections.push(`Could not read fixture CLI diagnostics: ${error.message}`);
  }
  try {
    sections.push(`Fixture PowerShell trace (last 8192 characters):\n${readFileSync(traceLog, 'utf8').slice(-8192)}`);
  } catch (error) {
    sections.push(`Could not read fixture PowerShell trace: ${error.message}`);
  }
  return sections.join('\n');
}

// Stop a command and everything it started, as Ctrl-C does in a terminal.
function stopTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (isWindows) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else {
    try {
      process.kill(-child.pid, 'SIGINT');
    } catch {
      // The process group has already exited.
    }
  }
}

test('the packed bellox keeps its state in ~/.bellox and never touches a HappyHerd home', { timeout: 15 * 60_000 }, async (t) => {
  assert.ok(npmCli, 'Run this test through npm run test:packed:legacy --workspace bellox');
  assert.ok(process.env.BELLOX_TARBALL, 'Supply a legacy bundled-server tarball with BELLOX_TARBALL; the default CLI uses test:packed');
  const root = mkdtempSync(join(tmpdir(), 'bellox-packed-home-'));
  const home = join(root, 'home');
  const prefix = join(root, 'prefix');
  const decoys = [join(root, 'happyherd-home-from-env'), join(root, 'happy-home-from-env')];
  const forbidden = [join(home, '.happyherd'), join(home, '.happy'), ...decoys];
  const guard = join(root, 'guard.cjs');
  const guardLog = join(root, 'guard.log');
  const providerHelp = join(root, 'provider-help.cjs');
  const traceLog = join(home, 'subprocess-trace.log');
  const belloxHome = join(home, '.bellox');
  mkdirSync(home);
  writeFileSync(guard, guardSource);
  writeFileSync(guardLog, '');
  writeFileSync(providerHelp, "if (!process.argv.includes('--help')) process.exit(97); console.log('Isolated provider help fixture');\n");
  writeFileSync(traceLog, '');
  const children = [];
  t.after(() => {
    for (const child of children) stopTree(child);
    const stateFile = join(belloxHome, 'daemon.state.json');
    try {
      const { pid } = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (pid && isAlive(pid)) process.kill(pid);
    } catch {
      // No daemon is left running.
    }
    if (!process.env.BELLOX_KEEP_TEST_DIR) rmSync(root, { recursive: true, force: true });
  });

  let tarball = process.env.BELLOX_TARBALL && resolve(process.env.BELLOX_TARBALL);
  if (!tarball) {
    console.log('[packed-home] Packing tarball');
    const packed = spawnSync(process.execPath, [npmCli, 'pack', '--json', '--foreground-scripts=false', '--pack-destination', root], {
      cwd: packageRoot, encoding: 'utf8', maxBuffer: 1 << 26,
    });
    assert.equal(packed.status, 0, packed.stderr);
    tarball = join(root, JSON.parse(packed.stdout)[0].filename);
    console.log('[packed-home] Tarball packed');
  }

  // A minimal environment: no inherited provider, HappyHerd or BellOx settings.
  const inherited = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'LANG'];
  const env = Object.fromEntries(inherited.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  const binDirectory = isWindows ? prefix : join(prefix, 'bin');
  // Put only this Node on PATH, not other commands installed next to it, such
  // as coding-agent CLIs that the daemon would otherwise detect and start.
  const nodeDirectory = isWindows ? dirname(process.execPath) : join(root, 'node-bin');
  if (!isWindows) {
    mkdirSync(nodeDirectory);
    symlinkSync(process.execPath, join(nodeDirectory, 'node'));
  }
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = [binDirectory, nodeDirectory, env[pathKey]].filter(Boolean).join(delimiter);
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    npm_config_cache: process.env.npm_config_cache || join(tmpdir(), 'bellox-packed-home-npm-cache'),
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    HAPPYHERD_HOME_DIR: decoys[0],
    HAPPY_HOME_DIR: decoys[1],
    HAPPYHERD_DISABLE_CAFFEINATE: '1',
    // Help must not discover or execute a provider installed on this machine.
    HAPPYHERD_CLAUDE_PATH: providerHelp,
    // NODE_OPTIONS parses backslash escapes inside quoted arguments.
    NODE_OPTIONS: `--require ${JSON.stringify(guard)}`,
    BELLOX_GUARD_PATHS: JSON.stringify(forbidden),
    BELLOX_GUARD_LOG: guardLog,
    BELLOX_SUBPROCESS_TRACE: traceLog,
  });

  console.log('[packed-home] Installing tarball with lifecycle scripts and filesystem guard');
  const install = spawnSync(process.execPath, [npmCli, 'install', '--global', '--prefix', prefix, tarball], {
    cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 26,
  });
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);
  console.log('[packed-home] Tarball installed');

  // This lane exercises the historical service lifecycle below. A default
  // independent tarball belongs to test:packed, whose probes do not seed home.
  const installed = isWindows ? join(prefix, 'node_modules', 'bellox') : join(prefix, 'lib', 'node_modules', 'bellox');
  assert.ok(existsSync(join(installed, 'vendor', 'server')),
    'test:packed:legacy requires a legacy bundled-server tarball; use test:packed for the default independent CLI');

  const bellox = (args, options = {}) => {
    const command = isWindows ? (process.env.ComSpec ?? 'cmd.exe') : join(binDirectory, 'bellox');
    const commandArgs = isWindows ? ['/d', '/s', '/c', `""${join(prefix, 'bellox.cmd')}" ${args.join(' ')}"`] : args;
    return { command, args: commandArgs, options: { cwd: root, env, windowsVerbatimArguments: isWindows, ...options } };
  };
  const run = (...args) => {
    const phase = `bellox ${args.join(' ')}`;
    console.log(`[packed-home] Running ${phase}`);
    const { command, args: commandArgs, options } = bellox(args);
    const result = spawnSync(command, commandArgs, { ...options, encoding: 'utf8', timeout: 120_000, maxBuffer: 1 << 26 });
    if (result.error || result.status !== 0) {
      console.error(`[packed-home] ${phase} failed: ${result.error?.message ?? `exit ${result.status}, signal ${result.signal}`}\nstdout (last 8192 characters):\n${(result.stdout ?? '').slice(-8192)}\nstderr (last 8192 characters):\n${(result.stderr ?? '').slice(-8192)}\n${fixtureLogDiagnostics(belloxHome, traceLog)}`);
    }
    assert.ifError(result.error);
    console.log(`[packed-home] ${phase} exited ${result.status}`);
    return result;
  };

  assert.ok(!existsSync(belloxHome), 'installation must not create the BellOx home');

  const { version } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  const versionResult = run('--version');
  assert.equal(versionResult.status, 0, versionResult.stderr);
  assert.equal(versionResult.stdout.trim(), `bellox version: ${version}`);
  assert.ok(!existsSync(belloxHome), 'a version probe must not create the BellOx home');

  const help = run('--help');
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /bellox daemon/);

  for (const file of ['AGENTS.md', join('agentcontext', 'README.md'), join('agentcontext', 'bellox-cli.md')]) {
    assert.ok(existsSync(join(belloxHome, file)), `first CLI use did not seed ${file}`);
  }
  assert.ok(!existsSync(join(belloxHome, 'commanders')), 'first CLI use must not create agent definitions');
  assert.ok(!existsSync(join(belloxHome, 'access.key')), 'first CLI use must not sign in');

  const doctor = run('doctor');
  assert.equal(doctor.status, 0, doctor.stderr);
  assert.match(doctor.stdout, /BellOx Home: .*\.bellox/);

  // The bundled local sync server runs from the installed package.
  const port = await freePort();
  const serverUrl = `http://127.0.0.1:${port}`;
  console.log('[packed-home] Starting bundled local server');
  const serverCommand = bellox(['server', '--port', String(port), '--host', '127.0.0.1', '--no-persist']);
  const server = spawn(serverCommand.command, serverCommand.args, {
    ...serverCommand.options, detached: !isWindows, stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(server);
  let serverOutput = '';
  server.stdout.on('data', (chunk) => { serverOutput += chunk; });
  server.stderr.on('data', (chunk) => { serverOutput += chunk; });
  await waitFor('the local server', async () => {
    assert.equal(server.exitCode, null, `bellox server exited:\n${serverOutput}`);
    return (await fetch(`${serverUrl}/`)).ok;
  }, 180_000);
  console.log('[packed-home] Bundled local server is ready');
  assert.ok(existsSync(join(belloxHome, 'server-data')), 'server data must live in ~/.bellox');

  // Create an account on the local server and save it as this machine's sign-in.
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const challenge = randomBytes(32);
  const auth = await fetch(`${serverUrl}/v1/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      publicKey: Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64'),
      challenge: challenge.toString('base64'),
      signature: sign(null, challenge, privateKey).toString('base64'),
    }),
  });
  assert.equal(auth.status, 200, await auth.clone().text());
  const { token } = await auth.json();
  writeFileSync(join(belloxHome, 'access.key'), JSON.stringify({ secret: randomBytes(32).toString('base64'), token }, null, 2));
  const settingsFile = join(belloxHome, 'settings.json');
  const settings = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : {};
  writeFileSync(settingsFile, JSON.stringify({
    schemaVersion: 2, onboardingCompleted: true, machineId: randomUUID(), ...settings, serverUrl, webappUrl: serverUrl,
  }, null, 2));

  const started = run('daemon', 'start');
  assert.equal(started.status, 0, `${started.stdout}\n${started.stderr}`);
  const stateFile = join(belloxHome, 'daemon.state.json');
  const state = await waitFor('the daemon state file', () => existsSync(stateFile) && JSON.parse(readFileSync(stateFile, 'utf8')), 60_000);
  assert.ok(isAlive(state.pid), 'the daemon process is not running');
  await waitFor('the machine registration', async () => {
    const response = await fetch(`${serverUrl}/v1/machines`, { headers: { Authorization: `Bearer ${token}` } });
    return response.ok && (await response.json()).length > 0;
  }, 60_000);

  const status = run('daemon', 'status');
  assert.equal(status.status, 0, status.stderr);

  const stopped = run('daemon', 'stop');
  assert.equal(stopped.status, 0, `${stopped.stdout}\n${stopped.stderr}`);
  await waitFor('the daemon to exit', () => !isAlive(state.pid), 60_000);

  stopTree(server);
  await waitFor('the local server to stop', () => server.exitCode !== null || server.signalCode !== null, 30_000);
  server.stdout.destroy();
  server.stderr.destroy();

  assert.ok(readdirSync(join(belloxHome, 'logs')).length > 0, 'logs must be written to ~/.bellox/logs');
  for (const path of forbidden) assert.ok(!existsSync(path), `${path} must not be created`);
  assert.equal(readFileSync(guardLog, 'utf8'), '', 'a process touched a HappyHerd or Happy home');
});
