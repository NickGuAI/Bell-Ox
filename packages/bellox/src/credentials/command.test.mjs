import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { CREDENTIALS_HELP, handleCredentialsCommand } from '../../dist/credentials/command.js';
import { fakeCredentialsGoogle } from './fake.mjs';

async function fixture(t) {
  const home = await mkdtemp(join(process.cwd(), '.credential-command-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return { ...fakeCredentialsGoogle(), home };
}

async function invoke(args, io = {}) {
  const stdout = [];
  const stderr = [];
  const code = await handleCredentialsCommand(args, { ...io, print: (text) => stdout.push(text), error: (text) => stderr.push(text) });
  return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
}

function assertOutput(actual, expected) {
  assert.ok(actual.code === expected.code && actual.stdout === expected.stdout && actual.stderr === expected.stderr, 'safe output and status match');
}

function hasCode(result, code) {
  try { return JSON.parse(result.stdout).code === code; } catch { return false; }
}

test('add/list/remove print only safe status and names, in text and JSON', async (t) => {
  const io = await fixture(t);
  const secret = randomBytes(32).toString('hex');
  assertOutput(await invoke(['add', 'example', '--json'], { ...io, stdin: async () => secret }), { code: 0, stdout: '{"added":true}', stderr: '' });
  assertOutput(await invoke(['list', '--json'], io), { code: 0, stdout: '{"names":["example"]}', stderr: '' });
  assert.ok((await invoke(['list'], io)).stdout === 'example');
  assert.equal(JSON.stringify(io.state.calls).includes(secret), false);
  assert.equal(JSON.stringify(io.state.rows).includes(secret), false);
  assertOutput(await invoke(['remove', 'example', '--json'], io), { code: 0, stdout: '{"removed":true}', stderr: '' });
  assert.ok((await invoke(['list'], io)).stdout === 'No saved credentials.');
  assert.equal(io.state.rows.flat().includes('example'), false);
});

test('run preserves the child exit status, passes command arguments unchanged and never changes the parent environment', async (t) => {
  const io = await fixture(t);
  const secret = randomBytes(32).toString('hex');
  await invoke(['add', 'example'], { ...io, stdin: async () => secret });
  const before = process.env.BELLOX_TEST_VALUE;
  const script = 'process.exit(process.env.BELLOX_TEST_VALUE === process.env.EXPECTED && process.argv[1] === "--json" ? 7 : 9)';
  const result = await invoke(['run', '--env', 'BELLOX_TEST_VALUE=example', '--', process.execPath, '-e', script, '--', '--json'], { ...io, env: { ...process.env, EXPECTED: secret } });
  assertOutput(result, { code: 7, stdout: '', stderr: '' });
  assert.ok(process.env.BELLOX_TEST_VALUE === before);
  assert.ok((await invoke(['run', '--json', '--env', 'BELLOX_TEST_VALUE=example', '--', process.execPath, '-e', 'process.exit(3)'], io)).stdout === '{"exitCode":3}');
  const missing = await invoke(['run', '--json', '--env', 'BELLOX_TEST_VALUE=example', '--', join(io.home, 'absent')], io);
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout.includes(secret), false);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) assert.equal(process.listenerCount(signal), 0);
});

for (const json of [false, true]) {
  test(`run inherits child stdin/stdout/stderr and keeps exit status (${json ? 'JSON' : 'text'})`, async (t) => {
    const io = await fixture(t);
    const input = `input-${randomBytes(12).toString('hex')}\n`;
    const module = new URL('../../dist/credentials/command.js', import.meta.url).href;
    const childScript = `const input = require('node:fs').readFileSync(0, 'utf8');
      process.stdout.write('child stdout: ' + input);
      process.stderr.write('child stderr\\n');
      process.exitCode = process.env.VALUE && process.env.VALUE === process.env.COPY
        && !process.argv.some(arg => arg.includes(process.env.VALUE)) ? 7 : 9;`;
    // The helper creates a synthetic credential without consuming inherited stdin.
    const script = `import { handleCredentialsCommand } from ${JSON.stringify(module)};
      import { randomBytes } from 'node:crypto';
      const fakeCredentialsGoogle = ${fakeCredentialsGoogle.toString()};
      const value = randomBytes(32).toString('hex');
      const io = { ...fakeCredentialsGoogle(), home: ${JSON.stringify(io.home)}, stdin: async () => value };
      const added = await handleCredentialsCommand(['add', 'example', '--json'], io);
      if (added) process.exit(added);
      const code = await handleCredentialsCommand(['run', ...${JSON.stringify(json ? ['--json'] : [])}, '--env', 'VALUE=example', '--env', 'COPY=example', '--', process.execPath, '-e', ${JSON.stringify(childScript)}], io);
      process.exitCode = code;`;
    const captured = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = ''; let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout, stderr }));
      child.stdin.end(input);
    });
    assertOutput(captured, {
      code: 7,
      stdout: '{"added":true}\nchild stdout: ' + input + (json ? '{"exitCode":7}\n' : ''),
      stderr: 'child stderr\n',
    });
  });
}

