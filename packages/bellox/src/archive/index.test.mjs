import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createArchive, ArchiveError } from '../../dist/archive/index.js';
import { fakeGitHub } from './fake-github.mjs';

const question = { title: 'Fixture sum', question: 'What is 2 plus 3?', constraints: 'Use fixture values only.', evidenceRequired: 'Repeat the addition.' };
const answer = { conclusion: '5', evidence: ['Fixture operands: 2 and 3.'], check: '2 + 3 === 5', applicability: 'These fixture operands.', limits: 'No claim about other inputs.' };
const verified = { verified: true, verifier: 'fixture-agent-a', check: 'I repeated 2 + 3 and got 5.' };
const errorCode = (promise, code) => assert.rejects(promise, (error) => {
  assert.ok(error instanceof ArchiveError);
  assert.equal(error.code, code);
  for (const privateText of ['fixture-token', 'FOREIGN_PRIVATE', 'RAW_PRIVATE_ERROR']) assert.equal(error.stack.includes(privateText), false);
  return true;
});
const writes = (fake) => fake.state.calls.filter((call) => ['ArchiveAsk', 'ArchiveAnswer', 'ArchiveAccept'].includes(call.operationName));

for (const token of ['fixture-token-a', 'fixture-token-broad']) {
  test(`full lifecycle and fresh-client accepted reuse over HTTP (${token})`, async (t) => {
    const fake = await fakeGitHub(t, { token });
    fake.seed(fake.state.repositories[1], { title: 'Fixture sum FOREIGN_PRIVATE', body: 'FOREIGN_PRIVATE' });
    const archive = createArchive(fake.options);
    assert.deepEqual(await archive.search('fixture sum'), { items: [], complete: true });
    const asked = await archive.ask(question);
    assert.equal(asked.number, 1);
    assert.equal(asked.url, 'https://github.com/example-org/archive-a/discussions/1');
    assert.match(asked.body, /Constraints[\s\S]+Evidence required/);
    const proposed = await archive.answer(asked.url, answer);
    assert.deepEqual(proposed.evidence, answer);
    assert.equal(proposed.isAnswer, false);
    assert.equal((await archive.show(1)).reusable, false);
    const accepted = await archive.accept({ owner: 'example-org', repository: 'archive-a', number: 1 }, proposed.id, verified);
    assert.equal(accepted.answer.id, proposed.id);
    assert.equal(accepted.reusable, true);
    assert.deepEqual(accepted.answer.evidence, answer);
    assert.ok(fake.state.calls.slice(fake.state.calls.findIndex((call) => call.operationName === 'ArchiveAccept') + 1).some((call) => call.operationName === 'ArchiveShow'));
    const later = await createArchive(fake.options).search('fixture sum');
    assert.equal(later.complete, true);
    assert.equal(later.items.length, 1);
    assert.equal(later.items[0].reusable, true);
    assert.equal(later.items[0].answer.url, proposed.url);
    assert.equal(writes(fake).filter((call) => call.operationName === 'ArchiveAsk').length, 1);
    assert.equal(fake.state.repositories[1].discussions[0].comments.length, 0);
    assert.equal(JSON.stringify(later).includes('FOREIGN_PRIVATE'), false);
  });
}

