import assert from 'node:assert/strict';
import { mkdtemp, realpath, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { ARCHIVE_HELP, handleArchiveCommand } from '../../dist/archive/command.js';
import { createCredentialStore } from '../../dist/credentials/store.js';
import { fileStore } from '../../dist/google/managedFolder.js';
import { fakeCredentialsGoogle } from '../credentials/fake.mjs';
import { fakeGitHub } from './fake-github.mjs';
import { fakePublic } from './fake-public.mjs';

const settings = { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token', googleAccount: 'owner@example.com' };
const publicSettings = { credentialName: 'public-read-token', privateTerms: ['fixture company'] };
const question = { title: 'Fixture sum', question: 'What is 2 plus 3?', constraints: 'Use fixture values only.', evidenceRequired: 'Repeat the addition.' };
const answer = { conclusion: '5', evidence: ['Fixture operands: 2 and 3.'], check: '2 + 3 === 5', applicability: 'These fixture operands.', limits: 'No claim about other inputs.' };
const verification = { verified: true, verifier: 'fixture-agent', check: 'I repeated 2 + 3 and got 5.' };
const stdin = (value) => Readable.from([typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)]);
const writeCalls = (fake) => fake.state.calls.filter((call) => ['ArchiveAsk', 'ArchiveAnswer', 'ArchiveAccept'].includes(call.operationName));

async function homeFor(t, config = settings) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'bellox-archive-command-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  if (config !== null) await writeFile(join(home, 'archive.json'), JSON.stringify(config));
  return home;
}
async function run(args, io = {}) {
  const out = [], errors = [];
  const code = await handleArchiveCommand(args, { ...io, print: (value) => out.push(value), error: (value) => errors.push(value) });
  return { code, out, errors, data: args.includes('--json') && out.length === 1 ? JSON.parse(out[0]) : undefined };
}
function failure(result, expected, exit = 1) {
  assert.equal(result.code, exit);
  assert.deepEqual(Object.keys(result.data).sort(), ['code', 'error']);
  assert.equal(result.data.code, expected);
  assert.equal(result.errors.length, 0);
  for (const marker of ['RAW_PRIVATE_ERROR', 'fixture-token', 'FIXTURE_PRIVATE', 'SECRET_LITERAL']) {
    assert.equal(JSON.stringify(result).includes(marker), false);
  }
}

test('bare, top-level and per-command help do not inspect configuration, input or credentials', async () => {
  for (const args of [[], ['help'], ['--help'], ['-h'], ['--json'], ...['search', 'show', 'ask', 'page', 'answer', 'accept', 'public'].map((action) => [action, '--help', '--json'])]) {
    const out = [];
    const io = { print: (text) => out.push(text), error: () => assert.fail('unexpected stderr') };
    for (const key of ['home', 'env', 'credentials', 'gwscli', 'folderStore', 'stdin', 'fetch']) {
      Object.defineProperty(io, key, { get() { return assert.fail(`help inspected ${key}`); } });
    }
    assert.equal(await handleArchiveCommand(args, io), 0);
    assert.deepEqual(out, [args.includes('--json') ? JSON.stringify({ help: ARCHIVE_HELP }) : ARCHIVE_HELP]);
  }
});

