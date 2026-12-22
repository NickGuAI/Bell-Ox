import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalTopicBody, canonicalTopicTitle, createArchive } from '../../dist/archive/index.js';
import { fakeGitHub } from './fake-github.mjs';

const page = { title: 'Fixture build procedure', body: '- Run the fixture check. [L3:4]', labels: ['pm/example'] };
const rejects = (promise, code) => assert.rejects(promise, (error) => error.code === code && !error.message.includes('FOREIGN_PRIVATE'));

test('topic creation creates missing labels in the pinned repository, applies them and reads back', async (t) => {
  const fake = await fakeGitHub(t, { token: 'fixture-token-a' });
  const archive = createArchive(fake.options);
  const created = await archive.createPage(page);
  assert.equal(created.body, page.body);
  assert.deepEqual(created.labels, page.labels);
  assert.deepEqual(fake.state.repositories[0].labels.map((label) => label.name), page.labels);
  assert.deepEqual(fake.state.repositories[1].labels, []);
  assert.equal(fake.state.calls.filter((call) => call.operationName === 'ArchiveCreateLabel').length, 1);
  assert.equal(fake.state.calls.at(-1).operationName, 'ArchiveShow');
  await archive.createPage({ ...page, title: 'Fixture second procedure' });
  assert.equal(fake.state.calls.filter((call) => call.operationName === 'ArchiveCreateLabel').length, 1);
});

test('label search filters before words; label listing paginates and never widens an empty result', async (t) => {
  const fake = await fakeGitHub(t, { pageSize: 1 });
  const archive = createArchive(fake.options);
  const first = await archive.createPage(page);
  await archive.createPage({ ...page, title: 'Fixture other procedure' });
  await archive.createPage({ ...page, labels: ['global'] });
  const matches = await archive.search('build', { label: 'pm/example' });
  assert.deepEqual(matches.items.map((item) => item.number), [first.number]);
  assert.equal(matches.complete, true);
  assert.equal((await archive.list('pm/example')).items.length, 2);
  const start = fake.state.calls.length;
  assert.deepEqual(await archive.search('absent', { label: 'pm/example' }), { items: [], complete: true });
  const queries = fake.state.calls.slice(start).filter((call) => call.operationName === 'ArchiveSearch');
  assert.equal(queries.length, 1);
  assert.match(queries[0].variables.query, /^repo:example-org\/archive-a category:"Q&A" label:"pm\/example" absent$/);
  const bounded = createArchive({ ...fake.options, limits: { maxPages: 1 } });
  assert.equal((await bounded.list('pm/example')).complete, false);
});

test('updates repair knowledge labels, preserve unrelated labels, and retirement retains page content', async (t) => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  await archive.createPage(page);
  const repo = fake.state.repositories[0];
  repo.labels.push({ id: 'fixture-label-other', name: 'reviewed' }, { id: 'fixture-label-unrelated', name: 'global-tools' });
  repo.discussions[0].labelIds.push('fixture-label-other', 'fixture-label-unrelated');
  const updated = await archive.updatePage(1, { ...page, body: 'Updated fixture detail. [L3:5]', labels: ['global'] });
  assert.deepEqual(updated.labels.sort(), ['global', 'global-tools', 'reviewed']);
  assert.equal(updated.body, 'Updated fixture detail. [L3:5]');
  const relabelled = await archive.setLabels(1, ['pm/example']);
  assert.deepEqual(relabelled.labels.sort(), ['global-tools', 'pm/example', 'reviewed']);
  const retired = await archive.retirePage(1, 'Merged into page 2.');
  assert.ok(retired.body.startsWith('<!-- bellox-uwa-retired -->'));
  assert.ok(retired.body.endsWith(updated.body));
  assert.equal(repo.discussions.length, 1);
  assert.equal(fake.state.calls.some((call) => /delete/i.test(call.operationName)), false);
});

test('invalid labels, topic fields and foreign references fail before credentials or network', async (t) => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  for (const label of ['pm/', `pm/${'x'.repeat(48)}`, 'global OR repo:other', 'pm/example"', 'other', '', 'pm/example/child']) {
    await rejects(archive.search('fixture', { label }), 'invalid-input');
    await rejects(archive.list(label), 'invalid-input');
    await rejects(archive.createPage({ ...page, labels: [label] }), 'invalid-input');
  }
  for (const labels of [[], ['global', 'global'], ['global', 1]]) await rejects(archive.setLabels(1, labels), 'invalid-input');
  await rejects(archive.createPage({ ...page, repository: 'archive-b' }), 'invalid-input');
  const foreign = 'https://github.com/example-org/archive-b/discussions/1';
  await rejects(archive.updatePage(foreign, page), 'scope');
  await rejects(archive.setLabels(foreign, ['global']), 'scope');
  await rejects(archive.retirePage(foreign, 'No longer true.'), 'scope');
  assert.equal(fake.state.calls.length, 0);
});

