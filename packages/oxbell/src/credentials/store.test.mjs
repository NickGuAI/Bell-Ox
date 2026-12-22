import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCredentialStore } from '../../dist/credentials/store.js';
import { fakeCredentialsGoogle } from './fake.mjs';

async function setup(t) {
  const base = join(process.cwd(), '.credential-test-tmp');
  await mkdir(base, { recursive: true });
  const home = await mkdtemp(join(base, 'store-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const keyPath = join(home, 'credentials.key');
  const fake = fakeCredentialsGoogle();
  const options = { ...fake, keyPath };
  return { ...fake, keyPath, store: createCredentialStore(options), options };
}

function rejectsCode(promise, code, secret = '') {
  return assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    assert.equal(secret ? String(error.stack).includes(secret) : false, false);
    return true;
  });
}

test('add/list/use/remove stores only ciphertext and names, preserves parent env', async (t) => {
  const { store, state, keyPath } = await setup(t);
  const value = randomBytes(40).toString('hex');
  await store.add('service', value);
  assert.deepEqual(await store.list(), ['service']);
  assert.equal(JSON.stringify(state).includes(value), false);
  assert.equal(state.rows[1][1].startsWith('v1:'), true);
  assert.equal((await readFile(keyPath)).length, 32);
  if (process.platform !== 'win32') assert.equal((await lstat(keyPath)).mode & 0o777, 0o600);
  const before = process.env.OXBELL_SYNTHETIC;
  let captured;
  const code = await store.withValues(new Map([['OXBELL_SYNTHETIC', 'service']]), async (env) => {
    captured = env;
    assert.equal(env.OXBELL_SYNTHETIC === value, true);
    assert.equal(process.env.OXBELL_SYNTHETIC === before, true);
    return 7;
  });
  assert.equal(code, 7);
  assert.equal(Object.keys(captured).length, 0);
  await store.remove('service');
  assert.deepEqual(state.rows[1], ['', '']);
  assert.deepEqual(await store.list(), []);
  await rejectsCode(store.withValues(new Map([['VALUE', 'service']]), async () => {}), 'not-found');
  await store.add('service', value);
  assert.equal(state.rows.length, 2);
  assert.equal(state.calls.filter((call) => call.command === 'create_file').length, 1);
});

test('a real child receives the value only through its environment', async (t) => {
  const { store, state } = await setup(t);
  const value = randomBytes(37).toString('hex');
  await store.add('child', value);
  const args = ['-e', "process.exit(/^[a-f0-9]{74}$/.test(process.env.OXBELL_SYNTHETIC ?? '') ? 17 : 1)"];
  let output = '';
  const code = await store.withValues(new Map([['OXBELL_SYNTHETIC', 'child']]), async (env) => {
    assert.equal(env.OXBELL_SYNTHETIC === value, true);
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (chunk) => { output += chunk; });
      child.stderr.on('data', (chunk) => { output += chunk; });
      child.once('error', reject);
      child.once('close', resolve);
    });
  });
  assert.equal(code, 17);
  assert.equal(output === '', true);
  assert.equal(JSON.stringify([args, state]).includes(value), false);
});

for (const mode of ['missing', 'wrong', 'damaged']) {
  test(`${mode} key or ciphertext fails closed, including list/add/remove`, async (t) => {
    const { store, state, keyPath } = await setup(t);
    const value = randomBytes(30).toString('hex');
    await store.add('service', value);
    if (mode === 'missing') await unlink(keyPath);
    else if (mode === 'wrong') await writeFile(keyPath, randomBytes(32));
    else state.rows[1][1] = state.rows[1][1].slice(0, -4) + 'AAAA';
    const writes = state.calls.filter((call) => call.command === 'update_values').length;
    for (const operation of [() => store.list(), () => store.add('next', value), () => store.remove('service'),
      () => store.withValues(new Map([['VALUE', 'service']]), async () => assert.fail('must not run'))]) {
      await rejectsCode(operation(), mode === 'missing' ? 'missing-key' : 'decrypt-failed', value);
    }
    assert.equal(state.calls.filter((call) => call.command === 'update_values').length, writes);
  });
}

test('empty store retains a key check and never regenerates a missing key', async (t) => {
  const { store, keyPath } = await setup(t);
  await store.list();
  await writeFile(keyPath, randomBytes(32));
  await rejectsCode(store.list(), 'decrypt-failed');
  await unlink(keyPath);
  await rejectsCode(store.list(), 'missing-key');
});

test('raw Google and callback errors cannot disclose a value', async (t) => {
  const { store, state } = await setup(t);
  const value = randomBytes(30).toString('hex');
  await store.add('service', value);
  await rejectsCode(store.withValues(new Map([['VALUE', 'service']]), async () => { throw new Error(value); }), 'failed', value);
  state.failure = new Error(value);
  await rejectsCode(store.list(), 'failed', value);
});

test('shared or unreadable permissions refuse access before reading rows or creating a Sheet', async (t) => {
  for (const permissions of [[], [{ type: 'anyone', role: 'reader' }], [{ type: 'user', role: 'owner', emailAddress: 'other@example.com' }]]) {
    const { store, state } = await setup(t);
    state.permissions.F1 = permissions;
    await rejectsCode(store.list(), 'not-private');
    assert.equal(state.calls.some((call) => call.command === 'create_file' || call.command === 'get_values'), false);
  }
  const { store, state } = await setup(t);
  await store.list();
  state.permissions.S1 = [{ type: 'anyone', role: 'reader' }];
  await rejectsCode(store.list(), 'not-private');
});

test('duplicate Sheets, names, malformed rows and invalid input are refused', async (t) => {
  const { store, state } = await setup(t);
  const value = randomBytes(20).toString('hex');
  await store.add('service', value);
  await rejectsCode(store.add('service', value), 'exists', value);
  await rejectsCode(store.add('=formula', value), 'invalid-name', value);
  await rejectsCode(store.add('empty', ''), 'invalid-value');
  await rejectsCode(store.add('nul', String.fromCharCode(0)), 'invalid-value');
  await rejectsCode(store.add('huge', randomBytes(9000).toString('hex')), 'invalid-value');
  await rejectsCode(store.withValues(new Map([['BAD-NAME', 'service']]), async () => {}), 'invalid-env');
  state.sheets.push({ ...state.sheets[0], id: 'S2' });
  await rejectsCode(store.list(), 'duplicate-sheet');
  state.sheets.pop();
  state.rows.push([...state.rows[1]]);
  await rejectsCode(store.list(), 'invalid-store');
});

test('record context binds the name and Sheet identity', async (t) => {
  const { store, state } = await setup(t);
  await store.add('first', randomBytes(24).toString('hex'));
  state.rows[1][0] = 'second';
  await rejectsCode(store.list(), 'decrypt-failed');
  state.rows[1][0] = 'first';
  state.sheets[0].id = 'S2';
  await rejectsCode(store.list(), 'decrypt-failed');
});

test('key file type, permissions and lock fail closed', async (t) => {
  const { store, keyPath } = await setup(t);
  await store.list();
  await writeFile(`${keyPath}.lock`, '');
  await rejectsCode(store.list(), 'busy');
  await unlink(`${keyPath}.lock`);
  await writeFile(keyPath, randomBytes(16));
  await rejectsCode(store.list(), 'invalid-key');
  if (process.platform !== 'win32') {
    await chmod(keyPath, 0o644);
    await rejectsCode(store.list(), 'invalid-key');
    await unlink(keyPath);
    await symlink(join(keyPath, '..', 'missing'), keyPath);
    await rejectsCode(store.list(), 'invalid-key');
  }
});