test('usage errors, duplicates, unknown options and unexpected arguments stop before I/O', async () => {
  const cases = [
    ['unknown'], ['search'], ['search', 'one', 'two'], ['show'], ['show', '1', '2'],
    ['ask'], ['ask', 'extra', '--file', '-'], ['answer', '1'], ['accept', '1', 'comment'], ['public'],
    ['search', 'safe', '--public'], ['public', 'safe', '--file', '-'], ['search', 'safe', '--repo', 'other/repo'],
    ['search', 'safe', '--json', '--json'], ['answer', '1', '--file', '-', '--file', '-'],
    ['search', 'safe', '--help'], ['ask', '--help', '--file', '-'], ['help', 'extra'],
    ['--help', '-h'], ['search', '--', 'safe'], ['public', '  '],
    ['show', '0'], ['show', '01'], ['show', '2147483648'], ['show', 'https://example.com/private'],
    ['answer', '0', '--file', '-'], ['answer', 'not-a-discussion', '--file', '-'],
    ['accept', '1', 'comment/private', '--file', '-'], ['accept', '0', 'fixture-comment', '--file', '-'],
  ];
  for (const args of cases) {
    let reads = 0;
    const out = [];
    const io = { print: (text) => out.push(text), error: () => assert.fail('unexpected stderr') };
    for (const key of ['home', 'env', 'stdin', 'credentials', 'gwscli', 'fetch']) Object.defineProperty(io, key, { get() { reads++; throw new Error('RAW_PRIVATE_ERROR'); } });
    assert.equal(await handleArchiveCommand([...args, '--json'], io), 2, args.join(' '));
    assert.equal(JSON.parse(out[0]).code, 'usage');
    assert.equal(reads, 0);
    assert.equal(out.length, 1);
  }
});

test('missing configuration or required settings are setup-required without external access', async (t) => {
  const home = await homeFor(t, null);
  const args = [
    ['search', 'fixture'], ['show', '1'], ['ask', '--file', '-'], ['answer', '1', '--file', '-'],
    ['accept', '1', 'fixture-comment', '--file', '-'], ['public', 'discussion'],
  ];
  const payloads = [undefined, undefined, question, answer, verification, undefined];
  for (const [index, argv] of args.entries()) {
    failure(await run([...argv, '--json'], { home, stdin: stdin(payloads[index] ?? ''), credentials: { withValues: () => assert.fail('credential access') } }), 'setup-required');
  }
  assert.deepEqual(await readdir(home), []);
  for (const field of Object.keys(settings)) {
    await writeFile(join(home, 'archive.json'), JSON.stringify({ ...settings, [field]: '' }));
    failure(await run(['search', 'fixture', '--json'], { home }), 'setup-required');
  }
  await writeFile(join(home, 'archive.json'), JSON.stringify(settings));
  failure(await run(['public', 'discussion', '--json'], { home }), 'setup-required');
});

test('default setup loads BELLOX_HOME_DIR but missing local key never opens Google', async (t) => {
  const home = await homeFor(t);
  const out = [];
  const io = { env: { BELLOX_HOME_DIR: home, GH_TOKEN: 'SECRET_LITERAL', GITHUB_TOKEN: 'SECRET_LITERAL' }, print: (value) => out.push(value) };
  Object.defineProperty(io, 'gwscli', { get() { return assert.fail('Google adapter touched before local key preflight'); } });
  assert.equal(await handleArchiveCommand(['search', 'fixture', '--json'], io), 1);
  assert.equal(JSON.parse(out[0]).code, 'setup-required');
  assert.deepEqual(await readdir(home), ['archive.json']);
});

test('configuration rejects unsafe, malformed, oversized or unknown fields locally', async (t) => {
  const home = await homeFor(t);
  const invalid = [
    { ...settings, token: 'SECRET_LITERAL' }, { ...settings, endpoint: 'https://example.com' },
    { ...settings, repository: 'other/repo' }, { ...settings, owner: 1 }, { ...settings, googleAccount: 'invalid' },
    { ...settings, category: 'Q&A\nprivate' }, { ...settings, public: { ...publicSettings, token: 'SECRET_LITERAL' } },
    { ...settings, public: { ...publicSettings, credentialName: 'ARCHIVE-TOKEN' } },
    { ...settings, public: { credentialName: 'public-read-token' } },
    { ...settings, public: { ...publicSettings, privateTerms: [null] } },
    [], null,
  ];
  for (const config of invalid) {
    await writeFile(join(home, 'archive.json'), JSON.stringify(config));
    failure(await run(['search', 'fixture', '--json'], { home }), 'invalid-config');
  }
  for (const raw of ['{"SECRET_LITERAL":', ' '.repeat(32769), Buffer.from([0xff])]) {
    await writeFile(join(home, 'archive.json'), raw);
    failure(await run(['search', 'fixture', '--json'], { home }), 'invalid-config');
  }
});

