import assert from 'node:assert/strict';
import { createServer } from 'node:http';

/** Local public-search server. Unknown operations fail; no request can reach GitHub. */
export async function fakePublic(t) {
  const state = { calls: [], credentialCalls: 0, failures: [], transform: undefined, response: undefined, rows: [] };
  const add = (visibility = 'PUBLIC') => {
    const number = state.rows.length + 1;
    const row = { id: `fixture-public-${number}`, number, title: 'Discussion pagination', body: 'Fixture public reference.',
      url: `https://github.com/example-org/public-guide/discussions/${number}`,
      repository: { nameWithOwner: 'example-org/public-guide', isPrivate: visibility !== 'PUBLIC', visibility } };
    state.rows.push(row);
    return row;
  };
  add();
  add('PRIVATE').body = 'FIXTURE_PRIVATE_CONTENT';
  add('INTERNAL').body = 'FIXTURE_INTERNAL_CONTENT';
  const timers = new Set();
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/graphql');
      assert.equal(req.headers.authorization, 'Bearer fixture-public-read-token');
      assert.equal(req.headers.cookie, undefined);
      let raw = '';
      for await (const chunk of req) { raw += chunk; assert.ok(raw.length < 10000); }
      const body = JSON.parse(raw);
      assert.deepEqual(Object.keys(body).sort(), ['operationName', 'query', 'variables']);
      assert.equal(body.operationName, 'PublicArchiveSearch');
      assert.match(body.query, /^query PublicArchiveSearch\(/);
      assert.match(body.query, /search\(query: \$query, type: DISCUSSION, first: \$first, after: \$after\)/);
      assert.doesNotMatch(body.query, /\b(mutation|createDiscussion|addDiscussionComment|markDiscussionCommentAsAnswer|node)\b/);
      assert.deepEqual(Object.keys(body.variables).sort(), ['after', 'first', 'query']);
      assert.match(body.variables.query, /^is:public [a-z0-9 ]+$/);
      const { after, first, query } = body.variables;
      assert.ok(Number.isInteger(first) && first > 0 && first <= 100);
      assert.ok(after === null || /^fixture-page-\d+$/.test(after));
      state.calls.push(body);
      const offset = after === null ? 0 : Number(after.slice('fixture-page-'.length));
      const terms = query.slice('is:public '.length).split(' ');
      const rows = state.rows.filter((row) => row.repository.visibility === 'PUBLIC' &&
        terms.every((term) => `${row.title} ${row.body}`.toLowerCase().includes(term)));
      let data = { data: { search: { discussionCount: rows.length,
        nodes: globalThis.structuredClone(rows.slice(offset, offset + first)),
        pageInfo: { hasNextPage: offset + first < rows.length, endCursor: `fixture-page-${offset + first}` } } } };
      if (state.transform) data = state.transform(data, body) ?? data;
      const response = state.response?.(body) ?? {};
      const finish = () => {
        res.writeHead(response.status ?? 200, { 'content-type': 'application/json', ...response.headers });
        res.end(response.raw ?? JSON.stringify(data));
      };
      if (response.delayMs) {
        const timer = setTimeout(() => { timers.delete(timer); finish(); }, response.delayMs);
        timers.add(timer);
      } else finish();
    } catch (error) {
      state.failures.push(error.message);
      res.writeHead(400); res.end('{"errors":[{"message":"Unexpected fixture request"}]}');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const timer of timers) clearTimeout(timer);
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    assert.deepEqual(state.failures, []);
  });
  const fetch = (url, init) => {
    assert.equal(url, 'https://api.github.com/graphql');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    return globalThis.fetch(`http://127.0.0.1:${server.address().port}/graphql`, init);
  };
  const publicCredential = { async withToken(use) {
    state.credentialCalls++;
    return use('fixture-public-read-token');
  } };
  return { state, add, fetch, publicCredential, options: { publicCredential, privateTerms: ['fixture company'], fetch } };
}
