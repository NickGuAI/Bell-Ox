import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { handleCredentialsCommand } from '../../dist/credentials/command.js';
import { managedFolderStore } from '../../dist/google/managedFolder.js';
import { fakeCredentialsGoogle } from './fake.mjs';

async function fixture(t) {
  const home = await mkdtemp(join(process.cwd(), '.credential-selection-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const fake = fakeCredentialsGoogle();
  const folder = { account: fake.gwscli.account, id: 'selected-folder', name: 'Renamed folder' };
  const createGwscli = ({ account }) => {
    assert.equal(account, folder.account);
    return fake.gwscli;
  };
  return { ...fake, home, folder, createGwscli };
}

async function invoke(args, io) {
  const stdout = []; const stderr = [];
  const code = await handleCredentialsCommand(args, { ...io, print: (text) => stdout.push(text), error: (text) => stderr.push(text) });
  return { code, stdout, stderr };
}

test('all credential actions use the saved selection and search only within its folder', async (t) => {
  const f = await fixture(t);
  const selectionStore = managedFolderStore(f.home);
  await selectionStore.write(f.folder);
  const secret = randomBytes(32).toString('hex');
  const io = { home: f.home, createGwscli: f.createGwscli, stdin: async () => secret };
  assert.deepEqual(await invoke(['add', 'example', '--json'], io), { code: 0, stdout: ['{"added":true}'], stderr: [] });
  assert.deepEqual(await invoke(['list', '--json'], io), { code: 0, stdout: ['{"names":["example"]}'], stderr: [] });
  const run = await invoke(['run', '--json', '--env', 'VALUE=example', '--env', 'COPY=example', '--', process.execPath, '-e',
    'process.exit(process.env.VALUE && process.env.VALUE === process.env.COPY ? 7 : 9)'], io);
  assert.deepEqual(run, { code: 7, stdout: ['{"exitCode":7}'], stderr: [] });
  assert.deepEqual(await invoke(['remove', 'example', '--json'], io), { code: 0, stdout: ['{"removed":true}'], stderr: [] });
  const searches = f.state.calls.filter(({ command }) => command === 'search_files');
  assert.equal(searches.length, 4);
  assert.ok(searches.every(({ flags }) => flags.query.startsWith("parentId = 'selected-folder' and title = 'credentials'")));
  assert.ok(f.state.calls.filter(({ command }) => command === 'get_file_metadata').every(({ flags }) => flags.fileId === f.folder.id));
  assert.equal(f.state.calls.filter(({ command, flags }) => command === 'get_file_permissions' && flags.fileId === f.folder.id).length, 4);
  const creates = f.state.calls.filter(({ command }) => command === 'create_file');
  assert.equal(creates.length, 1);
  assert.equal(creates[0].flags.parentId, f.folder.id);
  assert.equal(creates[0].flags.contentMimeType, 'application/vnd.google-apps.spreadsheet');
  assert.equal(JSON.stringify(f.state).includes(secret), false);
  assert.deepEqual(await selectionStore.read(), f.folder);
});

for (const damaged of [false, true]) {
  test(`all actions stop before Google or value input for ${damaged ? 'damaged' : 'missing'} selection`, async (t) => {
    const { home } = await fixture(t);
    const raw = randomBytes(32).toString('hex');
    const record = join(home, 'google', 'drive-folder.json');
    if (damaged) {
      await mkdir(join(home, 'google'));
      await writeFile(record, raw);
    }
    let adapters = 0; let reads = 0;
    const io = { home, createGwscli: () => { adapters += 1; throw new Error(raw); }, stdin: async () => { reads += 1; return raw; } };
    const message = damaged
      ? 'The saved Google selection could not be read or is damaged. Repair the Google selection record in the BellOx home, then run: bellox context-folder ensure --account EMAIL'
      : 'Google account and managed-folder setup are required. Run bellox setup google-workspace, then: bellox context-folder ensure --account EMAIL';
    for (const json of [false, true]) {
      const flags = json ? ['--json'] : [];
      for (const args of [
        ['add', 'example', ...flags], ['remove', 'example', ...flags], ['list', ...flags],
        ['run', ...flags, '--env', 'VALUE=example', '--', process.execPath, '-e', 'process.exit(99)'],
      ]) {
        const result = await invoke(args, io);
        assert.deepEqual(result, {
          code: 1,
          stdout: json ? [JSON.stringify({ error: message, code: damaged ? 'failed' : 'setup-required' })] : [],
          stderr: json ? [] : [`Error: ${message}`],
        });
        assert.equal(JSON.stringify(result).includes(raw), false);
        assert.equal(JSON.stringify(result).includes(home), false);
      }
    }
    assert.equal(adapters, 0);
    assert.equal(reads, 0);
    if (damaged) assert.ok(await readFile(record, 'utf8') === raw);
  });
}

test('an unavailable or trashed selected folder never triggers discovery or replacement', async (t) => {
  const f = await fixture(t);
  await managedFolderStore(f.home).write(f.folder);
  for (const response of [{ ok: false, error: { kind: 'not-found' } }, { ok: true, value: { id: f.folder.id, mimeType: 'application/vnd.google-apps.folder', trashed: true } }]) {
    const calls = [];
    const result = await invoke(['list', '--json'], {
      home: f.home,
      createGwscli: ({ account }) => ({ account, call: async (...args) => { calls.push(args); return response; } }),
    });
    assert.equal(result.code, 1);
    assert.equal(JSON.parse(result.stdout[0]).code, 'google-failed');
    assert.deepEqual(calls.map(([service, command]) => [service, command]), [['drive', 'get_file_metadata']]);
    assert.deepEqual(await managedFolderStore(f.home).read(), f.folder);
  }
});
