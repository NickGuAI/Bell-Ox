import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { createPublicLookup, PublicLookupError } from '../../dist/archive/public.js';
import { fakePublic } from './fake-public.mjs';

const rejects = (promise, code) => assert.rejects(promise, (error) => {
  assert.equal(error.code, code);
  assert.equal(/FIXTURE_PRIVATE|FIXTURE_INTERNAL|fixture-public-read-token/.test(error.stack), false);
  return true;
});

test('public search sends one fixed read query, returns public citations, and has no write methods', async (t) => {
  const fake = await fakePublic(t);
  const lookup = createPublicLookup(fake.options);
  assert.deepEqual(Object.keys(lookup), ['search']);
  assert.equal(Object.isFrozen(lookup), true);
  for (const name of ['ask', 'answer', 'accept', 'show', 'request', 'mutate']) assert.equal(lookup[name], undefined);
  const before = JSON.stringify(fake.state.rows);
  const result = await lookup.search('  Discussion   Pagination  ');
  assert.equal(result.complete, true);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].url, 'https://github.com/example-org/public-guide/discussions/1');
  assert.equal(result.items[0].repository, 'example-org/public-guide');
  assert.equal(result.items[0].reusable, undefined);
  assert.equal(JSON.stringify(result).includes('FIXTURE_PRIVATE'), false);
  assert.equal(fake.state.calls[0].variables.query, 'is:public discussion pagination');
  assert.equal(fake.state.credentialCalls, 1);
  assert.equal(JSON.stringify(fake.state.rows), before);
});

test('sensitive queries cause zero credential and transport calls with no redacted retry', async (t) => {
  const fake = await fakePublic(t);
  const lookup = createPublicLookup(fake.options);
  const sensitive = [
    'owner@example.com', 'noreply@example.com', '/home/example-user/document', '/Users/example-user/file',
    'C:\\Users\\example-user\\file', '~/example-file', '$HOME/example-file',
    'ghp_' + 'x'.repeat(36), 'sk-' + 'x'.repeat(40), '00000000-0000-0000-0000-000000000000',
    'AKIA' + 'A'.repeat(16), 'ASIA' + 'A'.repeat(16),
    'session fixture-id', 'customer id 123', 'document abc123def456', 'FIXTURE COMPANY',
    'sessionid abcd', 'documentid abcd', 'customerid 1234', 'clientsecret fixturevalue',
    'employeeid 1234', 'companyid abcd', 'documentguid abcd', 'sessionuuid abcd',
    'owner%40example.com', 'is:private', 'safe OR private', 'safe\u200bquery',
  ];
  for (const query of sensitive) await rejects(lookup.search(query), 'refused');
  assert.equal(fake.state.credentialCalls, 0);
  assert.equal(fake.state.calls.length, 0);
});

test('private archive configuration is refused without reading its credential values', async (t) => {
  const fake = await fakePublic(t);
  let reads = 0;
  const privateOptions = { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token',
    get credentials() { reads++; throw new Error('FIXTURE_PRIVATE'); } };
  // Unknown keys must be rejected before credential getters.
  assert.throws(() => createPublicLookup(privateOptions), { code: 'invalid-config' });
  assert.throws(() => createPublicLookup({ ...fake.options, token: 'fixture-private-token' }), { code: 'invalid-config' });
  assert.throws(() => createPublicLookup({ privateTerms: [], publicCredential: { withValues() { reads++; } } }), { code: 'invalid-config' });
  assert.equal(reads, 0);
  assert.equal(fake.state.calls.length, 0);
});

test('ambient GitHub and archive tokens are not read or used as a fallback', () => {
  const moduleUrl = new URL('../../dist/archive/public.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { createPublicLookup } from ${JSON.stringify(moduleUrl)};
    let reads = 0;
    process.env = new Proxy({}, { get() { reads++; throw new Error('FIXTURE_PRIVATE'); } });
    const client = createPublicLookup({ privateTerms: [], publicCredential: { async withToken() { throw new Error('unavailable'); } } });
    await assert.rejects(client.search('discussion pagination'), { code: 'credential-unavailable' });
    assert.equal(reads, 0);
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', timeout: 10000,
    env: { ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
      GITHUB_TOKEN: 'fixture-private-token', GH_TOKEN: 'fixture-private-token', BELLOX_ARCHIVE_TOKEN: 'fixture-private-token' },
  });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
});

