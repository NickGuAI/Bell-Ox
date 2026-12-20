import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const entry = fileURLToPath(new URL('../../bin/bellox.mjs', import.meta.url));
const privateMarker = 'FIXTURE_PRIVATE_ARG';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bellox-archive-router-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'bellox');
  mkdirSync(home, { mode: 0o700 });
  const config = (value) => writeFileSync(join(home, 'archive.json'), JSON.stringify(value));
  const payload = (name, value) => {
    const path = join(root, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const run = (args, env = {}) => {
    const result = spawnSync(process.execPath, [entry, 'archive', ...args], {
      cwd: root, encoding: 'utf8', timeout: 15000,
      env: {
        ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec } : {}),
        HOME: join(root, 'home'), USERPROFILE: join(root, 'home'), BELLOX_HOME_DIR: home,
        PATH: join(root, 'no-tools'), CI: '1', DEBUG: '1', HAPPYHERD_VARIANT: 'stable',
        HAPPYHERD_SERVER_URL: 'http://127.0.0.1:9', HAPPYHERD_WEBAPP_URL: 'http://127.0.0.1:9',
        GITHUB_TOKEN: 'fixture-ambient-token', GH_TOKEN: 'fixture-ambient-token',
        ...env,
      },
    });
    assert.equal(result.error, undefined);
    return result;
  };
  const assertNoRuntime = () => {
    for (const name of ['access.key', 'agent.key', 'daemon.state.json', 'daemon.state.json.lock', 'sessions.json', 'credentials.key']) {
      assert.equal(existsSync(join(home, name)), false, name);
    }
    const logs = join(home, 'logs');
    if (existsSync(logs)) {
      for (const name of readdirSync(logs)) assert.equal(readFileSync(join(logs, name), 'utf8').includes(privateMarker), false);
    }
  };
  return { run, config, payload, assertNoRuntime };
}

test('public launcher registers archive help and every operation without auth or provider startup', (t) => {
  const fake = fixture(t);
  for (const args of [[], ['--help'], ...['search', 'ask', 'answer', 'accept', 'show', 'public'].map((action) => [action, '--help'])]) {
    const result = fake.run(args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Usage:/);
    assert.equal(result.stderr, '');
  }
  fake.assertNoRuntime();
});

test('registered archive operations return setup-required locally when configuration is missing', (t) => {
  const fake = fixture(t);
  const question = fake.payload('question.json', { title: 'Fixture sum', question: 'What is 2 plus 3?', constraints: 'Fixture inputs.', evidenceRequired: 'Repeat addition.' });
  const answer = fake.payload('answer.json', { conclusion: '5', evidence: ['Fixture inputs 2 and 3.'], check: '2 + 3 === 5', applicability: 'Fixture inputs.', limits: 'Only these inputs.' });
  const verification = fake.payload('verification.json', { verified: true, verifier: 'fixture-agent-a', check: 'Repeated addition.' });
  for (const args of [
    ['search', privateMarker], ['show', '1'], ['ask', '--file', question],
    ['answer', '1', '--file', answer], ['accept', '1', 'fixture-comment', '--file', verification],
    ['public', 'discussion pagination'],
  ]) {
    const result = fake.run([...args, '--json']);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(JSON.parse(result.stdout).code, 'setup-required');
    assert.equal(result.stderr, '');
    assert.equal(result.stdout.includes(privateMarker), false);
  }
  fake.assertNoRuntime();
});

test('router preserves local usage and public refusal errors without logging arguments', (t) => {
  const fake = fixture(t);
  const invalid = fake.run(['search', privateMarker, '--unknown', '--json']);
  assert.equal(invalid.status, 2);
  assert.equal(JSON.parse(invalid.stdout).code, 'usage');
  assert.equal(invalid.stdout.includes(privateMarker), false);
  fake.config({ googleAccount: 'owner@example.invalid', public: { credentialName: 'public-read-token', privateTerms: [] } });
  const refused = fake.run(['public', `${privateMarker}@example.invalid`, '--json']);
  assert.equal(refused.status, 1);
  assert.equal(JSON.parse(refused.stdout).code, 'refused');
  assert.equal(refused.stderr, '');
  assert.equal(refused.stdout.includes(privateMarker), false);
  fake.assertNoRuntime();
});

test('archive JSON remains one document with dev and remote-debug flags enabled', (t) => {
  const fake = fixture(t);
  for (const env of [
    { HAPPYHERD_VARIANT: 'dev' },
    { DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING: '1' },
    { HAPPYHERD_VARIANT: 'dev', DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING: '1' },
    { BELLOX_REMOTE_LOGGING: '1' },
    { HAPPYHERD_VARIANT: 'dev', BELLOX_REMOTE_LOGGING: '1' },
  ]) {
    const result = fake.run(['search', privateMarker, '--json'], env);
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stdout).code, 'setup-required');
    assert.equal(result.stderr, '');
    assert.equal(result.stdout.includes(privateMarker), false);
  }
  fake.assertNoRuntime();
});