test('foreign references and search syntax stop before requests; forged comment IDs never get global lookup', async (t) => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  const foreign = fake.seed(fake.state.repositories[1], { title: 'FOREIGN_PRIVATE' });
  const foreignComment = fake.addComment(foreign);
  for (const ref of [foreign.url, { owner: 'example-org', repository: 'archive-b', number: 1 },
    'https://github.com/example-org/archive-a/discussions/1?repo=archive-b', 'https://example.com/example-org/archive-a/discussions/1']) {
    await errorCode(archive.show(ref), 'scope');
    await errorCode(archive.answer(ref, answer), 'scope');
    await errorCode(archive.accept(ref, foreignComment.id, verified), 'scope');
  }
  for (const terms of ['repo:example-org/archive-b', 'x OR y', 'x and y', 'NOT x', 'x" repo:other', 'x\ny', 'x%20OR%20y', 'x | y', 'x -repo:other', 'x：y', '(x)', '*']) {
    await errorCode(archive.search(terms), 'invalid-input');
  }
  for (const extra of [{ repository: 'archive-b' }, { categoryId: 'fixture-category-b' }, { owner: 'other' }]) {
    await errorCode(archive.ask({ ...question, ...extra }), 'invalid-input');
  }
  await errorCode(archive.ask(null), 'invalid-input');
  assert.equal(fake.state.calls.length, 0);
  const asked = await archive.ask(question);
  await errorCode(archive.accept(asked.number, foreignComment.id, verified), 'not-found');
  assert.equal(writes(fake).length, 1);
  assert.ok(fake.state.calls.every((call) => !/\bnode\s*\(/.test(call.query)));
  assert.equal(foreign.comments.length, 1);
});

test('configuration is fixed, IDs are pinned, public/internal repositories and unsuitable categories stop access', async (t) => {
  for (const alteration of [
    (repo) => { repo.isPrivate = false; repo.visibility = 'PUBLIC'; },
    (repo) => { repo.visibility = 'INTERNAL'; },
    (repo) => { repo.categories = []; },
    (repo) => { repo.categories[0].isAnswerable = false; },
  ]) {
    const fake = await fakeGitHub(t);
    alteration(fake.state.repositories[0]);
    await errorCode(createArchive(fake.options).search('fixture'), fake.state.repositories[0].visibility === 'PRIVATE' ? 'category' : 'not-private');
    assert.equal(fake.state.calls.length, 1);
  }
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  fake.options.repository = 'archive-b';
  await archive.search('fixture');
  fake.state.repositories[0].id = 'fixture-changed';
  await errorCode(archive.search('fixture'), 'scope');
  fake.state.repositories[0].id = 'fixture-repo-a';
  fake.state.repositories[0].categories[0].id = 'fixture-category-replaced';
  await errorCode(archive.search('fixture'), 'scope');
});

test('repository-restricted credential refuses B even when explicitly configured; permission and missing repository fail safely', async (t) => {
  const fake = await fakeGitHub(t, { token: 'fixture-token-a' });
  await errorCode(createArchive({ ...fake.options, repository: 'archive-b' }).search('fixture'), 'request');
  assert.equal(writes(fake).length, 0);
  fake.state.transform = (data) => { data.data = { repository: null }; delete data.errors; };
  await errorCode(createArchive(fake.options).show(1), 'unavailable');
});

test('accept requires evidence and explicit verification; missing discussions and foreign comments cannot mutate', async (t) => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  const discussion = fake.seed(fake.state.repositories[0]);
  const plain = fake.addComment(discussion);
  for (const verification of [undefined, { ...verified, verified: false }, { ...verified, check: '' }, { ...verified, verifier: '' }]) {
    await errorCode(archive.accept(1, plain.id, verification), 'evidence');
  }
  assert.equal(fake.state.calls.length, 0);
  await errorCode(archive.answer(1, { ...answer, evidence: [] }), 'evidence');
  await errorCode(archive.accept(1, plain.id, verified), 'evidence');
  await errorCode(archive.show(999), 'not-found');
  assert.equal(writes(fake).length, 0);
  discussion.answerId = plain.id;
  assert.equal((await archive.show(1)).reusable, false);
  assert.equal((await archive.search('fixture')).items[0].reusable, false);
});

test('comments, replies and categories paginate within A; a reply can be accepted', async (t) => {
  const fake = await fakeGitHub(t, { pageSize: 1 });
  const repo = fake.state.repositories[0];
  repo.categories.unshift({ id: 'fixture-other-category', name: 'Other', isAnswerable: false });
  const archive = createArchive({ ...fake.options, limits: { pageSize: 2 } });
  const discussion = fake.seed(repo, { categoryId: 'fixture-category-a' });
  const parent = fake.addComment(discussion);
  fake.addComment(discussion, 'Fixture first reply', parent);
  const proposed = await archive.answer(1, answer);
  // Model a second agent's reply using the exact structured evidence format returned above.
  const reply = fake.addComment(discussion, proposed.body, parent);
  fake.addComment(discussion, 'Fixture third top-level comment');
  const shown = await archive.show(1);
  assert.equal(shown.comments.length, 5);
  assert.equal(shown.comments.find((entry) => entry.id === reply.id).parentId, parent.id);
  assert.ok(fake.state.calls.some((call) => call.variables.replyAfter));
  assert.equal((await archive.accept(1, reply.id, verified)).answer.id, reply.id);
});

