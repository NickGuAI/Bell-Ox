import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureVercel, listComments, runVercel } from '../../dist/artifacts/index.js';
import { createFakeVercel } from './fake-vercel.mjs';

const launcher = fileURLToPath(new URL('../../bin/bellox.mjs', import.meta.url));
const actions = {
  comments: ['--new'],
  reply: ['thr_shared', '--file', 'reply.md'],
  resolve: ['thr_shared'],
};

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bellox-artifact-target-')));
  const vercel = createFakeVercel({ pageSize: 1 });
  t.after(() => { vercel.cleanup(); rmSync(root, { recursive: true, force: true }); });
  const home = join(root, 'home', '.bellox');
  const record = join(home, 'artifacts', 'artifacts.json');
  mkdirSync(join(home, 'artifacts'), { recursive: true });
  const callers = Object.fromEntries(['neutral', 'linked'].map((kind) => {
    const cwd = join(root, kind);
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'reply.md'), 'Shortened the title. -agent');
    return [kind, cwd];
  }));
  const callerLink = join(callers.linked, '.vercel', 'project.json');
  mkdirSync(join(callers.linked, '.vercel'));
  writeFileSync(callerLink, JSON.stringify({ projectId: 'prj_unrelated', orgId: 'team_unrelated' }));
  const artifacts = ['review', 'other'].map((name) => ({
    name, source: join(root, `${name}.html`), kind: 'file', url: `https://${name}.example.invalid`,
    deployment: `dpl_${name}`, project: { id: `prj_${name}`, orgId: name === 'review' ? 'team_fixture' : 'team_other', name },
    publishedAt: '2026-12-20T00:00:00.000Z', seen: {},
  }));
  writeFileSync(record, JSON.stringify({ version: 1, artifacts }));
  vercel.update((state) => {
    state.projects = artifacts.map((artifact) => artifact.project);
    state.threads = artifacts.flatMap((artifact) => ['thr_shared', 'thr_second'].map((id) => ({
      id, projectId: artifact.project.id, resolved: false,
      messages: ['Shorter title?', 'Keep the chart.', 'Thanks.'].map((text, index) => ({
        id: `msg_${artifact.name}_${id}_${index}`, text, author: 'reviewer',
      })),
    })));
  });
  const run = (action, kind = 'linked', reference = 'review', extraEnv = {}, extraArgs = []) => {
    const result = spawnSync(process.execPath, [launcher, 'artifact', action, reference, ...actions[action], ...extraArgs, '--json'], {
      cwd: callers[kind], encoding: 'utf8', timeout: 30000,
      env: {
        ...vercel.env, CI: '1', HOME: join(root, 'home'), USERPROFILE: join(root, 'home'), BELLOX_HOME_DIR: home,
        HAPPYHERD_VARIANT: 'stable', HAPPYHERD_SERVER_URL: 'http://127.0.0.1:9',
        HAPPYHERD_WEBAPP_URL: 'http://127.0.0.1:9', ...extraEnv,
      },
    });
    assert.equal(result.error, undefined);
    return { ...result, json: JSON.parse(result.stdout) };
  };
  const snapshot = () => ({ record: readFileSync(record, 'utf8'), threads: vercel.state().threads });
  const assertIsolated = (project = artifacts[0].project) => {
    for (const call of vercel.state().calls) {
      assert.deepEqual(call.link, { projectId: project.id, orgId: project.orgId });
      assert.equal(existsSync(call.cwd), false, 'the temporary context is removed on success or failure');
      assert.deepEqual(call.vercelVariables, [], 'ambient project/team variables are discarded');
      if (call.args[0] === 'comments') {
        assert.ok(call.args.includes(`--project=${project.id}`));
        assert.ok(call.args.includes(`--scope=${project.orgId}`));
      }
    }
    assert.equal(existsSync(join(callers.neutral, '.vercel')), false);
    assert.deepEqual(JSON.parse(readFileSync(callerLink, 'utf8')), { projectId: 'prj_unrelated', orgId: 'team_unrelated' });
    assert.ok(vercel.calls().every((args) => ['--version', 'whoami', 'comments'].includes(args[0])), 'no deploy or configuration command');
  };
  return { vercel, artifacts, callers, home, record, run, snapshot, assertIsolated };
}