test('wrong/missing keys, raw failures and usage never include the supplied value', async (t) => {
  const io = await fixture(t);
  const secret = randomBytes(32).toString('hex');
  await invoke(['add', 'example'], { ...io, stdin: async () => secret });
  await writeFile(join(io.home, 'credentials.key'), randomBytes(32), { mode: 0o600 });
  assert.ok(hasCode(await invoke(['list', '--json'], io), 'decrypt-failed'));
  await unlink(join(io.home, 'credentials.key'));
  assert.ok(hasCode(await invoke(['run', '--json', '--env', 'VALUE=example', '--', process.execPath], io), 'missing-key'));
  for (const json of [[], ['--json']]) {
    for (const args of [['add', 'example', secret], ['list', secret], ['unknown', secret], ['run', '--env', secret], ['run', '--env', 'A=example', '--env', 'A=example', '--', process.execPath]]) {
      const result = await invoke([...args, ...json], io);
      assert.equal(result.code, 2);
      assert.equal(JSON.stringify(result).includes(secret), false);
    }
    const inputFailure = await invoke(['add', 'example', ...json], { ...io, stdin: async () => { throw new Error(secret); } });
    assert.equal(inputFailure.code, 1);
    assert.equal(JSON.stringify(inputFailure).includes(secret), false);
    const adapterFailure = await invoke(['list', ...json], { ...io, gwscli: { account: 'owner@example.com', call: async () => { throw new Error(secret); } } });
    assert.equal(adapterFailure.code, 1);
    assert.equal(JSON.stringify(adapterFailure).includes(secret), false);
  }
});

test('help works before setup; commands require a Google selection', async (t) => {
  const { home } = await fixture(t);
  for (const args of [[], ['help'], ['--help'], ['-h']]) assertOutput(await invoke(args), { code: 0, stdout: CREDENTIALS_HELP, stderr: '' });
  assert.ok(hasCode(await invoke(['list', '--json'], { home }), 'setup-required'));
});

test('every operation without Google selection stops before Google calls or value input', async (t) => {
  const io = await fixture(t);
  let reads = 0;
  const message = 'Google account and managed-folder setup are required. Run bellox setup google-workspace, then: bellox context-folder ensure --account EMAIL';
  for (const selection of [
    {},
    { gwscli: io.gwscli },
    { folderStore: io.folderStore },
    { gwscli: { ...io.gwscli, account: undefined }, folderStore: io.folderStore },
  ]) {
    for (const json of [false, true]) {
      const flag = json ? ['--json'] : [];
      for (const args of [
        ['add', 'example', ...flag],
        ['remove', 'example', ...flag],
        ['list', ...flag],
        ['run', ...flag, '--env', 'VALUE=example', '--', process.execPath, '-e', 'process.exit(99)'],
      ]) {
        const result = await invoke(args, { ...selection, home: io.home, stdin: async () => { reads += 1; return randomBytes(16).toString('hex'); } });
        assertOutput(result, {
          code: 1,
          stdout: json ? JSON.stringify({ error: message, code: 'setup-required' }) : '',
          stderr: json ? '' : `Error: ${message}`,
        });
      }
    }
  }
  assert.equal(io.state.calls.length, 0);
  assert.equal(reads, 0);
});

test('valid prototype-named variables are passed as own environment entries', async (t) => {
  const io = await fixture(t);
  const secret = randomBytes(24).toString('hex');
  await invoke(['add', 'example'], { ...io, stdin: async () => secret });
  const result = await invoke(['run', '--json', '--env', '__proto__=example', '--', process.execPath, '-e', 'process.exit(process.env.__proto__ === process.env.EXPECTED ? 0 : 1)'], { ...io, env: { ...process.env, EXPECTED: secret } });
  assertOutput(result, { code: 0, stdout: '{"exitCode":0}', stderr: '' });
});

test('invalid names fail before prompting or reading stdin', async (t) => {
  const io = await fixture(t);
  let reads = 0;
  const result = await invoke(['add', 'invalid name', '--json'], { ...io, stdin: async () => { reads += 1; return randomBytes(16).toString('hex'); } });
  assert.equal(reads, 0);
  assert.equal(result.code, 1);
  assert.ok(hasCode(result, 'invalid-name'));
});
