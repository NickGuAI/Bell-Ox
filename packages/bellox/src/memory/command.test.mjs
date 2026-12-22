import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { handleStandaloneCommand } from '../../dist/native/roleCommandsRouter.js';
import { ensureRoleFolder } from '../../dist/memory/roles.js';
import { createCredentialStore } from '../../dist/credentials/store.js';
import { fileStore } from '../../dist/google/managedFolder.js';
import { fakeCredentialsGoogle } from '../credentials/fake.mjs';
import { fakeGitHub } from '../archive/fake-github.mjs';

const settings = { owner: 'example-org', repository: 'archive-a', category: 'Q&A', credentialName: 'archive-token', googleAccount: 'owner@example.com',
  memory: { repository: 'example-org/archive-a', labels: ['pm/example'] } };
async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'bellox-memory-command-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(join(home, 'archive.json'), JSON.stringify(settings));
  const paths = await ensureRoleFolder(home, { id: 'example', name: 'Fixture project', role: 'Project manager', workspace: home });
  await writeFile(paths.working, 'Keep the principle.\nRetries: exactly three.\n');
  await writeFile(paths.longTerm, 'Keep the repeated rule.\n');
  const google = fakeCredentialsGoogle();
  const folderStore = fileStore(join(home, 'google', 'drive-folder.json'));
  await createCredentialStore({ gwscli: google.gwscli, folderStore, keyPath: join(home, 'credentials.key') }).add('archive-token', 'fixture-token-broad');
  const fake = await fakeGitHub(t);
  return { home, paths, google, fake };
}

test('bellox memory archive succeeds through the public router, actual configured client and encrypted credential store', async t => {
  const f = await fixture(t);
  const out = [];
  t.mock.method(console, 'log', value => out.push(value));
  let providerCalls = 0;
  const code = await handleStandaloneCommand(['memory', 'archive', 'example', '--json'], {
    home: f.home, gwscli: f.google.gwscli, fetch: f.fake.fetch,
    agent: async prompt => {
      providerCalls++;
      assert.ok(f.fake.state.calls.some(call => call.operationName === 'ArchiveScope'));
      assert.match(prompt, /"n":2,"text":"Retries: exactly three/);
      return JSON.stringify({ topics: [{ title: 'Retry settings', summary: 'Exact retry count', label: 'pm/example',
        lines: [{ file: 'working', line: 2, prefix: 'Retries: exactly three.' }] }] });
    },
  });
  assert.equal(code, 0);
  assert.equal(providerCalls, 1);
  assert.equal(JSON.parse(out[0]).state, 'complete');
  assert.match(await readFile(f.paths.working, 'utf8'), /^- UWA #1 \| Retry settings \| covers: Exact retry count/);
  assert.doesNotMatch(await readFile(f.paths.working, 'utf8'), /Retries: exactly three/);
  assert.match(f.fake.state.repositories[0].discussions[0].body, /Retries: exactly three/);
  assert.ok(f.fake.state.calls.every(call => call.access === 'broad'));
  assert.equal(JSON.stringify(f.google.state).includes('fixture-token-broad'), false);
});

test('the public memory router prints safe archive setup and scope refusals before a provider starts', async t => {
  const f = await fixture(t);
  const out = [];
  t.mock.method(console, 'log', value => out.push(value));
  const io = { home: f.home, gwscli: f.google.gwscli, fetch: f.fake.fetch, agent: async () => assert.fail('provider before preflight') };
  f.fake.state.repositories[0].isPrivate = false;
  f.fake.state.repositories[0].visibility = 'PUBLIC';
  assert.equal(await handleStandaloneCommand(['memory', 'archive', 'example', '--json'], io), 1);
  assert.equal(JSON.parse(out.pop()).code, 'not-private');
  await rm(join(f.home, 'archive.json'));
  assert.equal(await handleStandaloneCommand(['memory', 'archive', 'example', '--json'], io), 1);
  const failure = JSON.parse(out.pop());
  assert.equal(failure.code, 'setup-required');
  assert.match(failure.error, /archive.json/);
  assert.doesNotMatch(failure.error, /Saved memory was kept/);
  assert.match(await readFile(f.paths.working, 'utf8'), /Retries: exactly three/);
});
