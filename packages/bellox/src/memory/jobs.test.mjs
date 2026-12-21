import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import {
  DEFAULT_MEMORY_HARNESS,
  memoryHarness,
  memoryScripts,
  observeArguments,
  observerDate,
  packageRoot,
  planMemoryJob,
  reflectArguments,
  refuseUnsupportedPlatform,
  runMemoryJob,
} from '../../dist/memory/jobs.js';

const posixOnly = process.platform === 'win32' && 'the memory jobs run on Linux and macOS';
const cleanups = [];
after(() => cleanups.forEach((cleanup) => cleanup()));

function folder() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'bellox-memory-jobs-')));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

/** A PATH holding only fake `python3`, `codex` and `claude`. The fake python records each run. */
function fakeTools({ pythonVersion = '3.12', codex = true, claude = false, sandbox = ['bwrap', 'socat'], pythonExit = 0 } = {}) {
  const bin = folder();
  const record = join(bin, 'runs.jsonl');
  writeFileSync(join(bin, 'python3'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('-c')) { process.stdout.write(${JSON.stringify(`${pythonVersion}\n`)}); process.exit(0); }
const keys = ['HAPPYHERD_HOME_DIR', 'HAPPYHERD_OPERATOR_HOME', 'HAPPYHERD_WORKSPACE_ROOT', 'HAPPYHERD_CLI_BIN'];
fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ args, env: Object.fromEntries(keys.map((key) => [key, process.env[key] ?? null])) }) + '\\n');
process.exit(${pythonExit});
`);
  chmodSync(join(bin, 'python3'), 0o755);
  for (const [engine, installed] of [['codex', codex], ['claude', claude], ...sandbox.map((tool) => [tool, true])]) {
    if (!installed) continue;
    writeFileSync(join(bin, engine), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, engine), 0o755);
  }
  const runs = () => (existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
  return { env: { PATH: bin }, bin, runs };
}

const home = join(tmpdir(), 'bellox-home');
const context = (env, extra = {}) => ({ belloxHome: home, env, operatorHome: '/operator', platform: 'linux', ...extra });

function rejectsCode(action, code) {
  assert.throws(action, (error) => {
    assert.equal(error.name, 'MemoryJobError');
    assert.equal(error.code, code);
    return true;
  });
}

test('the shipped scripts are found in the package', () => {
  const root = packageRoot();
  assert.equal(root, fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, ''));
  const scripts = memoryScripts(root);
  assert.ok(existsSync(scripts.observer), scripts.observer);
  assert.ok(existsSync(scripts.reflector), scripts.reflector);
});

test('observe passes one date, or a range, and nothing else', () => {
  assert.deepEqual(observeArguments({}), []);
  assert.deepEqual(observeArguments({ date: '2026-12-18' }), ['2026-12-18']);
  assert.deepEqual(observeArguments({ since: '2026-12-01', until: '2026-12-07' }), ['--since', '2026-12-01', '--until', '2026-12-07']);
  rejectsCode(() => observeArguments({ date: 'yesterday' }), 'bad-arguments');
  rejectsCode(() => observeArguments({ since: '2026-12-01' }), 'bad-arguments');
  rejectsCode(() => observeArguments({ date: '2026-12-18', since: '2026-12-01', until: '2026-12-07' }), 'bad-arguments');
});

test('observe --days N becomes the last N complete days, counted in New York time like the observer', () => {
  // 03:00 UTC on 2 March is still 1 March in New York: today there is 1 March.
  const evening = new Date('2026-03-02T03:00:00Z');
  assert.equal(observerDate(evening, 0), '2026-03-01');
  assert.deepEqual(observeArguments({ days: 3 }, evening), ['--since', '2026-02-26', '--until', '2026-02-28']);
  assert.deepEqual(observeArguments({ days: 1 }, new Date('2026-03-02T12:00:00Z')), ['--since', '2026-03-01', '--until', '2026-03-01']);
  // Across the change to summer time and a year end.
  assert.deepEqual(observeArguments({ days: 2 }, new Date('2026-03-09T04:30:00Z')), ['--since', '2026-03-07', '--until', '2026-03-08']);
  assert.deepEqual(observeArguments({ days: 14 }, new Date('2027-01-01T17:00:00Z')), ['--since', '2026-12-18', '--until', '2026-12-31']);
  for (const days of [0, 15, 2.5, Number.NaN]) rejectsCode(() => observeArguments({ days }), 'bad-arguments');
  rejectsCode(() => observeArguments({ days: 3, date: '2026-12-18' }), 'bad-arguments');
  rejectsCode(() => observeArguments({ days: 3, since: '2026-12-01', until: '2026-12-07' }), 'bad-arguments');
});

test('reflect runs the weekly mode with the reflector\'s own options', () => {
  assert.deepEqual(reflectArguments({}), ['weekly']);
  assert.deepEqual(reflectArguments({ maxConcurrency: 3, model: 'gpt-test-model', noTimeout: true }), ['weekly', '--max-concurrency', '3', '--model', 'gpt-test-model', '--no-timeout']);
  rejectsCode(() => reflectArguments({ maxConcurrency: 4 }), 'bad-arguments');
  rejectsCode(() => reflectArguments({ model: 'two words' }), 'bad-arguments');
});

test('Windows is refused with the reason', () => {
  rejectsCode(() => planMemoryJob('observe', {}, context({ PATH: '' }, { platform: 'win32' })), 'unsupported-platform');
  rejectsCode(() => planMemoryJob('reflect', {}, context({ PATH: '' }, { platform: 'win32' })), 'unsupported-platform');
  rejectsCode(() => refuseUnsupportedPlatform('win32'), 'unsupported-platform');
  for (const platform of ['linux', 'darwin']) assert.doesNotThrow(() => refuseUnsupportedPlatform(platform));
});

test('on Windows, bellox memory observe and reflect print the reason and exit 1', { skip: process.platform !== 'win32' && 'the refusal is for Windows' }, () => {
  const root = folder();
  const entry = join(packageRoot(), 'bin', 'bellox.mjs');
  for (const job of ['observe', 'reflect']) {
    // A wrong option and no Python on PATH: the platform is still the reason given.
    const result = spawnSync(process.execPath, [entry, 'memory', job, '--not-an-option'], {
      cwd: root, encoding: 'utf8', timeout: 15000,
      env: {
        SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
        HOME: join(root, 'home'), USERPROFILE: join(root, 'home'), BELLOX_HOME_DIR: join(root, 'bellox'),
        PATH: join(root, 'no-tools'), CI: '1', HAPPYHERD_VARIANT: 'stable',
        HAPPYHERD_SERVER_URL: 'http://127.0.0.1:9', HAPPYHERD_WEBAPP_URL: 'http://127.0.0.1:9',
      },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /need Linux or macOS: .+ Sessions on Windows still load their memory\./);
  }
});

test('the harness is one setting; an unknown one is refused', () => {
  assert.equal(DEFAULT_MEMORY_HARNESS, 'codex');
  assert.equal(memoryHarness({}), 'codex');
  assert.equal(memoryHarness({ BELLOX_MEMORY_HARNESS: 'codex' }), 'codex');
  rejectsCode(() => memoryHarness({ BELLOX_MEMORY_HARNESS: 'other-agent' }), 'harness-unsupported');
  rejectsCode(() => planMemoryJob('observe', {}, context({ PATH: '', BELLOX_MEMORY_HARNESS: 'other-agent' })), 'harness-unsupported');
});

test('the harness follows the engine OldBlue was set up with; BELLOX_MEMORY_HARNESS overrides it', () => {
  assert.equal(memoryHarness({}, 'claude'), 'claude');
  assert.equal(memoryHarness({}, 'codex'), 'codex');
  assert.equal(memoryHarness({}, undefined), 'codex');
  assert.equal(memoryHarness({ BELLOX_MEMORY_HARNESS: 'codex' }, 'claude'), 'codex');
  assert.equal(memoryHarness({ BELLOX_MEMORY_HARNESS: 'claude' }), 'claude');
});

test('with Claude Code as the engine, both jobs run their agents on Claude Code', { skip: posixOnly }, async () => {
  const tools = fakeTools({ codex: false, claude: true });
  const observe = planMemoryJob('observe', { date: '2026-12-18' }, context(tools.env, { engine: 'claude' }));
  const reflect = planMemoryJob('reflect', { maxConcurrency: 2 }, context(tools.env, { engine: 'claude', belloxCommand: '/usr/local/bin/bellox' }));

  assert.equal(await runMemoryJob(observe), 0);
  assert.equal(await runMemoryJob(reflect), 0);

  assert.deepEqual(tools.runs().map((run) => run.args), [
    ['-B', memoryScripts().observer, '2026-12-18', '--harness', 'claude'],
    ['-B', memoryScripts().reflector, 'weekly', '--max-concurrency', '2', '--harness', 'claude'],
  ]);
});

test('with Codex as the engine, the scripts get their unchanged Codex command line', { skip: posixOnly }, () => {
  const tools = fakeTools({ codex: true, claude: true });
  assert.deepEqual(planMemoryJob('observe', { date: '2026-12-18' }, context(tools.env, { engine: 'codex' })).args, ['2026-12-18']);
  assert.deepEqual(planMemoryJob('reflect', {}, context(tools.env, { engine: 'codex', belloxCommand: '/usr/local/bin/bellox' })).args, ['weekly']);
});

test('a missing engine stops before Python runs, with a message that names it', { skip: posixOnly }, () => {
  const named = (pattern) => (error) => {
    assert.equal(error.code, 'harness-missing');
    assert.match(error.message, pattern);
    return true;
  };
  const onlyCodex = fakeTools({ codex: true, claude: false });
  assert.throws(() => planMemoryJob('observe', {}, context(onlyCodex.env, { engine: 'claude' })),
    named(/^The memory jobs run their agents on Claude Code, the engine OldBlue was set up with: install `claude` and sign in\. It was not found on PATH\. No job was started\.$/));
  const onlyClaude = fakeTools({ codex: false, claude: true });
  assert.throws(() => planMemoryJob('reflect', {}, context(onlyClaude.env, { engine: 'codex', belloxCommand: '/usr/local/bin/bellox' })),
    named(/on Codex, the engine OldBlue was set up with: install `codex`/));
  assert.throws(() => planMemoryJob('observe', {}, context({ ...onlyClaude.env, BELLOX_MEMORY_HARNESS: 'codex' }, { engine: 'claude' })),
    named(/on Codex, as BELLOX_MEMORY_HARNESS asks/));
  assert.deepEqual([...onlyCodex.runs(), ...onlyClaude.runs()], []);
});

test('on Linux, Claude Code\'s missing sandbox tools are named before anything starts', { skip: posixOnly }, () => {
  for (const [sandbox, named] of [[[], /needs `bwrap` and `socat` on PATH/], [['socat'], /needs `bwrap` on PATH: install the bubblewrap and socat packages/], [['bwrap'], /needs `socat` on PATH/]]) {
    const tools = fakeTools({ codex: false, claude: true, sandbox });
    assert.throws(() => planMemoryJob('observe', {}, context(tools.env, { engine: 'claude' })), (error) => {
      assert.equal(error.code, 'sandbox-missing');
      assert.match(error.message, named);
      assert.match(error.message, /No job was started\.$/);
      return true;
    });
    assert.deepEqual(tools.runs(), []);
  }
  // macOS has its sandbox built in, and Codex needs neither tool.
  const bare = fakeTools({ codex: true, claude: true, sandbox: [] });
  assert.doesNotThrow(() => planMemoryJob('observe', {}, context(bare.env, { engine: 'claude', platform: 'darwin' })));
  assert.doesNotThrow(() => planMemoryJob('observe', {}, context(bare.env, { engine: 'codex' })));
});

test('a missing or old Python, or a missing harness, is named', { skip: posixOnly }, () => {
  rejectsCode(() => planMemoryJob('observe', {}, context({ PATH: folder() })), 'python-missing');
  rejectsCode(() => planMemoryJob('observe', {}, context(fakeTools({ pythonVersion: '3.8' }).env)), 'python-too-old');
  rejectsCode(() => planMemoryJob('observe', {}, context(fakeTools({ codex: false }).env)), 'harness-missing');
  rejectsCode(() => planMemoryJob('reflect', {}, context(fakeTools().env)), 'bellox-missing');
});

test('observe\'s plan names no home folder; each role\'s private copy is set per run', { skip: posixOnly }, async () => {
  const tools = fakeTools();
  const plan = planMemoryJob('observe', { date: '2026-12-18' }, context({ ...tools.env, SECRET_SENTINEL: 'not passed' }));

  assert.equal(await runMemoryJob(plan), 0);

  assert.deepEqual(tools.runs(), [{
    args: ['-B', memoryScripts().observer, '2026-12-18'],
    env: { HAPPYHERD_HOME_DIR: null, HAPPYHERD_OPERATOR_HOME: null, HAPPYHERD_WORKSPACE_ROOT: null, HAPPYHERD_CLI_BIN: null },
  }]);
  assert.equal(plan.env.SECRET_SENTINEL, undefined);
});

test('reflect runs the reflector with bellox as its roster command, and passes its exit code back', { skip: posixOnly }, async () => {
  const tools = fakeTools({ pythonExit: 7 });
  const plan = planMemoryJob('reflect', { maxConcurrency: 2 }, context(tools.env, { belloxCommand: '/usr/local/bin/bellox' }));

  assert.equal(await runMemoryJob(plan), 7);

  assert.deepEqual(tools.runs(), [{
    args: ['-B', memoryScripts().reflector, 'weekly', '--max-concurrency', '2'],
    env: { HAPPYHERD_HOME_DIR: home, HAPPYHERD_OPERATOR_HOME: null, HAPPYHERD_WORKSPACE_ROOT: null, HAPPYHERD_CLI_BIN: '/usr/local/bin/bellox' },
  }]);
});