for (const kind of ['neutral', 'linked']) {
  for (const action of Object.keys(actions)) {
    test(`${action} uses the selected artifact from a ${kind} caller folder`, (t) => {
      const f = fixture(t);
      const beforeOther = f.vercel.state().threads.filter((thread) => thread.projectId === 'prj_other');
      const result = f.run(action, kind);
      assert.equal(result.status, 0, result.stdout);
      if (action === 'comments') {
        assert.equal(result.json.threads.length, 2, 'all pages are read');
        assert.ok(result.json.threads.every((thread) => thread.messages.length === 3), 'inspect reads all messages');
      } else {
        const thread = f.vercel.state().threads[0];
        assert.equal(thread.messages.at(-1).text, action === 'reply' ? 'Shortened the title. -agent' : 'Thanks.');
        assert.equal(thread.resolved, action === 'resolve');
      }
      assert.deepEqual(f.vercel.state().threads.filter((thread) => thread.projectId === 'prj_other'), beforeOther);
    });
  }
}

test('every subprocess uses a private saved link and explicit project/team, including list pages and inspect', (t) => {
  const f = fixture(t);
  for (const action of Object.keys(actions)) {
    assert.equal(f.run(action, 'linked', 'review', { VERCEL_ORG_ID: 'team_unrelated', VERCEL_PROJECT_ID: 'prj_unrelated' }).status, 0);
  }
  f.assertIsolated();
  assert.deepEqual([...new Set(f.vercel.calls().filter((args) => args[0] === 'comments').map((args) => args[1]))], ['list', 'inspect', 'reply', 'resolve']);
});

for (const action of Object.keys(actions)) {
  test(`${action} preserves per-call targeting by name, URL and caller-relative source across teams`, (t) => {
    const f = fixture(t);
    const other = f.artifacts[1];
    const reference = action === 'comments' ? other.name : action === 'reply' ? other.url : relative(f.callers.linked, other.source);
    const beforeReview = f.vercel.state().threads.filter((thread) => thread.projectId === 'prj_review');
    const result = f.run(action, 'linked', reference);
    assert.equal(result.status, 0, result.stdout);
    if (action === 'comments') assert.equal(result.json.artifact.name, 'other');
    else assert.equal(result.json.artifact, 'other');
    assert.deepEqual(f.vercel.state().threads.filter((thread) => thread.projectId === 'prj_review'), beforeReview);
    f.assertIsolated(other.project);
  });

  test(`${action} fails closed on an API refusal without fallback or local bookkeeping`, (t) => {
    const f = fixture(t);
    f.vercel.update((state) => { state.commentFailure = { list: 'Not authorized', reply: 'Not authorized', resolve: 'Not authorized' }; });
    const before = f.snapshot();
    const result = f.run(action);
    assert.equal(result.status, 1);
    assert.equal(result.json.code, 'failed');
    assert.match(result.json.error, /Not authorized/);
    assert.deepEqual(f.snapshot(), before);
    const calls = f.vercel.calls().filter((args) => args[0] === 'comments').map((args) => args[1]);
    assert.deepEqual(calls, action === 'comments' ? ['list'] : ['inspect', action], 'a failed request has no fallback');
    f.assertIsolated();
  });

  test(`${action} rejects an invalid saved team before running Vercel`, (t) => {
    const f = fixture(t);
    for (const orgId of [undefined, '', 'team_wrong & more']) {
      f.artifacts[0].project.orgId = orgId;
      writeFileSync(f.record, JSON.stringify({ version: 1, artifacts: f.artifacts }));
      const before = f.snapshot();
      assert.equal(f.run(action).status, 1);
      assert.deepEqual(f.snapshot(), before);
      assert.equal(f.vercel.calls().length, 0);
    }
  });

  test(`${action} refuses a saved project/team mismatch and never tries another team`, (t) => {
    const f = fixture(t);
    f.artifacts[0].project.orgId = 'team_wrong';
    writeFileSync(f.record, JSON.stringify({ version: 1, artifacts: f.artifacts }));
    const before = f.snapshot();
    const result = f.run(action);
    assert.equal(result.status, 1);
    assert.match(result.json.error, /Not authorized/);
    assert.deepEqual(f.snapshot(), before);
    f.assertIsolated();
  });
}