test('foreign label and mutation responses fail closed, including label-filter search results', async (t) => {
  for (const operation of ['ArchiveCreateLabel', 'ArchiveAddLabels', 'ArchiveUpdate', 'ArchiveSearch']) {
    const fake = await fakeGitHub(t);
    const archive = createArchive(fake.options);
    if (operation !== 'ArchiveCreateLabel') await archive.createPage(page);
    fake.state.transform = (data, request) => {
      if (request.operationName !== operation) return;
      const foreign = { id: 'fixture-repo-b', nameWithOwner: 'example-org/archive-b', isPrivate: true, visibility: 'PRIVATE' };
      if (operation === 'ArchiveCreateLabel') data.data.createLabel.label.repository = foreign;
      else if (operation === 'ArchiveAddLabels') data.data.addLabelsToLabelable.labelable.repository = foreign;
      else if (operation === 'ArchiveUpdate') data.data.updateDiscussion.discussion.repository = foreign;
      else data.data.search.nodes[0].labels.nodes = [];
    };
    if (operation === 'ArchiveCreateLabel') await rejects(archive.createPage(page), 'scope');
    else if (operation === 'ArchiveAddLabels') await rejects(archive.setLabels(1, ['global']), 'scope');
    else if (operation === 'ArchiveUpdate') await rejects(archive.updatePage(1, page), 'scope');
    else await rejects(archive.search('fixture', { label: 'pm/example' }), 'scope');
  }
});

test('unclear label or page writes are never retried; readback mismatches do not report success', async (t) => {
  for (const operation of ['ArchiveAsk', 'ArchiveCreateLabel', 'ArchiveAddLabels', 'ArchiveUpdate']) {
    const fake = await fakeGitHub(t);
    const archive = createArchive(fake.options);
    if (operation === 'ArchiveUpdate') await archive.createPage(page);
    fake.state.response = (request) => request.operationName === operation ? { disconnect: true } : {};
    const before = fake.state.calls.length;
    await rejects(operation === 'ArchiveUpdate' ? archive.updatePage(1, page) : archive.createPage(page), operation === 'ArchiveAddLabels' ? 'page-closed' : 'request');
    assert.equal(fake.state.calls.slice(before).filter((call) => call.operationName === operation).length, 1);
  }
  const fake = await fakeGitHub(t);
  fake.state.transform = (data, request) => {
    if (request.operationName === 'ArchiveShow') data.data.repository.discussion.body = 'Unexpected concurrent edit.';
  };
  await rejects(createArchive(fake.options).createPage(page), 'page-closed');
});

test('incomplete label data cannot authorize label replacement', async (t) => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  await archive.createPage(page);
  fake.state.transform = (data, request) => {
    if (request.operationName === 'ArchiveShow') data.data.repository.discussion.labels.pageInfo.hasNextPage = true;
  };
  const before = fake.state.calls.length;
  await rejects(archive.setLabels(1, ['global']), 'limit');
  assert.equal(fake.state.calls.slice(before).some((call) => ['ArchiveAddLabels', 'ArchiveRemoveLabels'].includes(call.operationName)), false);
});


test('mixed-case project labels work; case collisions fail before page writes', async (t) => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  const created = await archive.createPage({ ...page, labels: ['pm/Example'] });
  assert.deepEqual(created.labels, ['pm/Example']);
  assert.equal((await archive.search('fixture', { label: 'pm/Example' })).items.length, 1);
  const before = fake.state.calls.length;
  await rejects(archive.createPage({ ...page, labels: ['pm/example'] }), 'scope');
  await rejects(archive.updatePage(created.number, { ...page, labels: ['pm/example'] }), 'scope');
  await rejects(archive.setLabels(created.number, ['pm/example']), 'scope');
  assert.equal(fake.state.calls.slice(before).some((call) => ['ArchiveAsk', 'ArchiveUpdate', 'ArchiveAddLabels', 'ArchiveCreateLabel'].includes(call.operationName)), false);
  await rejects(archive.search('fixture', { label: 'pm/example' }), 'scope');
  assert.equal(fake.state.repositories[0].discussions.length, 1);
  assert.deepEqual(fake.state.repositories[0].labels.map((label) => label.name), ['pm/Example']);
});

