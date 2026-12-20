import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ArchiveError, checkPrivateGitHubRepository } from '../../dist/archive/github.js';
import { fakeGitHub } from './fake-github.mjs';

const refuses = (promise, code) => assert.rejects(promise, (error) => {
  assert.ok(error instanceof ArchiveError);
  assert.equal(error.code, code);
  assert.equal(error.message.includes('fixture-token'), false);
  assert.equal(error.message.includes('RAW_PRIVATE'), false);
  return true;
});

test('repository selection needs no Discussions category and reads only its selected repository', async (t) => {
  const fake = await fakeGitHub(t, { token: 'fixture-token-a' });
  fake.state.repositories[0].categories = [];
  const options = { ...fake.options };
  delete options.category;
  assert.deepEqual(await checkPrivateGitHubRepository(options), {
    id: 'fixture-repo-a', nameWithOwner: 'example-org/archive-a',
  });
  assert.deepEqual(fake.state.calls.map(({ operationName, variables }) => ({ operationName, variables })), [{
    operationName: 'GitHubRepository', variables: { owner: 'example-org', name: 'archive-a' },
  }]);
  assert.ok(fake.state.calls.every(({ query }) => !query.includes('discussion')));
  await refuses(checkPrivateGitHubRepository({ ...options, repository: 'archive-b' }), 'request');
  assert.equal(fake.state.repositories[1].discussions.length, 0);
});

test('public, internal and inconsistent privacy responses cannot be selected', async (t) => {
  const fake = await fakeGitHub(t);
  for (const privacy of [
    { isPrivate: false, visibility: 'PUBLIC' },
    { isPrivate: true, visibility: 'INTERNAL' },
    { isPrivate: false, visibility: 'PRIVATE' },
    { isPrivate: true, visibility: 'PUBLIC' },
  ]) {
    Object.assign(fake.state.repositories[0], privacy);
    await refuses(checkPrivateGitHubRepository(fake.options), 'not-private');
  }
  assert.ok(fake.state.calls.every(({ operationName }) => operationName === 'GitHubRepository'));
});

test('repository response must stay in the selected scope and have a valid identity', async (t) => {
  const fake = await fakeGitHub(t);
  fake.state.transform = (data) => { data.data.repository.nameWithOwner = 'example-org/archive-b'; };
  await refuses(checkPrivateGitHubRepository(fake.options), 'scope');
  fake.state.transform = (data) => { data.data.repository.id = ''; };
  await refuses(checkPrivateGitHubRepository(fake.options), 'response');
  fake.state.transform = (data) => { data.data.repository = null; };
  await refuses(checkPrivateGitHubRepository(fake.options), 'unavailable');
});

test('invalid repository settings stop before any request', async (t) => {
  const fake = await fakeGitHub(t);
  for (const invalid of [{ owner: '../other' }, { repository: 'a/b' }, { repository: '.' }, { repository: '..' }, { credentialName: 'literal token' }]) {
    await refuses(checkPrivateGitHubRepository({ ...fake.options, ...invalid }), 'invalid-input');
  }
  assert.equal(fake.state.calls.length, 0);
});

test('repository check retains bounded responses and masks server error text', async (t) => {
  const fake = await fakeGitHub(t);
  await refuses(checkPrivateGitHubRepository({ ...fake.options, limits: { maxResponseBytes: 10 } }), 'limit');
  fake.state.response = () => ({ status: 503, raw: 'RAW_PRIVATE fixture-token' });
  await refuses(checkPrivateGitHubRepository(fake.options), 'request');
});