test('private/internal nodes, foreign URLs and malformed responses never expose result text', async (t) => {
  const fake = await fakePublic(t);
  const changes = [
    ['scope', (data) => { data.data.search.nodes = [fake.state.rows[1]]; }],
    ['scope', (data) => { data.data.search.nodes = [fake.state.rows[2]]; }],
    ['scope', (data) => { data.data.search.nodes[0].repository.isPrivate = true; }],
    ['scope', (data) => { data.data.search.nodes[0].repository.visibility = 'INTERNAL'; }],
    ['scope', (data) => { data.data.search.nodes[0].url = 'https://example.com/FIXTURE_PRIVATE'; }],
    ['scope', (data) => { data.data.search.nodes[0].url = 'https://github.com/example-org/other/discussions/1'; }],
    ['response', (data) => { data.data.search.nodes = [null]; }],
    ['response', (data) => { data.data.search.pageInfo = null; }],
    ['response', (data) => { data.data.search.discussionCount = -1; }],
  ];
  for (const [code, change] of changes) {
    fake.state.transform = change;
    await rejects(createPublicLookup(fake.options).search('discussion'), code);
  }
});

test('pagination is bounded and incomplete results never become a confirmed miss', async (t) => {
  const fake = await fakePublic(t);
  fake.add(); fake.add();
  const full = await createPublicLookup({ ...fake.options, limits: { pageSize: 1 } }).search('discussion');
  assert.equal(full.items.length, 3); assert.equal(full.complete, true);
  const limited = await createPublicLookup({ ...fake.options, limits: { pageSize: 1, maxPages: 1 } }).search('discussion');
  assert.equal(limited.items.length, 1); assert.equal(limited.complete, false);
  fake.state.transform = (data) => { data.data.search.discussionCount = 1001; data.data.search.pageInfo.hasNextPage = false; };
  assert.equal((await createPublicLookup(fake.options).search('discussion')).complete, false);
  fake.state.transform = (data) => { data.data.search.pageInfo = { hasNextPage: true, endCursor: 'fixture-page-0' }; };
  await rejects(createPublicLookup({ ...fake.options, limits: { pageSize: 1 } }).search('discussion'), 'response');
});

test('HTTP, GraphQL, redirect, size and deadline failures are safe and never retried', async (t) => {
  const fake = await fakePublic(t);
  for (const response of [
    { status: 401, raw: 'FIXTURE_PRIVATE' }, { status: 403 }, { status: 429 }, { status: 500 },
    { raw: '{"data":{},"errors":[{"message":"FIXTURE_PRIVATE"}]}' }, { raw: 'FIXTURE_PRIVATE' },
    { status: 302, headers: { location: 'https://example.com/never-requested' } },
  ]) {
    const count = fake.state.calls.length;
    fake.state.response = () => response;
    await rejects(createPublicLookup(fake.options).search('discussion'), 'request');
    assert.equal(fake.state.calls.length, count + 1);
  }
  fake.state.response = undefined;
  await rejects(createPublicLookup({ ...fake.options, limits: { maxResponseBytes: 100 } }).search('discussion'), 'limit');
  fake.state.response = () => ({ delayMs: 200 });
  await rejects(createPublicLookup({ ...fake.options, limits: { timeoutMs: 30 } }).search('discussion'), 'timeout');
});

test('invalid configuration fails locally; public credential failures remain private', async (t) => {
  const fake = await fakePublic(t);
  for (const limits of [{ pageSize: 0 }, { maxPages: 1000 }, { timeoutMs: Infinity }, { maxResponseBytes: -1 }, { other: 1 }]) {
    assert.throws(() => createPublicLookup({ ...fake.options, limits }), { code: 'invalid-config' });
  }
  const publicCredential = { async withToken() { throw new Error('FIXTURE_PRIVATE'); } };
  await rejects(createPublicLookup({ ...fake.options, publicCredential }).search('discussion'), 'credential-unavailable');
  assert.equal(fake.state.calls.length, 0);
  assert.throws(() => createPublicLookup({ ...fake.options, fetch: 1 }), PublicLookupError);
});
