import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { documents } from '../../dist/archive/documents.js';

/** Stateful HTTP fixture. It has no live-service fallback, and fails unexpected requests. */
export async function fakeGitHub(t, { token = 'fixture-token-broad', pageSize = 100, trimDiscussionWhitespace = false } = {}) {
  const repositories = ['a', 'b'].map((suffix) => ({
    id: `fixture-repo-${suffix}`, nameWithOwner: `example-org/archive-${suffix}`, isPrivate: true, visibility: 'PRIVATE',
    default_branch: 'main', files: new Map(), labels: [], categories: [{ id: `fixture-category-${suffix}`, name: 'Q&A', isAnswerable: true }], discussions: [],
  }));
  const state = { repositories, calls: [], unexpected: [], response: undefined, transform: undefined, denied: [], count: 0 };
  const scope = (repo, discussion) => ({ id: discussion.id, number: discussion.number, url: discussion.url,
    repository: { id: repo.id, nameWithOwner: repo.nameWithOwner, isPrivate: repo.isPrivate, visibility: repo.visibility },
    category: globalThis.structuredClone(repo.categories.find((category) => category.id === discussion.categoryId) ?? {}) });
  const comment = (repo, discussion, entry) => ({ id: entry.id, url: entry.url, body: entry.body,
    isAnswer: discussion.answerId === entry.id, discussion: scope(repo, discussion) });
  const allComments = (discussion) => discussion.comments.flatMap((entry) => [entry, ...entry.replies]);
  const summary = (repo, discussion) => ({ ...scope(repo, discussion), title: discussion.title, body: discussion.body, closed: discussion.closed,
    labels: { nodes: discussion.labelIds.map((id) => repo.labels.find((label) => label.id === id)), pageInfo: { hasNextPage: false, endCursor: null } },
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
      url: `https://github.com/${repo.nameWithOwner}/discussions/${number}`, title, body, closed: false, categoryId, labelIds: [], comments: [], answerId: null };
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
    if (state.denied.includes(operationName)) return denied();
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
    if (operationName === 'ArchiveLabel') {
      keys(vars, ['owner', 'name', 'label']);
      const repo = repositories.find((item) => item.nameWithOwner === `${vars.owner}/${vars.name}`);
      if (!allowed(repo)) return denied();
      const { id, nameWithOwner, isPrivate, visibility } = repo;
      const fields = { id, nameWithOwner, isPrivate, visibility };
      const label = repo.labels.find((item) => item.name.toLowerCase() === vars.label.toLowerCase());
      return { data: { repository: { ...fields, label: label ? { ...label, repository: fields } : null } } };
    }
    if (operationName === 'ArchiveSearch') {
      keys(vars, ['query', 'first', 'after']);
      const match = /^repo:([^ ]+) category:"([^"]+)"(?: label:"(global|pm\/[A-Za-z0-9._-]+)")?(?: ([\p{L}\p{N} ]+))?$/u.exec(vars.query);
      assert.ok(match);
      const repo = repositories.find((item) => item.nameWithOwner === match[1]);
      if (!allowed(repo)) return denied();
      const category = repo.categories.find((item) => item.name === match[2]);
      const terms = (match[4] ?? '').toLowerCase().split(/ +/);
      const values = repo.discussions.filter((item) => item.categoryId === category?.id
        && (!match[3] || item.labelIds.some((id) => repo.labels.find((label) => label.id === id)?.name.toLowerCase() === match[3].toLowerCase()))
        && terms.every((term) => `${item.title} ${item.body}`.toLowerCase().includes(term))).map((item) => summary(repo, item));
      return { data: { search: { discussionCount: values.length, ...paginate(values, vars.first, vars.after) } } };
    }
    keys(vars, ['input']);
    if (operationName === 'ArchiveCreateLabel') {
      keys(vars.input, ['repositoryId', 'name', 'color']);
      assert.match(vars.input.color, /^[a-f0-9]{6}$/);
      const repo = repositories.find((item) => item.id === vars.input.repositoryId);
      if (!allowed(repo)) return denied();
      if (repo.labels.some((item) => item.name.toLowerCase() === vars.input.name.toLowerCase())) return { errors: [{ message: 'Fixture label already exists' }] };
      const label = { id: `fixture-label-${++state.count}`, name: vars.input.name };
      repo.labels.push(label);
      const { id, nameWithOwner, isPrivate, visibility } = repo;
      return { data: { createLabel: { label: { ...label, repository: { id, nameWithOwner, isPrivate, visibility } } } } };
    }
    if (operationName === 'ArchiveAddLabels' || operationName === 'ArchiveRemoveLabels') {
      keys(vars.input, ['labelableId', 'labelIds']);
      const repo = repositories.find((item) => item.discussions.some((discussion) => discussion.id === vars.input.labelableId));
      if (!allowed(repo)) return denied();
      assert.ok(vars.input.labelIds.every((id) => repo.labels.some((label) => label.id === id)));
      const discussion = repo.discussions.find((item) => item.id === vars.input.labelableId);
      if (operationName === 'ArchiveAddLabels') discussion.labelIds = [...new Set([...discussion.labelIds, ...vars.input.labelIds])];
      else discussion.labelIds = discussion.labelIds.filter((id) => !vars.input.labelIds.includes(id));
      return { data: { [operationName === 'ArchiveAddLabels' ? 'addLabelsToLabelable' : 'removeLabelsFromLabelable']: { labelable: summary(repo, discussion) } } };
    }
    if (operationName === 'ArchiveClose') {
      keys(vars.input, ['discussionId']);
      const repo = repositories.find((item) => item.discussions.some((discussion) => discussion.id === vars.input.discussionId));
      if (!allowed(repo)) return denied();
      const discussion = repo.discussions.find((item) => item.id === vars.input.discussionId);
      discussion.closed = true;
      return { data: { closeDiscussion: { discussion: summary(repo, discussion) } } };
    }
    if (operationName === 'ArchiveUpdate') {
      keys(vars.input, ['discussionId', 'title', 'body']);
      const repo = repositories.find((item) => item.discussions.some((discussion) => discussion.id === vars.input.discussionId));
      if (!allowed(repo)) return denied();
      const discussion = repo.discussions.find((item) => item.id === vars.input.discussionId);
      discussion.title = trimDiscussionWhitespace ? vars.input.title.trim() : vars.input.title;
      discussion.body = trimDiscussionWhitespace ? vars.input.body.trimEnd() : vars.input.body;
      return { data: { updateDiscussion: { discussion: summary(repo, discussion) } } };
    }
    if (operationName === 'ArchiveAsk') {
      keys(vars.input, ['repositoryId', 'categoryId', 'title', 'body']);
      const repo = repositories.find((item) => item.id === vars.input.repositoryId);
      if (!allowed(repo)) return denied();
      assert.ok(repo.categories.some((item) => item.id === vars.input.categoryId && item.isAnswerable));
      const content = trimDiscussionWhitespace ? { ...vars.input, title: vars.input.title.trim(), body: vars.input.body.trimEnd() } : vars.input;
      return { data: { createDiscussion: { discussion: summary(repo, seed(repo, content)) } } };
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
  const fileMetadata = (path, file) => ({ type: 'file', path, name: path.split('/').at(-1), sha: file.sha, size: file.bytes.length });
  function contentRequest(req, body) {
    const url = new URL(req.url, 'http://fixture.invalid');
    const match = /^\/repos\/([^/]+)\/([^/]+)(?:\/contents\/(.+))?$/.exec(url.pathname);
    assert.ok(match);
    const name = `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`;
    const repo = repositories.find((item) => item.nameWithOwner.toLowerCase() === name.toLowerCase());
    const path = match[3]?.split('/').map(decodeURIComponent).join('/');
    const raw = req.headers.accept === 'application/vnd.github.raw+json';
    const operationName = !path ? 'BackupGetRepository' : req.method === 'PUT' ? 'BackupPutContent'
      : req.method === 'DELETE' ? 'BackupDeleteContent' : raw ? 'BackupRawContent' : 'BackupGetContent';
    const request = { operationName, variables: { repository: name, path, ref: url.searchParams.get('ref'), ...body } };
    state.calls.push(request);
    const allowed = req.headers.authorization === 'Bearer fixture-token-broad' || (req.headers.authorization === 'Bearer fixture-token-a' && repo === repositories[0]);
    if (!repo || !allowed) return { request, status: 404, data: {} };
    if (!path) {
      assert.equal(req.method, 'GET');
      return { request, data: { node_id: repo.id, full_name: repo.nameWithOwner, private: repo.isPrivate,
        visibility: repo.visibility.toLowerCase(), default_branch: repo.default_branch } };
    }
    assert.ok(path.startsWith('.bellox/'));
    const file = repo.files.get(path);
    if (req.method === 'GET') {
      assert.equal(url.searchParams.get('ref'), repo.default_branch);
      if (file) return { request, data: fileMetadata(path, file), ...(raw ? { raw: file.bytes } : {}) };
      const entries = [...repo.files].filter(([name]) => name.startsWith(`${path}/`) && !name.slice(path.length + 1).includes('/')).map(([name, value]) => fileMetadata(name, value));
      return { request, ...(entries.length ? { data: { entries } } : { status: 404, data: {} }) };
    }
    assert.equal(body.branch, repo.default_branch);
    if (req.method === 'PUT') {
      keys(body, ['message', 'branch', 'content']);
      if (file) return { request, status: 409, data: {} };
      const bytes = Buffer.from(body.content, 'base64');
      const created = { bytes, sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') };
      repo.files.set(path, created);
      return { request, status: 201, data: { content: fileMetadata(path, created) } };
    }
    assert.equal(req.method, 'DELETE'); keys(body, ['message', 'branch', 'sha']);
    if (!file || body.sha !== file.sha) return { request, status: 409, data: {} };
    repo.files.delete(path);
    return { request, data: { content: null } };
  }
  const timers = new Set();
  const server = createServer(async (req, res) => {
    try {
      let body = '';
      for await (const chunk of req) { body += chunk; assert.ok(body.length < 150_000_000); }
      let request, data, defaults = {};
      if (req.url === '/graphql') {
        assert.equal(req.method, 'POST');
        request = JSON.parse(body); keys(request, ['operationName', 'query', 'variables']);
        data = execute(request, req.headers.authorization);
      } else {
        const result = contentRequest(req, body ? JSON.parse(body) : {});
        request = result.request; data = result.data; defaults = { status: result.status, raw: result.raw };
      }
      if (state.transform) data = state.transform(data, request) ?? data;
      const response = { ...defaults, ...state.response?.(request, data) };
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
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const fetch = (url, init) => {
    assert.ok(url.startsWith('https://api.github.com/'));
    assert.equal(init.redirect, 'error');
    return globalThis.fetch(endpoint + url.slice('https://api.github.com'.length), init);
  };
  const credentials = { async withValues(mapping, use) {
    assert.deepEqual([...mapping], [['BELLOX_ARCHIVE_TOKEN', 'archive-token']]);
    const env = { BELLOX_ARCHIVE_TOKEN: token };
    try { return await use(env); } finally { delete env.BELLOX_ARCHIVE_TOKEN; }
  } };
  return { state, fetch, credentials, seed, addComment, summary,
    options: { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token', credentials, fetch } };
}
