import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { documents } from '../../dist/archive/documents.js';

/** Stateful HTTP fixture. It has no live-service fallback, and fails unexpected requests. */
export async function fakeGitHub(t, { token = 'fixture-token-broad', pageSize = 100 } = {}) {
  const repositories = ['a', 'b'].map((suffix) => ({
    id: `fixture-repo-${suffix}`, nameWithOwner: `example-org/archive-${suffix}`, isPrivate: true, visibility: 'PRIVATE',
    categories: [{ id: `fixture-category-${suffix}`, name: 'Q&A', isAnswerable: true }], discussions: [],
  }));
  const state = { repositories, calls: [], unexpected: [], response: undefined, transform: undefined, count: 0 };
  const scope = (repo, discussion) => ({ id: discussion.id, number: discussion.number, url: discussion.url,
    repository: { id: repo.id, nameWithOwner: repo.nameWithOwner, isPrivate: repo.isPrivate, visibility: repo.visibility },
    category: globalThis.structuredClone(repo.categories.find((category) => category.id === discussion.categoryId) ?? {}) });
  const comment = (repo, discussion, entry) => ({ id: entry.id, url: entry.url, body: entry.body,
    isAnswer: discussion.answerId === entry.id, discussion: scope(repo, discussion) });
  const allComments = (discussion) => discussion.comments.flatMap((entry) => [entry, ...entry.replies]);
  const summary = (repo, discussion) => ({ ...scope(repo, discussion), title: discussion.title, body: discussion.body,
    answer: discussion.answerId ? comment(repo, discussion, allComments(discussion).find((entry) => entry.id === discussion.answerId)) : null });
  const paginate = (values, first, after, edges = false) => {
    assert.ok(Number.isInteger(first) && first >= 1 && first <= 100);
    assert.ok(after === null || typeof after === 'string');
    const start = after === null ? 0 : Number(after.replace('fixture-cursor-', ''));
    assert.ok(Number.isInteger(start) && start >= 0);
    const size = Math.min(first, pageSize);
    const slice = values.slice(start, start + size);
    return { [edges ? 'edges' : 'nodes']: edges ? slice.map((node, index) => ({ cursor: `fixture-cursor-${start + index + 1}`, node })) : slice,
      pageInfo: { hasNextPage: start + size < values.length, endCursor: slice.length ? `fixture-cursor-${start + slice.length}` : null } };
  };
  const keys = (object, expected) => assert.deepEqual(Object.keys(object).sort(), expected.sort());
  function seed(repo, { title = 'Fixture sum', body = 'What is 2 plus 3?', categoryId = repo.categories[0].id } = {}) {
    const number = repo.discussions.length + 1;
    const discussion = { id: `fixture-discussion-${++state.count}`, number,
      url: `https://github.com/${repo.nameWithOwner}/discussions/${number}`, title, body, categoryId, comments: [], answerId: null };
    repo.discussions.push(discussion);
    return discussion;
  }
  function addComment(discussion, body = 'Fixture unverified note', parent) {
    const serial = ++state.count;
    const entry = { id: `fixture-comment-${serial}`, url: `${discussion.url}#discussioncomment-${serial}`, body, replies: [] };
    (parent ? parent.replies : discussion.comments).push(entry);
    return entry;
  }
  function execute({ operationName, variables: vars, query }, authorization) {
    assert.equal(query, documents[operationName]);
    assert.ok(query && !/\bnode\s*\(/.test(query));
    keys({ operationName, variables: vars, query }, ['operationName', 'variables', 'query']);
    const access = authorization === 'Bearer fixture-token-broad' ? 'broad'
      : authorization === 'Bearer fixture-token-a' ? 'a' : undefined;
    state.calls.push({ operationName, variables: globalThis.structuredClone(vars), query, access });
    if (!access) return { errors: [{ message: 'Fixture authorization denied' }] };
    const allowed = (repo) => repo && (access === 'broad' || repo === repositories[0]);
    const denied = () => ({ errors: [{ message: 'Fixture repository access denied' }] });
    if (operationName === 'GitHubRepository') {
      keys(vars, ['owner', 'name']);
      const repo = repositories.find((item) => item.nameWithOwner.toLowerCase() === `${vars.owner}/${vars.name}`.toLowerCase());
      if (!allowed(repo)) return denied();
      const { id, nameWithOwner, isPrivate, visibility } = repo;
      return { data: { repository: { id, nameWithOwner, isPrivate, visibility } } };
    }
    if (operationName === 'ArchiveScope' || operationName === 'ArchiveShow') {
      keys(vars, operationName === 'ArchiveScope' ? ['owner', 'name', 'first', 'after'] : ['owner', 'name', 'number', 'first', 'after', 'replyAfter']);
      const repo = repositories.find((item) => item.nameWithOwner === `${vars.owner}/${vars.name}`);
      if (!allowed(repo)) return denied();
      const fields = { id: repo.id, nameWithOwner: repo.nameWithOwner, isPrivate: repo.isPrivate, visibility: repo.visibility };
      if (operationName === 'ArchiveScope') return { data: { repository: { ...fields, discussionCategories: paginate(repo.categories, vars.first, vars.after) } } };
      const discussion = repo.discussions.find((item) => item.number === vars.number);
      return { data: { repository: { ...fields, discussion: discussion ? { ...summary(repo, discussion),
        comments: paginate(discussion.comments.map((entry) => ({ ...comment(repo, discussion, entry),
          replies: paginate(entry.replies.map((reply) => comment(repo, discussion, reply)), vars.first, vars.replyAfter) })), vars.first, vars.after, true) } : null } } };
    }
    if (operationName === 'ArchiveSearch') {
      keys(vars, ['query', 'first', 'after']);
      const match = /^repo:([^ ]+) category:"([^"]+)" ([\p{L}\p{N} ]+)$/u.exec(vars.query);
      assert.ok(match);
      const repo = repositories.find((item) => item.nameWithOwner === match[1]);
      if (!allowed(repo)) return denied();
      const category = repo.categories.find((item) => item.name === match[2]);
      const terms = match[3].toLowerCase().split(/ +/);
      const values = repo.discussions.filter((item) => item.categoryId === category?.id
        && terms.every((term) => `${item.title} ${item.body}`.toLowerCase().includes(term))).map((item) => summary(repo, item));
      return { data: { search: { discussionCount: values.length, ...paginate(values, vars.first, vars.after) } } };
    }
    keys(vars, ['input']);
    if (operationName === 'ArchiveAsk') {
      keys(vars.input, ['repositoryId', 'categoryId', 'title', 'body']);
      const repo = repositories.find((item) => item.id === vars.input.repositoryId);
      if (!allowed(repo)) return denied();
      assert.ok(repo.categories.some((item) => item.id === vars.input.categoryId && item.isAnswerable));
      return { data: { createDiscussion: { discussion: summary(repo, seed(repo, vars.input)) } } };
    }
    if (operationName === 'ArchiveAnswer') {
      keys(vars.input, ['discussionId', 'body']);
      const repo = repositories.find((item) => item.discussions.some((discussion) => discussion.id === vars.input.discussionId));
      if (!allowed(repo)) return denied();
      const discussion = repo.discussions.find((item) => item.id === vars.input.discussionId);
      return { data: { addDiscussionComment: { comment: comment(repo, discussion, addComment(discussion, vars.input.body)) } } };
    }
    if (operationName === 'ArchiveAccept') {
      // GitHub's MarkDiscussionCommentAsAnswerInput calls the field `id`, not `commentId`.
      keys(vars.input, ['id']);
      const repo = repositories.find((item) => item.discussions.some((discussion) => allComments(discussion).some((entry) => entry.id === vars.input.id)));
      if (!allowed(repo)) return denied();
      const discussion = repo.discussions.find((item) => allComments(item).some((entry) => entry.id === vars.input.id));
      discussion.answerId = vars.input.id;
      return { data: { markDiscussionCommentAsAnswer: { discussion: summary(repo, discussion) } } };
    }
    throw new Error('Unexpected fixture GraphQL operation');
  }
  const timers = new Set();
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST'); assert.equal(req.url, '/graphql');
      let body = '';
      for await (const chunk of req) { body += chunk; assert.ok(body.length < 100000); }
      const request = JSON.parse(body);
      keys(request, ['operationName', 'query', 'variables']);
      let data = execute(request, req.headers.authorization);
      if (state.transform) data = state.transform(data, request) ?? data;
      const response = state.response?.(request, data) ?? {};
      if (response.disconnect) { req.socket.destroy(); return; }
      const finish = () => {
        res.writeHead(response.status ?? 200, { 'content-type': 'application/json', ...response.headers });
        res.end(response.raw ?? JSON.stringify(data));
      };
      if (response.delayMs) {
        const timer = setTimeout(() => { timers.delete(timer); finish(); }, response.delayMs);
        timers.add(timer);
      } else finish();
    } catch (error) {
      state.unexpected.push(error.message);
      res.writeHead(400); res.end('{"errors":[{"message":"Unexpected fixture request"}]}');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const timer of timers) clearTimeout(timer);
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    assert.deepEqual(state.unexpected, []);
  });
  const endpoint = `http://127.0.0.1:${server.address().port}/graphql`;
  const fetch = (url, init) => {
    assert.equal(url, 'https://api.github.com/graphql');
    assert.equal(init.redirect, 'error');
    return globalThis.fetch(endpoint, init);
  };
  const credentials = { async withValues(mapping, use) {
    assert.deepEqual([...mapping], [['BELLOX_ARCHIVE_TOKEN', 'archive-token']]);
    const env = { BELLOX_ARCHIVE_TOKEN: token };
    try { return await use(env); } finally { delete env.BELLOX_ARCHIVE_TOKEN; }
  } };
  return { state, fetch, credentials, seed, addComment, summary,
    options: { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token', credentials, fetch } };
}