test('JSON input has strict fields and explicit verification, and fails before credentials or writes', async (t) => {
  const home = await homeFor(t);
  const fake = await fakeGitHub(t);
  let credentials = 0;
  const io = { home, fetch: fake.fetch, credentials: { withValues() { credentials++; assert.fail('credential access'); } } };
  const cases = [
    ['ask', [], { ...question, repository: 'archive-b' }], ['ask', [], { ...question, title: '' }],
    ['answer', ['1'], { ...answer, owner: 'other' }], ['answer', ['1'], { ...answer, evidence: [] }],
    ['answer', ['1'], { ...answer, conclusion: 'x'.repeat(16001) }], ['answer', ['1'], { ...answer, evidence: [''] }],
    ['accept', ['1', 'fixture-comment'], { verifier: 'fixture-agent', check: 'checked' }],
    ['accept', ['1', 'fixture-comment'], { ...verification, verified: false }],
    ['accept', ['1', 'fixture-comment'], { ...verification, repository: 'archive-b' }],
  ];
  for (const [action, args, input] of cases) failure(await run([action, ...args, '--file', '-', '--json'], { ...io, stdin: stdin(input) }), 'input');
  for (const raw of ['{"SECRET_LITERAL":', ' '.repeat(131073), '[]', 'null', Buffer.from([0xff])]) {
    failure(await run(['ask', '--file', '-', '--json'], { ...io, stdin: stdin(raw) }), 'input');
  }
  const path = join(home, 'payload.json');
  for (const raw of ['{"SECRET_LITERAL":', ' '.repeat(131073), Buffer.from([0xff])]) {
    await writeFile(path, raw);
    failure(await run(['ask', '--file', path, '--json'], io), 'input');
  }
  failure(await run(['ask', '--file', home, '--json'], io), 'input');
  failure(await run(['ask', '--file', join(home, 'missing-SECRET_LITERAL'), '--json'], io), 'input');
  assert.equal(credentials, 0);
  assert.equal(fake.state.calls.length, 0);
});

test('all private commands use the real archive lifecycle and deterministic JSON results', async (t) => {
  const home = await homeFor(t);
  const fake = await fakeGitHub(t);
  const io = { home, credentials: fake.credentials, fetch: fake.fetch };
  const questionFile = join(home, 'question.json');
  await writeFile(questionFile, JSON.stringify(question));
  const search = await run(['search', 'fixture sum', '--json'], io);
  assert.equal(search.code, 0);
  assert.deepEqual(search.data, { items: [], complete: true });
  const asked = await run(['ask', '--file', questionFile, '--json'], io);
  assert.equal(asked.code, 0);
  assert.equal(asked.data.number, 1);
  assert.equal(asked.data.reusable, false);
  const proposed = await run(['answer', '1', '--file', '-', '--json'], { ...io, stdin: stdin(answer) });
  assert.equal(proposed.code, 0);
  assert.equal(proposed.data.isAnswer, false);
  assert.deepEqual(proposed.data.evidence, answer);
  const shown = await run(['show', asked.data.url, '--json'], io);
  assert.equal(shown.code, 0);
  assert.equal(shown.data.reusable, false);
  assert.equal(shown.data.comments.length, 1);
  const accepted = await run(['accept', '1', proposed.data.id, '--file', '-', '--json'], { ...io, stdin: stdin(verification) });
  assert.equal(accepted.code, 0);
  assert.equal(accepted.data.reusable, true);
  assert.equal(accepted.data.answer.id, proposed.data.id);
  assert.deepEqual(accepted.data.answer.evidence, answer);
  const later = await run(['search', 'fixture sum', '--json'], io);
  assert.equal(later.data.items[0].reusable, true);
  assert.equal(later.data.complete, true);
  assert.deepEqual(writeCalls(fake).map((call) => call.operationName), ['ArchiveAsk', 'ArchiveAnswer', 'ArchiveAccept']);
  const acceptedIndex = fake.state.calls.findIndex((call) => call.operationName === 'ArchiveAccept');
  assert.ok(fake.state.calls.slice(acceptedIndex + 1).some((call) => call.operationName === 'ArchiveShow'));
  assert.equal(JSON.stringify(later).includes('fixture-token'), false);
});

