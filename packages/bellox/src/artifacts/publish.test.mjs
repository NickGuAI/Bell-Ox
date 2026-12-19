import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import {
  belloxHome, listArtifacts, parseDeployOutput, publishArtifact, readRecord, recordPath,
} from '../../dist/artifacts/index.js';
import { createFakeVercel } from './fake-vercel.mjs';

const cleanups = [];
after(() => cleanups.forEach((cleanup) => cleanup()));

function folder() {
  const directory = mkdtempSync(join(tmpdir(), 'bellox-artifacts-test-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function fakeVercel(settings) {
  const vercel = createFakeVercel(settings);
  cleanups.push(vercel.cleanup);
  return vercel;
}

function htmlFile(name, content) {
  const file = join(folder(), name);
  writeFileSync(file, content);
  return file;
}

const at = (time) => () => new Date(time);

test('an HTML file: a placeholder is the new project\'s first deployment, the page a preview', async () => {
  const vercel = fakeVercel();
  const home = folder();
  const page = htmlFile('Weekly Report.html', '<h1>Weekly report</h1>');

  const { artifact, created } = await publishArtifact(page, { home, env: vercel.env, now: at('2026-12-19T12:00:00.000Z') });

  const { projects, deployments } = vercel.state();
  assert.equal(created, true);
  assert.deepEqual(projects.map((project) => project.name), ['bellox-weekly-report']);
  assert.equal(deployments.length, 2);
  const [placeholder, preview] = deployments;
  assert.equal(placeholder.target, 'production');
  assert.deepEqual(Object.keys(placeholder.files), ['index.html']);
  assert.doesNotMatch(placeholder.files['index.html'], /Weekly report/);
  assert.equal(preview.target, 'preview');
  assert.deepEqual(preview.files, { 'index.html': '<h1>Weekly report</h1>' });
  assert.deepEqual(artifact, {
    name: 'weekly-report',
    source: page,
    kind: 'file',
    url: `https://${preview.url}`,
    deployment: preview.id,
    project: { id: projects[0].id, orgId: 'team_fixture', name: 'bellox-weekly-report' },
    publishedAt: '2026-12-19T12:00:00.000Z',
    seen: {},
  });
  assert.deepEqual(await readRecord(home), [artifact]);
  assert.equal(existsSync(join(page, '..', '.vercel')), false, 'nothing is written next to the source');
  assert.deepEqual(vercel.calls(), [['--version'], ['whoami'], ['deploy', '--yes', '--json'], ['deploy', '--yes', '--json']]);
});

test('a folder: every file goes up except Git history and Vercel links', async () => {
  const vercel = fakeVercel();
  const site = join(folder(), 'Design Review');
  mkdirSync(join(site, 'assets'), { recursive: true });
  mkdirSync(join(site, '.git'));
  mkdirSync(join(site, '.vercel'));
  writeFileSync(join(site, 'index.html'), '<link rel="stylesheet" href="assets/site.css">');
  writeFileSync(join(site, 'assets', 'site.css'), 'body { margin: 0 }');
  writeFileSync(join(site, '.git', 'HEAD'), 'ref: refs/heads/main');
  writeFileSync(join(site, '.vercel', 'project.json'), '{"projectId":"prj_other","orgId":"team_other"}');

  const { artifact } = await publishArtifact(site, { home: folder(), env: vercel.env });

  const preview = vercel.state().deployments.at(-1);
  assert.equal(artifact.kind, 'folder');
  assert.equal(artifact.name, 'design-review');
  assert.equal(preview.target, 'preview');
  assert.equal(preview.projectId, artifact.project.id);
  assert.deepEqual(preview.files, {
    'index.html': '<link rel="stylesheet" href="assets/site.css">',
    'assets/site.css': 'body { margin: 0 }',
  });
});

test('the same path again: a new preview in the same project, and the record follows it', async () => {
  const vercel = fakeVercel();
  const home = folder();
  const page = htmlFile('plan.html', 'first');
  const first = await publishArtifact(page, { home, env: vercel.env, now: at('2026-12-19T12:00:00.000Z') });
  writeFileSync(page, 'second');

  const second = await publishArtifact(page, { home, env: vercel.env, now: at('2026-12-19T13:00:00.000Z') });

  const deployments = vercel.state().deployments;
  assert.equal(second.created, false);
  assert.equal(deployments.length, 3, 'no second placeholder');
  assert.equal(deployments[2].target, 'preview');
  assert.equal(deployments[2].projectId, first.artifact.project.id);
  assert.deepEqual(deployments[2].files, { 'index.html': 'second' });
  assert.notEqual(second.artifact.url, first.artifact.url);
  assert.equal(second.artifact.publishedAt, '2026-12-19T13:00:00.000Z');
  assert.deepEqual(await readRecord(home), [second.artifact]);
});

test('a new version keeps what a comments poll recorded while it deployed', async () => {
  const vercel = fakeVercel();
  const home = folder();
  const page = htmlFile('plan.html', 'first');
  const { artifact } = await publishArtifact(page, { home, env: vercel.env });
  const meanwhile = { ...artifact, seen: { thr_1: ['msg_1'] }, checked: { at: '2026-12-19T12:30:00.000Z', openThreads: 1 } };
  vercel.update((state) => {
    state.whileDeploying = { file: recordPath(home), text: JSON.stringify({ version: 1, artifacts: [meanwhile] }) };
  });

  const second = await publishArtifact(page, { home, env: vercel.env });

  assert.deepEqual(second.artifact.seen, meanwhile.seen);
  assert.deepEqual(second.artifact.checked, meanwhile.checked);
  assert.deepEqual(await readRecord(home), [second.artifact]);
});

test('list: every artifact, latest first; another file with the same name gets its own name', async () => {
  const vercel = fakeVercel();
  const home = folder();
  const one = htmlFile('report.html', 'one');
  const two = htmlFile('report.html', 'two');
  await publishArtifact(one, { home, env: vercel.env, now: at('2026-12-19T12:00:00.000Z') });
  await publishArtifact(two, { home, env: vercel.env, now: at('2026-12-19T12:05:00.000Z') });

  const listed = await listArtifacts(home);

  assert.deepEqual(listed.map((artifact) => [artifact.name, artifact.source, artifact.project.name]), [
    ['report-2', two, 'bellox-report-2'],
    ['report', one, 'bellox-report'],
  ]);
  assert.deepEqual(await listArtifacts(folder()), [], 'no record yet: an empty list');
});

test('a missing path, a file that is not HTML, or a damaged record stops before vercel runs', async () => {
  const vercel = fakeVercel();
  const home = folder();
  await assert.rejects(publishArtifact(htmlFile('notes.txt', 'x'), { home, env: vercel.env }), { name: 'ArtifactError', code: 'invalid' });
  await assert.rejects(publishArtifact(join(home, 'none.html'), { home, env: vercel.env }), { name: 'ArtifactError', code: 'not-found' });
  mkdirSync(join(home, 'artifacts'));
  writeFileSync(recordPath(home), '{damaged');
  await assert.rejects(publishArtifact(htmlFile('a.html', 'a'), { home, env: vercel.env }), { name: 'ArtifactError', code: 'invalid' });
  assert.equal(readFileSync(recordPath(home), 'utf8'), '{damaged', 'a damaged record is never reset');
  assert.deepEqual(vercel.calls(), []);
});

test('publish uploads nothing when vercel is missing, too old or signed out', async () => {
  const home = folder();
  const page = htmlFile('a.html', 'a');
  await assert.rejects(publishArtifact(page, { home, env: { PATH: folder() } }), { name: 'VercelError', code: 'missing' });
  for (const [settings, code] of [[{ version: '64.6.9' }, 'too-old'], [{ signedIn: false }, 'not-signed-in']]) {
    const vercel = fakeVercel(settings);
    await assert.rejects(publishArtifact(page, { home, env: vercel.env }), { name: 'VercelError', code });
    assert.deepEqual(vercel.state().deployments, []);
  }
  assert.equal(existsSync(recordPath(home)), false);
});

test('an artifact that comes back as a production deployment is reported and not recorded', async () => {
  const vercel = fakeVercel({ alwaysProduction: true });
  const home = folder();
  await assert.rejects(publishArtifact(htmlFile('a.html', 'a'), { home, env: vercel.env }), (error) => {
    assert.equal(error.code, 'failed');
    assert.match(error.message, /a production deployment, which can be public\. Remove it with `vercel remove https:\/\/bellox-a-/);
    return true;
  });
  assert.deepEqual(await readRecord(home), []);
});

test('the deployment link is read from the JSON document or from plain output', () => {
  assert.deepEqual(
    parseDeployOutput('{"status":"ready","deployment":{"id":"dpl_1","url":"site-x.vercel.app","environment":"preview"}}'),
    { url: 'https://site-x.vercel.app', id: 'dpl_1', target: 'preview' },
  );
  assert.deepEqual(
    parseDeployOutput('https://site-y.vercel.app\n'),
    { url: 'https://site-y.vercel.app', id: 'site-y.vercel.app', target: undefined },
  );
  assert.equal(parseDeployOutput('Error: nothing deployed'), undefined);
});

test('BellOx home is BELLOX_HOME_DIR when set, else ~/.bellox', () => {
  const custom = folder();
  assert.equal(belloxHome({ BELLOX_HOME_DIR: custom }), custom);
  assert.equal(belloxHome({ BELLOX_HOME_DIR: '~/elsewhere' }), join(homedir(), 'elsewhere'));
  assert.equal(belloxHome({}), join(homedir(), '.bellox'));
  assert.equal(recordPath(custom), join(custom, 'artifacts', 'artifacts.json'));
});