test('failed sign-in also removes the isolated context and leaves the record untouched', (t) => {
  const f = fixture(t);
  f.vercel.update((state) => { state.signedIn = false; });
  const before = f.snapshot();
  assert.equal(f.run('comments').json.code, 'not-signed-in');
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(f.vercel.calls(), [['--version'], ['whoami']]);
  f.assertIsolated();
});

for (const kind of ['neutral', 'linked']) test(`resolve with a closing reply from a ${kind} folder verifies each write and stops if the reply fails`, (t) => {
  const f = fixture(t);
  f.vercel.update((state) => { state.commentFailure = { reply: 'Not authorized' }; });
  const before = f.snapshot();
  assert.equal(f.run('resolve', kind, 'review', {}, ['--message', 'Fixed. -agent']).status, 1);
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(f.vercel.calls().filter((args) => args[0] === 'comments').map((args) => args[1]), ['inspect', 'reply']);
  f.vercel.update((state) => { state.commentFailure = {}; state.calls = []; });
  assert.equal(f.run('resolve', kind, 'review', {}, ['--message', 'Fixed. -agent']).status, 0);
  const calls = f.vercel.state().calls.filter((call) => call.args[0] === 'comments');
  assert.deepEqual(calls.map((call) => call.args[1]), ['inspect', 'reply', 'inspect', 'resolve']);
  assert.equal(new Set(calls.map((call) => call.cwd)).size, 1);
  assert.equal(f.vercel.state().threads[0].messages.at(-1).text, 'Fixed. -agent');
  assert.equal(f.vercel.state().threads[0].resolved, true);
  f.assertIsolated();
});

const writes = [
  { label: 'reply', action: 'reply', extra: [] },
  { label: 'resolve', action: 'resolve', extra: [] },
  { label: 'resolve with a closing reply', action: 'resolve', extra: ['--message', 'Fixed. -agent'] },
];

const writeCalls = (f) => f.vercel.calls().filter((args) => args[0] === 'comments' && ['reply', 'resolve'].includes(args[1]));

test('the Vercel double models team-only inspect, reply and resolve despite --project', async (t) => {
  const f = fixture(t);
  f.vercel.update((state) => {
    state.projects[1].orgId = 'team_fixture';
    state.threads = state.threads.filter((thread) => thread.projectId === 'prj_other');
  });
  const vercel = await ensureVercel(f.vercel.env, { cwd: f.callers.neutral });
  for (const action of ['inspect', 'reply', 'resolve']) {
    const result = await runVercel(vercel, [
      'comments', action, '--project=prj_review', '--scope=team_fixture', '--json',
      ...(action === 'reply' ? ['--file=-'] : action === 'resolve' ? ['--yes'] : []), '--', 'thr_shared',
    ], { input: 'Direct double reply. -agent' });
    assert.equal(result.exitCode, 0, result.stdout);
    if (action === 'inspect') assert.equal(JSON.parse(result.stdout).projectId, 'prj_other');
  }
  assert.equal(f.vercel.state().threads[0].messages.at(-1).text, 'Direct double reply. -agent');
  assert.equal(f.vercel.state().threads[0].resolved, true);
});