test('labels fit the fifty-character repository limit; oversized IDs fail before access', async (t) => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  const tooLong = `pm/${'X'.repeat(48)}`;
  await rejects(archive.createPage({ ...page, labels: [tooLong] }), 'invalid-input');
  await rejects(archive.search('fixture', { label: tooLong }), 'invalid-input');
  await rejects(archive.list(tooLong), 'invalid-input');
  assert.equal(fake.state.calls.length, 0);
  const longest = `pm/${'X'.repeat(47)}`;
  assert.deepEqual((await archive.createPage({ ...page, labels: [longest] })).labels, [longest]);
});

for (const retirement of ['marker', 'closed']) {
  test(`${retirement} retirement is excluded from search/list without claiming incomplete results`, async t => {
    const fake = await fakeGitHub(t, { pageSize: 1 });
    const archive = createArchive(fake.options);
    await archive.createPage(page);
    await archive.createPage({ ...page, title: 'Fixture active procedure' });
    const stored = fake.state.repositories[0].discussions[0];
    if (retirement === 'marker') stored.body = '<!-- bellox-uwa-retired -->\n' + stored.body;
    else stored.closed = true;
    for (const result of [await archive.list('pm/example'), await archive.search('fixture', { label: 'pm/example' }), await archive.search('fixture')]) {
      assert.equal(result.complete, true);
      assert.deepEqual(result.items.map(item => item.number), [2]);
    }
    assert.equal((await archive.show(1)).reusable, false);
    const calls = fake.state.calls.length;
    await rejects(archive.updatePage(1, page), 'retired');
    await rejects(archive.setLabels(1, ['global']), 'retired');
    assert.equal(fake.state.calls.slice(calls).some(call => /^mutation /.test(call.query)), false);
    const incomplete = createArchive({ ...fake.options, limits: { maxPages: 1 } });
    assert.deepEqual(await incomplete.list('pm/example'), { items: [], complete: false });
    await archive.retirePage(1, 'Already retired.');
    assert.equal(stored.closed, true);
    assert.deepEqual(stored.labelIds.map(id => fake.state.repositories[0].labels.find(label => label.id === id).name), ['retired']);
    const normalized = fake.state.calls.length;
    await archive.retirePage(1, 'Already retired.');
    assert.equal(fake.state.calls.slice(normalized).some(call => /^mutation /.test(call.query)), false);
  });
}

test('a retired accepted answer is history only and cannot be answered or accepted again', async t => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  await archive.createPage(page);
  const answer = { conclusion: 'Fixture answer', evidence: ['Fixture source'], check: 'Fixture check', applicability: 'Fixture only', limits: 'Fixture bound' };
  const comment = await archive.answer(1, answer);
  const verification = { verified: true, verifier: 'fixture', check: 'Fixture check' };
  await archive.accept(1, comment.id, verification);
  fake.state.repositories[0].discussions[0].body = '<!-- bellox-uwa-retired -->\n' + page.body;
  assert.equal((await archive.show(1)).reusable, false);
  const before = fake.state.calls.length;
  await rejects(archive.answer(1, answer), 'retired');
  await rejects(archive.accept(1, comment.id, verification), 'retired');
  assert.equal(fake.state.calls.slice(before).some(call => /^mutation /.test(call.query)), false);
});

test('label verification applies to list and search even when a result is retired', async t => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  await archive.createPage(page);
  fake.state.repositories[0].discussions[0].body = '<!-- bellox-uwa-retired -->\n' + page.body;
  fake.state.transform = (data, request) => {
    if (request.operationName === 'ArchiveSearch') data.data.search.nodes[0].labels.nodes = [];
  };
  await rejects(archive.list('pm/example'), 'scope');
  await rejects(archive.search('fixture', { label: 'pm/example' }), 'scope');
});