test('search pagination, result ceiling, count mismatch and page budget never confirm an incomplete miss', async (t) => {
  const fake = await fakeGitHub(t, { pageSize: 1 });
  for (let index = 0; index < 3; index++) fake.seed(fake.state.repositories[0]);
  const full = await createArchive(fake.options).search('fixture');
  assert.equal(full.complete, true); assert.equal(full.items.length, 3);
  const bounded = await createArchive({ ...fake.options, limits: { maxPages: 1 } }).search('fixture');
  assert.equal(bounded.complete, false); assert.equal(bounded.items.length, 1);
  const noBudget = await createArchive({ ...fake.options, limits: { maxRequests: 1 } }).search('fixture');
  assert.deepEqual(noBudget, { items: [], complete: false });
  fake.state.transform = (data, request) => { if (request.operationName === 'ArchiveSearch') {
    data.data.search.discussionCount = 1001; data.data.search.pageInfo.hasNextPage = false;
  } };
  assert.equal((await createArchive(fake.options).search('fixture')).complete, false);
  fake.state.transform = (data, request) => { if (request.operationName === 'ArchiveSearch') data.data.search.discussionCount = 0; };
  assert.equal((await createArchive(fake.options).search('fixture')).complete, false);
});

test('work, response and repeated-cursor bounds stop show and acceptance before a write', async (t) => {
  const fake = await fakeGitHub(t, { pageSize: 1 });
  const discussion = fake.seed(fake.state.repositories[0]);
  const first = fake.addComment(discussion);
  fake.addComment(discussion);
  for (const limits of [{ maxPages: 1 }, { maxRequests: 1 }, { maxResponseBytes: 100 }]) {
    await errorCode(createArchive({ ...fake.options, limits }).accept(1, first.id, verified), 'limit');
  }
  assert.equal(writes(fake).length, 0);
  fake.state.transform = (data, request) => {
    if (request.operationName === 'ArchiveShow') data.data.repository.discussion.comments.pageInfo = { hasNextPage: true, endCursor: 'fixture-cursor-1' };
  };
  await errorCode(createArchive(fake.options).show(1), 'response');
});

test('every returned boundary rejects foreign scope and URLs without exposing foreign content', async (t) => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  const local = fake.seed(fake.state.repositories[0]);
  const foreign = fake.seed(fake.state.repositories[1], { title: 'FOREIGN_PRIVATE', body: 'FOREIGN_PRIVATE' });
  const localComment = await archive.answer(1, answer);
  const foreignSummary = () => fake.summary(fake.state.repositories[1], foreign);
  const cases = [
    ['ArchiveSearch', (data) => { data.data.search.nodes = [foreignSummary()]; }, () => archive.search('fixture')],
    ['ArchiveShow', (data) => { data.data.repository.discussion = foreignSummary(); }, () => archive.show(1)],
    ['ArchiveShow', (data) => { data.data.repository.discussion.category.id = 'fixture-category-b'; }, () => archive.show(1)],
    ['ArchiveShow', (data) => { data.data.repository.discussion.url = foreign.url; }, () => archive.show(1)],
    ['ArchiveShow', (data) => { data.data.repository.discussion.comments.edges[0].node.url = `${foreign.url}#discussioncomment-1`; }, () => archive.show(1)],
    ['ArchiveShow', (data) => { data.data.repository.discussion.comments.edges[0].node.discussion = foreignSummary(); }, () => archive.show(1)],
    ['ArchiveAsk', (data) => { data.data.createDiscussion.discussion = foreignSummary(); }, () => archive.ask(question)],
    ['ArchiveAnswer', (data) => { data.data.addDiscussionComment.comment.discussion = foreignSummary(); }, () => archive.answer(1, answer)],
    ['ArchiveAccept', (data) => { data.data.markDiscussionCommentAsAnswer.discussion = foreignSummary(); }, () => archive.accept(1, localComment.id, verified)],
  ];
  for (const [operation, change, run] of cases) {
    fake.state.transform = (data, request) => { if (request.operationName === operation) change(data); };
    await errorCode(run(), 'scope');
  }
  assert.equal(local.number, 1);
  assert.equal(foreign.comments.length, 0);
});

