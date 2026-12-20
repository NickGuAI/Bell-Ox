import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CREDENTIALS_HELP } from '../../dist/credentials/command.js';

async function fixture(t) {
  const root = await mkdtemp(join(process.cwd(), '.credential-router-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'bellox');
  const emptyBin = join(root, 'empty-bin');
  await mkdir(emptyBin);
  const env = {
    ...process.env,
    CI: '1',
    DEBUG: '1',
    BELLOX_HOME_DIR: home,
    HOME: join(root, 'home'),
    USERPROFILE: join(root, 'home'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    PATH: emptyBin,
    HAPPYHERD_SERVER_URL: 'http://127.0.0.1:9',
    HAPPYHERD_WEBAPP_URL: 'http://127.0.0.1:9',
  };
  delete env.DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING;
  return {
    home,
    invoke(args) {
      const result = spawnSync(process.execPath, [
        '--no-deprecation',
        fileURLToPath(new URL('../../dist/index.mjs', import.meta.url)),
        'credentials', ...args,
      ], { cwd: root, env, encoding: 'utf8', timeout: 10_000, input: '' });
      assert.ok(!result.error && !result.signal, 'the CLI finishes without a prompt or provider');
      return result;
    },
  };
}

async function assertSafeHome(home, rejectedValue) {
  for (const file of ['access.key', 'settings.json', 'daemon.state.json', 'credentials.key']) {
    assert.equal(existsSync(join(home, file)), false);
  }
  // Imported modules may log startup checks, but credential arguments must not
  // reach the router's general argument log, even with DEBUG enabled.
  const logs = join(home, 'logs');
  if (!existsSync(logs)) return;
  for (const file of await readdir(logs)) {
    const text = await readFile(join(logs, file), 'utf8');
    assert.equal(text.includes('Starting BellOx CLI with args:'), false);
    if (rejectedValue) assert.equal(text.includes(rejectedValue), false);
  }
}

test('the CLI routes credentials help to the Sheet handler without setup or argument logging', async (t) => {
  const { invoke, home } = await fixture(t);
  for (const args of [[], ['help'], ['--help'], ['-h']]) {
    const result = invoke(args);
    assert.ok(result.status === 0 && result.stdout.trimEnd() === CREDENTIALS_HELP && result.stderr === '', 'Sheet credential help is shown');
  }
  await assertSafeHome(home);
});

test('the CLI preserves safe JSON usage errors and never logs rejected values', async (t) => {
  const { invoke, home } = await fixture(t);
  const value = randomBytes(32).toString('hex');
  for (const args of [['add', 'example', value], ['list', value], ['run', '--env', value]]) {
    const result = invoke([...args, '--json']);
    assert.equal(result.status, 2);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout.includes(value), false);
    assert.equal(JSON.parse(result.stdout).code, 'usage');
  }
  await assertSafeHome(home, value);
});

test('all four CLI actions require Google setup rather than sync-server credentials', async (t) => {
  const { invoke, home } = await fixture(t);
  for (const args of [
    ['add', 'example', '--json'],
    ['remove', 'example', '--json'],
    ['list', '--json'],
    ['run', '--json', '--env', 'VALUE=example', '--', process.execPath, '-e', 'process.exit(9)'],
  ]) {
    const result = invoke(args);
    assert.equal(result.status, 1);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), {
      error: 'Google account and managed-folder setup are required. Run bellox setup google-workspace, then: bellox context-folder ensure --account EMAIL',
      code: 'setup-required',
    });
    assert.equal(result.stdout.trimEnd().split('\n').length, 1);
  }
  await assertSafeHome(home);
});

test('the CLI reports a damaged Google selection without printing or replacing it', async (t) => {
  const { invoke, home } = await fixture(t);
  const raw = randomBytes(32).toString('hex');
  const record = join(home, 'google', 'drive-folder.json');
  await mkdir(join(home, 'google'), { recursive: true });
  await writeFile(record, raw);
  const result = invoke(['list', '--json']);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout.includes(raw), false);
  assert.deepEqual(JSON.parse(result.stdout), {
    error: 'The saved Google selection could not be read or is damaged. Repair the Google selection record in the BellOx home, then run: bellox context-folder ensure --account EMAIL',
    code: 'failed',
  });
  assert.ok(await readFile(record, 'utf8') === raw);
  await assertSafeHome(home, raw);
});