test('retirement closes the page and replaces knowledge labels while preserving unrelated labels', async t => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  await archive.createPage(page);
  const repo = fake.state.repositories[0];
  repo.labels.push({ id: 'fixture-review', name: 'reviewed' });
  repo.discussions[0].labelIds.push('fixture-review');
  const retired = await archive.retirePage(1, 'Obsolete setting.');
  assert.equal(retired.closed, true);
  assert.deepEqual(retired.labels.sort(), ['retired', 'reviewed']);
  assert.ok(retired.body.endsWith(page.body));
  assert.deepEqual(await archive.list('pm/example'), { items: [], complete: true });
  assert.ok(fake.state.calls.some(call => call.operationName === 'ArchiveClose'));
});

test('label creation denied creates no discussion; failed apply closes and reports the created page', async t => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  fake.state.denied = ['ArchiveCreateLabel'];
  await rejects(archive.createPage(page), 'request');
  assert.equal(fake.state.repositories[0].discussions.length, 0);
  assert.equal(fake.state.calls.some(call => call.operationName === 'ArchiveAsk'), false);
  fake.state.denied = ['ArchiveAddLabels'];
  await assert.rejects(archive.createPage(page), error => error.code === 'page-closed' && error.pageNumber === 1 && error.mutationAttempted === true);
  assert.equal(fake.state.repositories[0].discussions[0].closed, true);
  assert.equal(fake.state.repositories[0].discussions[0].body.includes(page.body), false);
  assert.equal((await archive.show(1)).reusable, false);
});

test('uncertain compensating closure reports the exact page without claiming success', async t => {
  const fake = await fakeGitHub(t);
  fake.state.denied = ['ArchiveAddLabels', 'ArchiveClose'];
  await assert.rejects(createArchive(fake.options).createPage(page), error => error.code === 'page-close-uncertain' && error.pageNumber === 1);
  assert.equal(fake.state.repositories[0].discussions.length, 1);
  assert.equal(fake.state.repositories[0].discussions[0].body.includes(page.body), false);
  assert.equal(fake.state.calls.filter(call => call.operationName === 'ArchiveAsk').length, 1);
  assert.equal(fake.state.calls.filter(call => call.operationName === 'ArchiveClose').length, 1);
});

test('default label listing pages beyond two hundred and remains complete', async t => {
  const fake = await fakeGitHub(t);
  const repo = fake.state.repositories[0];
  repo.labels.push({ id: 'fixture-large-label', name: 'pm/example' });
  for (let i = 0; i < 245; i++) fake.seed(repo, { title: `Fixture ${i}` }).labelIds.push('fixture-large-label');
  const listed = await createArchive(fake.options).list('pm/example');
  assert.equal(listed.items.length, 245);
  assert.equal(listed.complete, true);
  assert.ok(fake.state.calls.filter(call => call.operationName === 'ArchiveSearch').length > 10);
});

test('pre-dispatch failures carry proof that no mutation was attempted', async t => {
  const fake = await fakeGitHub(t);
  const archive = createArchive({ ...fake.options, credentials: { withValues: async () => { throw Error('fixture-unavailable'); } } });
  await assert.rejects(archive.createPage(page), error => error.code === 'credential-unavailable' && error.mutationAttempted === false);
  assert.equal(fake.state.calls.length, 0);
});

test('unknown closed state fails; create inputs never carry labels into CreateDiscussionInput', async t => {
  const fake = await fakeGitHub(t);
  const archive = createArchive(fake.options);
  await archive.createPage(page);
  const created = fake.state.calls.find(call => call.operationName === 'ArchiveAsk');
  assert.deepEqual(Object.keys(created.variables.input).sort(), ['body', 'categoryId', 'repositoryId', 'title']);
  assert.ok(fake.state.calls.some(call => call.operationName === 'ArchiveAddLabels'));
  fake.state.transform = (data, request) => {
    if (request.operationName === 'ArchiveShow') delete data.data.repository.discussion.closed;
  };
  await rejects(archive.updatePage(1, page), 'response');
  await rejects(archive.show(1), 'response');
});

test('count drift never bypasses label checks on a later search or list page', async t => {
  const fake = await fakeGitHub(t, { pageSize: 1 });
  const archive = createArchive(fake.options);
  await archive.createPage(page);
  await archive.createPage({ ...page, title: 'Fixture second procedure' });
  fake.state.transform = (data, request) => {
    if (request.operationName === 'ArchiveSearch' && request.variables.after) {
      data.data.search.discussionCount++;
      data.data.search.nodes[0].labels.nodes = [];
    }
  };
  await rejects(archive.list('pm/example'), 'scope');
  await rejects(archive.search('fixture', { label: 'pm/example' }), 'scope');
});


