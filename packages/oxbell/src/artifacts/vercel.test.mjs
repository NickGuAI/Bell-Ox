import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { MIN_VERCEL_VERSION, compareVersions, ensureVercel, findVercel, runVercel } from '../../dist/artifacts/index.js';
import { createFakeVercel } from './fake-vercel.mjs';

const cleanups = [];
after(() => cleanups.forEach((cleanup) => cleanup()));

function folder() {
  const directory = mkdtempSync(join(tmpdir(), 'oxbell-artifacts-test-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function fakeVercel(settings) {
  const vercel = createFakeVercel(settings);
  cleanups.push(vercel.cleanup);
  return vercel;
}

test('vercel missing: says how to install it and sign in', async () => {
  await assert.rejects(ensureVercel({ PATH: folder() }), (error) => {
    assert.equal(error.name, 'VercelError');
    assert.equal(error.code, 'missing');
    assert.equal(
      error.message,
      'The Vercel CLI (`vercel`) is not installed or not on PATH. Install it with `npm install -g vercel@latest`, then sign in with `vercel login`.',
    );
    return true;
  });
});

test('vercel too old for comments: names both versions; vercel is only asked for its version', async () => {
  const vercel = fakeVercel({ version: '64.6.9' });
  await assert.rejects(ensureVercel(vercel.env), (error) => {
    assert.equal(error.code, 'too-old');
    assert.equal(
      error.message,
      `Vercel CLI 64.6.9 is too old: OxBell needs ${MIN_VERCEL_VERSION} or later for \`vercel comments\`. Update it with \`npm install -g vercel@latest\`.`,
    );
    return true;
  });
  assert.deepEqual(vercel.calls(), [['--version']]);
});

test('vercel not signed in: says to run vercel login, and keeps what vercel said', async () => {
  const vercel = fakeVercel({ signedIn: false });
  await assert.rejects(ensureVercel(vercel.env), (error) => {
    assert.equal(error.code, 'not-signed-in');
    assert.equal(error.message, 'The Vercel CLI is not signed in. Run `vercel login`, then try again.');
    assert.match(error.detail, /No existing credentials found/);
    return true;
  });
  assert.deepEqual(vercel.calls(), [['--version'], ['whoami']]);
});

test('a whoami failure that is not about sign-in is reported as a failure, with its reason', async () => {
  const vercel = fakeVercel({ whoamiFailure: 'getaddrinfo ENOTFOUND api.vercel.com' });
  await assert.rejects(ensureVercel(vercel.env), (error) => {
    assert.equal(error.code, 'failed');
    assert.match(error.message, /getaddrinfo ENOTFOUND/);
    return true;
  });
});

test('a recent, signed-in vercel is ready, and project variables never reach it', async () => {
  const vercel = fakeVercel({ version: MIN_VERCEL_VERSION });
  const ready = await ensureVercel({ ...vercel.env, VERCEL_PROJECT_ID: 'prj_fixture', VERCEL_ORG_ID: 'team_fixture' });
  assert.equal(ready.version, MIN_VERCEL_VERSION);
  assert.equal(ready.path, findVercel(vercel.env));
  assert.equal(ready.env.NO_COLOR, '1');
  assert.deepEqual(vercel.calls(), [['--version'], ['whoami']]);
  assert.deepEqual(vercel.state().calls.map((call) => call.vercelVariables), [[], []]);
});

test('the PATH lookup skips relative entries and folders without vercel', () => {
  const vercel = fakeVercel();
  const found = findVercel({ ...vercel.env, PATH: ['relative-bin', folder(), vercel.bin].join(delimiter) });
  assert.equal(dirname(found), vercel.bin);
  assert.match(basename(found), /^vercel(\.cmd)?$/i);
  assert.equal(findVercel({ ...vercel.env, PATH: 'relative-bin' }), undefined);
  assert.equal(findVercel({}), undefined);
});

test('on Windows, an argument that cmd.exe could misread is refused before anything runs', { skip: process.platform !== 'win32' }, async () => {
  const vercel = fakeVercel();
  const ready = await ensureVercel(vercel.env);
  await assert.rejects(runVercel(ready, ['comments', 'inspect', 'thread&exit']), { name: 'VercelError', code: 'failed' });
  assert.equal(vercel.calls().length, 2);
});

test('versions compare by number, not as text', () => {
  assert.ok(compareVersions('64.10.0', MIN_VERCEL_VERSION) > 0);
  assert.ok(compareVersions('64.6.9', MIN_VERCEL_VERSION) < 0);
  assert.equal(compareVersions(MIN_VERCEL_VERSION, MIN_VERCEL_VERSION), 0);
});