for (const { label, action, extra } of writes) {
  test(`${label} cannot act on a thread from a different project in the same team`, (t) => {
    const f = fixture(t);
    f.vercel.update((state) => {
      state.projects[1].orgId = 'team_fixture';
      state.threads = state.threads.filter((thread) => thread.projectId === 'prj_other');
    });
    const before = f.snapshot();
    const result = f.run(action, 'linked', 'review', {}, extra);
    assert.deepEqual(writeCalls(f), [], 'a foreign-project thread must not reach a write command');
    assert.equal(result.status, 1);
    assert.match(result.json.error, /Cannot verify comment thread/);
    assert.deepEqual(f.snapshot(), before);
    f.assertIsolated();
  });

  test(`${label} refuses unverified inspect responses before any write`, async (t) => {
    for (const [name, response] of [
      ['missing project', { id: 'thr_shared' }],
      ['missing thread', { projectId: 'prj_review' }],
      ['wrong project', { id: 'thr_shared', projectId: 'prj_other' }],
      ['wrong thread', { id: 'thr_second', projectId: 'prj_review' }],
      ['non-string project', { id: 'thr_shared', projectId: 1 }],
      ['non-string thread', { id: 1, projectId: 'prj_review' }],
      ['nested identity', { thread: { id: 'thr_shared', projectId: 'prj_review' } }],
      ['array', []],
      ['null', null],
    ]) {
      await t.test(name, (t) => {
        const f = fixture(t);
        f.vercel.update((state) => { state.inspectResponses = [response]; });
        const before = f.snapshot();
        const result = f.run(action, 'linked', 'review', {}, extra);
        assert.deepEqual(writeCalls(f), [], 'unverified identity must not reach a write command');
        assert.equal(result.status, 1);
        assert.equal(result.json.code, 'failed');
        assert.deepEqual(f.snapshot(), before);
        assert.deepEqual(f.vercel.calls().filter((args) => args[0] === 'comments').map((args) => args[1]), ['inspect']);
        f.assertIsolated();
      });
    }
  });

  test(`${label} stops before writes when inspect fails`, (t) => {
    const f = fixture(t);
    f.vercel.update((state) => { state.commentFailure = { inspect: 'Not authorized' }; });
    const before = f.snapshot();
    const result = f.run(action, 'linked', 'review', {}, extra);
    assert.equal(result.status, 1);
    assert.match(result.json.error, /Not authorized/);
    assert.deepEqual(writeCalls(f), []);
    assert.deepEqual(f.snapshot(), before);
    f.assertIsolated();
  });
}

test('resolve re-verifies identity after its closing reply and refuses an unverified resolve', (t) => {
  const f = fixture(t);
  f.vercel.update((state) => {
    state.inspectResponses = [{ id: 'thr_shared', projectId: 'prj_review' }, { id: 'thr_shared', projectId: 'prj_other' }];
  });
  const result = f.run('resolve', 'linked', 'review', {}, ['--message', 'Fixed. -agent']);
  assert.equal(result.status, 1);
  assert.match(result.json.error, /Cannot verify comment thread/);
  assert.deepEqual(writeCalls(f).map((args) => args[1]), ['reply'], 'the verified reply happened; the unverified resolve must not');
  assert.deepEqual(f.vercel.calls().filter((args) => args[0] === 'comments').map((args) => args[1]), ['inspect', 'reply', 'inspect']);
  assert.equal(f.vercel.state().threads[0].resolved, false);
  f.assertIsolated();
});

test('concurrent calls keep separate project/team contexts without changing process.cwd', async (t) => {
  const first = fixture(t);
  const second = fixture(t);
  const beforeCwd = process.cwd();
  const [review, other] = await Promise.all([
    listComments('review', { home: first.home, env: first.vercel.env, cwd: first.callers.linked }),
    listComments('other', { home: second.home, env: second.vercel.env, cwd: second.callers.linked }),
  ]);
  assert.equal(process.cwd(), beforeCwd);
  assert.equal(review.artifact.project.id, 'prj_review');
  assert.equal(other.artifact.project.id, 'prj_other');
  first.assertIsolated();
  second.assertIsolated(second.artifacts[1].project);
  assert.notEqual(first.vercel.state().calls[0].cwd, second.vercel.state().calls[0].cwd);
});