test('text output includes citations, answer state, evidence and incomplete-search status', async (t) => {
  const home = await homeFor(t);
  const fake = await fakeGitHub(t);
  const io = { home, credentials: fake.credentials, fetch: fake.fetch };
  const asked = await run(['ask', '--file', '-'], { ...io, stdin: stdin(question) });
  assert.equal(asked.code, 0);
  assert.match(asked.out[0], /https:\/\/github.com\/example-org\/archive-a\/discussions\/1/);
  assert.match(asked.out[0], /Reusable: no/);
  const proposed = await run(['answer', '1', '--file', '-'], { ...io, stdin: stdin(answer) });
  assert.match(proposed.out[0], /Proposed answer:/);
  assert.match(proposed.out[0], /"conclusion": "5"/);
  const id = fake.state.repositories[0].discussions[0].comments[0].id;
  const accepted = await run(['accept', '1', id, '--file', '-'], { ...io, stdin: stdin(verification) });
  assert.match(accepted.out[0], /Accepted answer:/);
  assert.match(accepted.out[0], /Reusable: yes/);
  const shown = await run(['show', '1'], io);
  assert.match(shown.out[0], /#discussioncomment-/);
  fake.state.transform = (data, request) => { if (request.operationName === 'ArchiveSearch') data.data.search.discussionCount = 1001; };
  const partial = await run(['search', 'fixture'], io);
  assert.match(partial.out[0], /Complete: no; results are partial/);
  assert.match(partial.out[0], /Accepted answer:/);
});

test('scope errors and invalid search syntax stop before credential use', async (t) => {
  const home = await homeFor(t);
  let accesses = 0;
  const io = { home, credentials: { withValues() { accesses++; throw new Error('RAW_PRIVATE_ERROR'); } } };
  for (const query of ['repo:other/repo', 'foo OR bar']) failure(await run(['search', query, '--json'], io), 'invalid-input');
  for (const ref of ['https://github.com/example-org/archive-b/discussions/1']) {
    failure(await run(['show', ref, '--json'], io), 'scope');
    failure(await run(['answer', ref, '--file', '-', '--json'], { ...io, stdin: stdin(answer) }), 'scope');
    failure(await run(['accept', ref, 'fixture-comment', '--file', '-', '--json'], { ...io, stdin: stdin(verification) }), 'scope');
  }
  for (const ref of ['0', '01', '2147483648']) failure(await run(['show', ref, '--json'], io), 'usage', 2);
  assert.equal(accesses, 0);
});

test('accept does not silently accept an unstructured comment', async (t) => {
  const home = await homeFor(t);
  const fake = await fakeGitHub(t);
  const discussion = fake.seed(fake.state.repositories[0]);
  const comment = fake.addComment(discussion);
  failure(await run(['accept', '1', comment.id, '--file', '-', '--json'], {
    home, credentials: fake.credentials, fetch: fake.fetch, stdin: stdin(verification),
  }), 'evidence');
  assert.equal(writeCalls(fake).length, 0);
  assert.equal(discussion.answerId, null);
});

test('raw credential and GitHub failures are not exposed in JSON or text', async (t) => {
  const home = await homeFor(t);
  const credentials = { async withValues() { throw new Error('RAW_PRIVATE_ERROR SECRET_LITERAL'); } };
  failure(await run(['search', 'fixture', '--json'], { home, credentials }), 'credential-unavailable');
  const plain = await run(['search', 'fixture'], { home, credentials });
  assert.equal(plain.code, 1);
  assert.deepEqual(plain.out, []);
  assert.equal(plain.errors.length, 1);
  assert.doesNotMatch(plain.errors[0], /RAW_PRIVATE_ERROR|SECRET_LITERAL/);
  const fake = await fakeGitHub(t);
  fake.state.response = () => ({ raw: '{"errors":[{"message":"RAW_PRIVATE_ERROR SECRET_LITERAL"}]}' });
  failure(await run(['search', 'fixture', '--json'], { home, credentials: fake.credentials, fetch: fake.fetch }), 'request');
  assert.equal(fake.state.calls.length, 1);
});

test('real Google credential store wiring uses the shared folder path and selected named credential', async (t) => {
  const home = await homeFor(t);
  const google = fakeCredentialsGoogle();
  const folderStore = fileStore(join(home, 'google', 'drive-folder.json'));
  const store = createCredentialStore({ gwscli: google.gwscli, folderStore, keyPath: join(home, 'credentials.key') });
  await store.add('archive-token', 'fixture-token-broad');
  await store.add('unrelated-token', 'fixture-unrelated');
  const fake = await fakeGitHub(t);
  const result = await run(['search', 'fixture', '--json'], { home, gwscli: google.gwscli, fetch: fake.fetch });
  assert.equal(result.code, 0);
  assert.deepEqual(result.data, { items: [], complete: true });
  assert.ok(fake.state.calls.length > 0);
  assert.ok(fake.state.calls.every((call) => call.access === 'broad'));
  assert.equal(JSON.parse(await readFile(join(home, 'google', 'drive-folder.json'), 'utf8')).id, 'F1');
  assert.equal(JSON.stringify(google.state).includes('fixture-token-broad'), false);
  const before = fake.state.calls.length;
  await writeFile(join(home, 'archive.json'), JSON.stringify({ ...settings, credentialName: 'missing-token' }));
  failure(await run(['search', 'fixture', '--json'], { home, gwscli: google.gwscli, fetch: fake.fetch }), 'setup-required');
  assert.equal(fake.state.calls.length, before);
  assert.deepEqual(await store.list(), ['archive-token', 'unrelated-token']);
});

test('public-only setup uses a narrow separate named credential and only the read-only public client', async (t) => {
  const home = await homeFor(t, { googleAccount: settings.googleAccount, public: publicSettings });
  const fake = await fakePublic(t);
  const names = [];
  const credentials = { async withValues(mapping, use) {
    assert.deepEqual([...mapping], [['BELLOX_PUBLIC_ARCHIVE_TOKEN', 'public-read-token']]);
    names.push(...mapping.values());
    return use({ BELLOX_PUBLIC_ARCHIVE_TOKEN: 'fixture-public-read-token' });
  } };
  const io = { home, credentials, fetch: fake.fetch, env: { GH_TOKEN: 'SECRET_LITERAL', GITHUB_TOKEN: 'SECRET_LITERAL', BELLOX_ARCHIVE_TOKEN: 'SECRET_LITERAL' } };
  const found = await run(['public', 'Discussion pagination', '--json'], io);
  assert.equal(found.code, 0);
  assert.equal(found.data.items.length, 1);
  assert.equal(found.data.complete, true);
  assert.equal(found.data.items[0].repository, 'example-org/public-guide');
  assert.deepEqual(names, ['public-read-token']);
  assert.equal(fake.state.calls[0].operationName, 'PublicArchiveSearch');
  assert.equal(fake.state.calls[0].variables.query, 'is:public discussion pagination');
  const text = await run(['public', 'discussion'], io);
  assert.match(text.out[0], /https:\/\/github.com\/example-org\/public-guide\/discussions\/1/);
  assert.match(text.out[0], /Complete: yes/);
  assert.doesNotMatch(JSON.stringify(found), /FIXTURE_PRIVATE|SECRET_LITERAL/);
});

test('public guard refuses sensitive queries before Google adapter, credential or HTTP access', async (t) => {
  const home = await homeFor(t, { ...settings, public: publicSettings });
  const fake = await fakePublic(t);
  for (const query of ['fixture company', 'owner@example.com', 'token abc', 'repo:private/repo', 'session abc', 'safe OR private']) {
    const out = [];
    const io = { home, print: (value) => out.push(value), fetch: fake.fetch };
    for (const key of ['credentials', 'gwscli', 'folderStore']) Object.defineProperty(io, key, { get() { return assert.fail(`public guard touched ${key}`); } });
    assert.equal(await handleArchiveCommand(['public', query, '--json'], io), 1);
    assert.equal(JSON.parse(out[0]).code, 'refused');
    assert.equal(out.length, 1);
    assert.doesNotMatch(out[0], /fixture company|owner@example.com|token abc/);
  }
  assert.equal(fake.state.calls.length, 0);
  assert.deepEqual(await readdir(home), ['archive.json']);
});

test('public credential selection works through the real Google store and never falls back to the private token', async (t) => {
  const home = await homeFor(t, { ...settings, public: publicSettings });
  const google = fakeCredentialsGoogle();
  const store = createCredentialStore({ ...google, keyPath: join(home, 'credentials.key') });
  await store.add('archive-token', 'fixture-token-broad');
  const fake = await fakePublic(t);
  const io = { home, gwscli: google.gwscli, folderStore: google.folderStore, fetch: fake.fetch };
  failure(await run(['public', 'discussion', '--json'], io), 'setup-required');
  assert.equal(fake.state.calls.length, 0);
  await store.add('public-read-token', 'fixture-public-read-token');
  const result = await run(['public', 'discussion', '--json'], io);
  assert.equal(result.code, 0);
  assert.equal(fake.state.calls.length, 1);
  assert.equal(JSON.stringify(google.state).includes('fixture-public-read-token'), false);
  assert.deepEqual(await store.list(), ['archive-token', 'public-read-token']);
});

test('label search and listing use the pinned client; optional memory opt-in validates locally', async (t) => {
  const fake = await fakeGitHub(t);
  const { createArchive } = await import('../../dist/archive/index.js');
  await createArchive(fake.options).createPage({ title: 'Fixture procedure', body: 'Fixture details.', labels: ['pm/example'] });
  const home = await homeFor(t, { ...settings, memory: { repository: 'example-org/archive-a', labels: ['pm/example', 'global'] } });
  const io = { home, credentials: fake.credentials, fetch: fake.fetch };
  const found = await run(['search', '--label', 'pm/example', 'procedure', '--json'], io);
  assert.equal(found.code, 0); assert.equal(found.data.items.length, 1);
  const listed = await run(['list', '--label', 'global', '--json'], io);
  assert.equal(listed.code, 0); assert.deepEqual(listed.data, { items: [], complete: true });
  for (const args of [['list'], ['list', '--label', 'other'], ['show', '1', '--label', 'global'], ['search', 'fixture', '--label', 'pm/example', '--label', 'global']]) {
    failure(await run([...args, '--json'], io), 'usage', 2);
  }
  for (const memory of [{ repository: 'example-org/archive-b', labels: ['global'] }, { repository: 'example-org/archive-a', labels: [] }, { repository: 'example-org/archive-a', labels: ['global', 'global'] }, { repository: 'example-org/archive-a', labels: ['other'] }]) {
    await writeFile(join(home, 'archive.json'), JSON.stringify({ ...settings, memory }));
    const before = fake.state.calls.length;
    failure(await run(['search', 'fixture', '--json'], io), 'invalid-config');
    assert.equal(fake.state.calls.length, before);
  }
});

test('memory client refuses a changed opt-in before constructing credentials', async (t) => {
  const { configuredArchive } = await import('../../dist/archive/command.js');
  const opt = { repository: 'example-org/archive-a', labels: ['global', 'pm/example'] };
  const home = await homeFor(t, { ...settings, memory: opt });
  let reads = 0;
  const io = {};
  Object.defineProperty(io, 'credentials', { get() { reads++; throw new Error('Unexpected credential construction'); } });
  for (const memory of [undefined, { ...opt, labels: ['global'] }]) {
    await writeFile(join(home, 'archive.json'), JSON.stringify({ ...settings, memory }));
    await assert.rejects(configuredArchive(home, io, opt), (error) => error.code === 'invalid-config');
  }
  assert.equal(reads, 0);
});

test('provider-free page command authorizes before reading input and returns exact flat verified receipt', async t => {
  const fake = await fakeGitHub(t);
  const home = await homeFor(t);
  const denied = { home, fetch: fake.fetch, credentials: fake.credentials };
  Object.defineProperty(denied, 'stdin', { get() { return assert.fail('input before opt-in'); } });
  failure(await run(['page', '--file', '-', '--json'], denied), 'memory-opt-in-required');
  assert.equal(fake.state.calls.length, 0);
  await writeFile(join(home, 'archive.json'), JSON.stringify({ ...settings, memory: { repository: 'example-org/archive-a', labels: ['global'] } }));
  const input = { title: 'Shared fixture rule', body: 'Repeat the fixture check before changing a setting.', labels: ['global'] };
  const file = join(home, 'input.json');
  await writeFile(file, JSON.stringify(input));
  const result = await run(['page', '--file', file, '--json'], { home, fetch: fake.fetch, credentials: fake.credentials });
  assert.equal(result.code, 0);
  assert.deepEqual(result.data, { number: 1, url: 'https://github.com/example-org/archive-a/discussions/1', ...input });
  const shown = await run(['show', '1', '--json'], { home, fetch: fake.fetch, credentials: fake.credentials });
  for (const key of Object.keys(result.data)) assert.deepEqual(shown.data[key], result.data[key]);
  const operations = fake.state.calls.map(call => call.operationName);
  assert.ok(operations.indexOf('ArchiveAsk') < operations.indexOf('ArchiveAddLabels'));
  assert.ok(operations.indexOf('ArchiveAddLabels') < operations.indexOf('ArchiveUpdate'));
  assert.equal(fake.state.calls.find(call => call.operationName === 'ArchiveAsk').variables.input.body.includes(input.body), false);
});

test('page command rejects foreign labels, secrets and unclear publication without a success receipt', async t => {
  const fake = await fakeGitHub(t);
  const home = await homeFor(t, { ...settings, memory: { repository: 'example-org/archive-a', labels: ['global'] } });
  const input = { title: 'Shared fixture rule', body: 'Fixture detail.', labels: ['global'] };
  const io = { home, fetch: fake.fetch, credentials: fake.credentials };
  failure(await run(['page', '--file', '-', '--json'], { ...io, stdin: stdin({ ...input, labels: ['pm/other'] }) }), 'memory-label-not-allowed');
  const secret = 'ghp_' + 'A'.repeat(36);
  failure(await run(['page', '--file', '-', '--json'], { ...io, stdin: stdin({ ...input, body: secret }) }), 'memory-secret');
  assert.equal(fake.state.calls.length, 0);
  fake.state.denied = ['ArchiveAddLabels'];
  const failed = await run(['page', '--file', '-', '--json'], { ...io, stdin: stdin(input) });
  assert.equal(failed.code, 1);
  assert.equal(failed.data.code, 'page-closed');
  assert.equal(failed.data.number, 1);
  assert.equal(failed.data.body, undefined);
  assert.equal(fake.state.repositories[0].discussions[0].closed, true);
  assert.equal(fake.state.repositories[0].discussions[0].body.includes(input.body), false);
});
