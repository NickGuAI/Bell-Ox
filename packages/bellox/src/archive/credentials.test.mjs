import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { ArchiveError, createArchive } from '../../dist/archive/index.js';
import { createCredentialStore } from '../../dist/credentials/store.js';
import { fakeCredentialsGoogle } from '../credentials/fake.mjs';
import { fakeGitHub } from './fake-github.mjs';

async function fixture(t) {
  const base = join(process.cwd(), '.credential-test-tmp');
  await mkdir(base, { recursive: true });
  const home = await mkdtemp(join(base, 'archive-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const google = fakeCredentialsGoogle();
  const credentials = createCredentialStore({ ...google, keyPath: join(home, 'credentials.key') });
  const github = await fakeGitHub(t);
  return { google, credentials, github, archive: createArchive({ ...github.options, credentials }) };
}

test('archive uses the named BellOx credential with real store checks and fake Google', async (t) => {
  const { google, credentials, github, archive } = await fixture(t);
  const token = 'fixture-token-broad';
  await credentials.add('archive-token', token);
  await credentials.add('unrelated-token', 'fixture-token-other');
  const previous = process.env.BELLOX_ARCHIVE_TOKEN;
  assert.deepEqual(await archive.search('fixture'), { items: [], complete: true });
  assert.ok(github.state.calls.length > 0);
  assert.ok(github.state.calls.every((call) => call.access === 'broad'));
  assert.equal(process.env.BELLOX_ARCHIVE_TOKEN, previous);
  assert.equal(JSON.stringify(google.state).includes(token), false);
  assert.equal(JSON.stringify(github.state.calls).includes(token), false);
  assert.deepEqual(await credentials.list(), ['archive-token', 'unrelated-token']);
});

test('safe archive errors survive the real credential callback and release its lock', async (t) => {
  const { credentials, github, archive } = await fixture(t);
  await credentials.add('archive-token', 'fixture-token-broad');
  github.state.repositories[0].visibility = 'INTERNAL';
  await assert.rejects(archive.search('fixture'), (error) => error instanceof ArchiveError && error.code === 'not-private');
  github.state.repositories[0].visibility = 'PRIVATE';
  github.state.response = () => ({ raw: '{"errors":[{"message":"fixture-private-error-and-token"}],"data":{}}' });
  await assert.rejects(archive.search('fixture'), (error) => {
    assert.ok(error instanceof ArchiveError);
    assert.equal(error.code, 'request');
    assert.equal(String(error.stack).includes('fixture-private-error-and-token'), false);
    return true;
  });
  github.state.response = undefined;
  assert.deepEqual(await archive.search('fixture'), { items: [], complete: true });
  assert.deepEqual(await credentials.list(), ['archive-token']);
});

test('missing credential or shared credential store stops before GitHub access', async (t) => {
  const { google, credentials, github, archive } = await fixture(t);
  await credentials.add('other-token', 'fixture-token-other');
  await assert.rejects(archive.search('fixture'), { code: 'credential-unavailable' });
  assert.equal(github.state.calls.length, 0);
  await credentials.add('archive-token', 'fixture-token-broad');
  google.state.permissions.F1 = [
    { type: 'user', role: 'owner', emailAddress: 'owner@example.com' },
    { type: 'user', role: 'reader', emailAddress: 'reader@example.com' },
  ];
  await assert.rejects(archive.search('fixture'), { code: 'credential-unavailable' });
  assert.equal(github.state.calls.length, 0);
});

test('foreign references fail before even opening the credential store', async (t) => {
  const github = await fakeGitHub(t);
  let lookups = 0;
  const credentials = { async withValues() { lookups++; throw new Error('fixture-private-store-error'); } };
  const archive = createArchive({ ...github.options, credentials });
  const foreign = 'https://github.com/example-org/archive-b/discussions/1';
  for (const operation of [
    () => archive.show(foreign),
    () => archive.answer(foreign, {}),
    () => archive.accept(foreign, 'fixture-comment-b', { verified: true, verifier: 'fixture-agent', check: 'fixture check' }),
  ]) await assert.rejects(operation(), { code: 'scope' });
  assert.equal(lookups, 0);
  assert.equal(github.state.calls.length, 0);
});

test('a credential lookup that finishes after the deadline cannot start an HTTP request', async (t) => {
  const github = await fakeGitHub(t);
  let cleaned = false;
  const credentials = { async withValues(mapping, use) {
    assert.deepEqual([...mapping], [['BELLOX_ARCHIVE_TOKEN', 'archive-token']]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    try { return await use({ BELLOX_ARCHIVE_TOKEN: 'fixture-token-broad' }); }
    finally { cleaned = true; }
  } };
  const archive = createArchive({ ...github.options, credentials, limits: { timeoutMs: 5 } });
  await assert.rejects(archive.search('fixture'), { code: 'timeout' });
  assert.equal(cleaned, true);
  assert.equal(github.state.calls.length, 0);
});