test('accepted answer must match final readback; changes during reply pagination cannot be reused', async (t) => {
  const fake = await fakeGitHub(t, { pageSize: 1 });
  const archive = createArchive(fake.options);
  const local = fake.seed(fake.state.repositories[0]);
  const proposed = await archive.answer(1, answer);
  fake.state.transform = (data, request) => { if (request.operationName === 'ArchiveAccept') local.answerId = null; };
  await errorCode(archive.accept(1, proposed.id, verified), 'not-accepted');
  fake.state.transform = undefined;
  local.answerId = proposed.id;
  fake.addComment(local, 'Fixture reply one', local.comments[0]);
  fake.addComment(local, 'Fixture reply two', local.comments[0]);
  fake.state.transform = (data, request) => {
    if (request.operationName === 'ArchiveShow' && request.variables.replyAfter) {
      data.data.repository.discussion.answer = null;
      data.data.repository.discussion.comments.edges[0].node.isAnswer = false;
    }
  };
  await errorCode(archive.show(1), 'response');
  // The accepted ID can stay unchanged while its evidence is edited during pagination.
  fake.state.transform = (data, request) => {
    if (request.operationName === 'ArchiveShow' && request.variables.replyAfter) data.data.repository.discussion.answer.body += ' Edited fixture evidence.';
  };
  await errorCode(archive.show(1), 'response');
  fake.addComment(local, 'Fixture second parent');
  fake.state.transform = (data, request) => {
    if (request.operationName === 'ArchiveShow' && request.variables.after && !request.variables.replyAfter) data.data.repository.discussion.answer.body += ' Edited fixture evidence.';
  };
  await errorCode(archive.show(1), 'response');
});

test('HTTP, GraphQL, malformed, redirect and timeout failures are safe errors, never empty search', async (t) => {
  const fake = await fakeGitHub(t);
  for (const response of [
    { status: 401, raw: 'RAW_PRIVATE_ERROR fixture-token' }, { status: 403 }, { status: 429 }, { status: 500 },
    { raw: '{"errors":[{"message":"RAW_PRIVATE_ERROR"}],"data":{"search":{"nodes":[]}}}' },
    { raw: 'RAW_PRIVATE_ERROR' }, { raw: '{}' },
    { status: 302, headers: { location: 'https://example.com/should-never-be-requested' } },
  ]) {
    fake.state.response = () => response;
    await errorCode(createArchive(fake.options).search('fixture'), response.raw === '{}' ? 'response' : 'request');
  }
  fake.state.response = () => ({ delayMs: 200 });
  await errorCode(createArchive({ ...fake.options, limits: { timeoutMs: 30 } }).search('fixture'), 'timeout');
  const fail = async () => { throw new Error('RAW_PRIVATE_ERROR fixture-token'); };
  await errorCode(createArchive({ ...fake.options, fetch: fail }).search('fixture'), 'request');
});

test('uncertain mutations are never retried automatically', async (t) => {
  const fake = await fakeGitHub(t);
  fake.state.response = (request) => request.operationName === 'ArchiveAsk' ? { disconnect: true } : {};
  const archive = createArchive(fake.options);
  await errorCode(archive.ask(question), 'request');
  assert.equal(fake.state.repositories[0].discussions.length, 1);
  assert.equal(writes(fake).length, 1);
  fake.state.response = undefined;
  assert.equal((await archive.search('fixture')).items.length, 1);
});