test('topic canonicalization preserves content spacing and only normalizes line endings and outer whitespace', () => {
  assert.equal(canonicalTopicTitle(' \tFixture\r\nheading\rtext  '), 'Fixture\nheading\ntext');
  assert.equal(canonicalTopicBody('\r\nfirst  inner spaces\rnext line  \r\nlast\r\n \t'), '\nfirst  inner spaces\nnext line  \nlast');
});

test('topic create and update send canonical text before a server trims whitespace', async t => {
  const fake = await fakeGitHub(t, { trimDiscussionWhitespace: true });
  const archive = createArchive(fake.options);
  const content = { ...page, title: '  Fixture title  ', body: '\r\n- Keep  inner spaces.\r\n- Keep a code break  \r\nlast\r \n' };
  const created = await archive.createPage(content);
  const expected = { title: 'Fixture title', body: '\n- Keep  inner spaces.\n- Keep a code break  \nlast' };
  assert.equal(created.title, expected.title);
  assert.equal(created.body, expected.body);
  const publication = fake.state.calls.find(call => call.operationName === 'ArchiveUpdate');
  assert.equal(publication.variables.input.title, expected.title);
  assert.equal(publication.variables.input.body, expected.body);
  const create = fake.state.calls.find(call => call.operationName === 'ArchiveAsk');
  assert.equal(create.variables.input.body.includes('inner spaces'), false);
  const labelReadback = fake.state.calls.findIndex(call => call.operationName === 'ArchiveShow');
  assert.ok(labelReadback > fake.state.calls.findIndex(call => call.operationName === 'ArchiveAddLabels'));
  assert.ok(labelReadback < fake.state.calls.indexOf(publication));
  const updated = await archive.updatePage(created.number, { ...page, title: '\t Updated fixture \n', body: 'next\rline\r\nlast\n\n' });
  assert.equal(updated.title, 'Updated fixture');
  assert.equal(updated.body, 'next\nline\nlast');
  const lastPublication = fake.state.calls.filter(call => call.operationName === 'ArchiveUpdate').at(-1);
  assert.equal(lastPublication.variables.input.title, updated.title);
  assert.equal(lastPublication.variables.input.body, updated.body);
});

test('retirement canonicalizes a legacy page with CRLF before exact publication and readback', async t => {
  const fake = await fakeGitHub(t, { trimDiscussionWhitespace: true });
  const archive = createArchive(fake.options);
  await archive.createPage(page);
  const stored = fake.state.repositories[0].discussions[0];
  stored.title = ' Legacy fixture title \r\n';
  stored.body = 'Legacy detail.\r\nSecond line.\rTail.\r\n';
  const retired = await archive.retirePage(1, 'No longer current.');
  assert.equal(retired.title, 'Legacy fixture title');
  assert.equal(retired.body, '<!-- bellox-uwa-retired -->\nRetired: No longer current.\n\nLegacy detail.\nSecond line.\nTail.');
  assert.equal(retired.closed, true);
  assert.deepEqual(retired.labels, ['retired']);
  const publication = fake.state.calls.filter(call => call.operationName === 'ArchiveUpdate').at(-1);
  assert.equal(publication.variables.input.title, retired.title);
  assert.equal(publication.variables.input.body, retired.body);
  const before = fake.state.calls.length;
  await archive.retirePage(1, 'No longer current.');
  assert.equal(fake.state.calls.slice(before).some(call => /^mutation /.test(call.query)), false);
});

for (const alteration of [body => body + '\n', body => body.replace('fixture', 'different'), body => body.replace('Run the', 'Run  the')]) {
  test('canonical topic readback refuses even small unexpected response changes', async t => {
    const fake = await fakeGitHub(t, { trimDiscussionWhitespace: true });
    const archive = createArchive(fake.options);
    await archive.createPage(page);
    fake.state.transform = (data, request) => {
      if (request.operationName === 'ArchiveUpdate') data.data.updateDiscussion.discussion.body = alteration(data.data.updateDiscussion.discussion.body);
    };
    await rejects(archive.updatePage(1, { ...page, body: page.body + '\r\n' }), 'response');
    await rejects(archive.createPage({ ...page, body: page.body + '\r\n' }), 'page-closed');
    assert.equal(fake.state.repositories[0].discussions[1].closed, true);
  });
}
