import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { ensureManagedFolder, fileStore, MANAGED_FOLDER_QUERY, managedFolderStore, readGoogleSelection } from '../../dist/google/managedFolder.js';
import { OWNER, PROFILE, cleanup, failure, fakeGwscli, temporaryDirectory } from './testing/fake.mjs';

after(cleanup);
const SEARCH = ['drive', 'search_files', `--query=${MANAGED_FOLDER_QUERY}`, '--excludeContentSnippets'];
const CREATE = ['drive', 'create_file', '--title=BellOx', '--parentId=root', '--contentMimeType=application/vnd.google-apps.folder'];
const GET_F1 = ['drive', 'get_file_metadata', '--fileId=F1', '--excludeContentSnippets'];
const SAVED_F1 = { account: OWNER, id: 'F1', name: 'BellOx' };
const folder = (id, extra = {}) => ({ id, title: 'BellOx', mimeType: 'application/vnd.google-apps.folder', parentId: 'root', owner: OWNER, trashed: false, viewUrl: `https://example.com/folders/${id}`, ...extra });

/** A fake gwscli, a store in a fresh home, and ensure() over both. `account: null` selects none. */
async function setup(scenario, { saved, account = OWNER } = {}) {
  const path = join(temporaryDirectory(), 'google', 'drive-folder.json');
  const store = fileStore(path);
  if (saved) await store.write(saved);
  const fake = fakeGwscli(scenario, { account: account ?? undefined });
  return { ...fake, path, store, ensure: () => ensureManagedFolder(fake.gwscli, store) };
}

describe('the managed BellOx folder', () => {
  it('is looked up only at the top of My Drive, by name, among folders this account owns', () => {
    assert.equal(MANAGED_FOLDER_QUERY, "title = 'BellOx' and mimeType = 'application/vnd.google-apps.folder' and parentId = 'root' and owner = 'me' and trashed = false");
  });

  it('is created when none exists, and saved with its account', async () => {
    const { ensure, calls, store } = await setup({ 'drive search_files': { stdout: { files: [] } }, 'drive create_file': { stdout: folder('F1') } });
    assert.deepEqual(await ensure(), { ok: true, value: { folder: { ...SAVED_F1, viewUrl: folder('F1').viewUrl }, created: true } });
    assert.deepEqual(calls(), [PROFILE, SEARCH, CREATE]);
    assert.deepEqual(await store.read(), SAVED_F1);
  });

  it('is reused by its saved ID on the next run: nothing is searched or created', async () => {
    const { ensure, calls } = await setup({ 'drive search_files': { stdout: { files: [] } }, 'drive create_file': { stdout: folder('F1') }, 'drive get_file_metadata': { stdout: folder('F1') } });
    await ensure();
    assert.deepEqual(await ensure(), { ok: true, value: { folder: { ...SAVED_F1, viewUrl: folder('F1').viewUrl }, created: false } });
    assert.deepEqual(calls(), [PROFILE, SEARCH, CREATE, GET_F1]);
  });

  it('adopts the one existing folder instead of creating another', async () => {
    const { ensure, calls, store } = await setup({ 'drive search_files': { stdout: { files: [folder('F7')] } } });
    const result = await ensure();
    assert.deepEqual([result.ok, result.value.folder.id, result.value.created], [true, 'F7', false]);
    assert.deepEqual(calls(), [PROFILE, SEARCH]);
    assert.deepEqual(await store.read(), { account: OWNER, id: 'F7', name: 'BellOx' });
  });

  it('refuses to choose when two folders match, and changes nothing', async () => {
    const { ensure, calls, store } = await setup({ 'drive search_files': { stdout: { files: [folder('F1'), folder('F2')] } } });
    const result = await ensure();
    assert.equal(failure(result).kind, 'duplicate-folders');
    assert.match(result.error.message, /F1, F2/);
    assert.deepEqual(result.matches.map((match) => match.id), ['F1', 'F2']);
    assert.deepEqual(calls(), [PROFILE, SEARCH]);
    assert.equal(await store.read(), undefined);
  });

  it('runs nothing without a selected account', async () => {
    const { ensure, calls, store } = await setup({}, { account: null });
    assert.equal(failure(await ensure()).kind, 'no-account');
    assert.deepEqual(calls(), []);
    assert.equal(await store.read(), undefined);
  });

  it('ignores a folder saved for another account', async () => {
    const { ensure, calls, store } = await setup({ 'drive search_files': { stdout: { files: [folder('F9')] } } }, { saved: { ...SAVED_F1, account: 'other@example.com' } });
    assert.equal((await ensure()).value.folder.id, 'F9');
    assert.deepEqual(calls(), [PROFILE, SEARCH]);
    assert.deepEqual(await store.read(), { account: OWNER, id: 'F9', name: 'BellOx' });
  });

  for (const [state, reply] of [
    ['deleted', { stderr: 'Error: NOT_FOUND: File not found: F1.', code: 1 }],
    ['in the trash', { stdout: folder('F1', { trashed: true }) }],
  ]) {
    it(`is found or created again when the saved folder is ${state}, and names the one it replaces`, async () => {
      const { ensure, calls } = await setup({ 'drive get_file_metadata': reply, 'drive search_files': { stdout: { files: [] } }, 'drive create_file': { stdout: folder('F2') } }, { saved: SAVED_F1 });
      const { value } = await ensure();
      assert.deepEqual([value.folder.id, value.created, value.replaced], ['F2', true, 'F1']);
      assert.deepEqual(calls(), [PROFILE, GET_F1, SEARCH, CREATE]);
    });
  }

  for (const [kind, stderr] of [
    ['no-access', 'Error: PERMISSION_DENIED'],
    ['rate-limited', 'Error: RESOURCE_EXHAUSTED'],
    ['not-signed-in', 'Error: failed to obtain token source'],
  ]) {
    it(`keeps the saved folder when checking it fails with ${kind}`, async () => {
      const { ensure, calls, store } = await setup({ 'drive get_file_metadata': { stderr, code: 1 } }, { saved: SAVED_F1 });
      assert.equal(failure(await ensure()).kind, kind);
      assert.deepEqual(calls(), [PROFILE, GET_F1]);
      assert.deepEqual(await store.read(), SAVED_F1);
    });
  }
});

describe('fileStore', () => {
  it('reads nothing before the first save, then what was saved, from a file only its owner can read', async () => {
    const path = join(temporaryDirectory(), 'nested', 'drive-folder.json');
    const store = fileStore(path);
    assert.equal(await store.read(), undefined);
    await store.write(SAVED_F1);
    assert.deepEqual(await store.read(), SAVED_F1);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), SAVED_F1);
    if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
  });

  it('reports a damaged record instead of replacing it, before any Google call', async () => {
    const { ensure, path, calls } = await setup({}, { saved: SAVED_F1 });
    writeFileSync(path, '{"id": 1}');
    assert.equal(failure(await ensure()).kind, 'failed');
    assert.deepEqual(calls(), []);
    assert.equal(readFileSync(path, 'utf8'), '{"id": 1}');
  });
});

describe('readGoogleSelection', () => {
  it('is not set up before the folder is first saved', async () => {
    const home = temporaryDirectory();
    const result = await readGoogleSelection(home);
    assert.equal(failure(result).kind, 'not-set-up');
    assert.equal(result.error.hint, 'Run bellox setup google-workspace, then: bellox context-folder ensure --account EMAIL');
  });

  it('returns the saved account and folder, with the record that ensureManagedFolder keeps', async () => {
    const home = temporaryDirectory();
    const { gwscli, calls } = fakeGwscli({ 'drive search_files': { stdout: { files: [] } }, 'drive create_file': { stdout: folder('F1') }, 'drive get_file_metadata': { stdout: folder('F1') } });
    await ensureManagedFolder(gwscli, managedFolderStore(home));
    const { ok, value } = await readGoogleSelection(home);
    assert.deepEqual([ok, value.account, value.folder], [true, OWNER, { id: 'F1', name: 'BellOx' }]);
    assert.deepEqual(JSON.parse(readFileSync(join(home, 'google', 'drive-folder.json'), 'utf8')), SAVED_F1);
    // A command hands the record back to ensureManagedFolder, which reuses the folder by its ID.
    assert.equal((await ensureManagedFolder(gwscli, value.store)).value.created, false);
    assert.deepEqual(calls(), [PROFILE, SEARCH, CREATE, GET_F1]);
  });

  it('reports a damaged record as failed and leaves it as it is', async () => {
    const home = temporaryDirectory();
    await managedFolderStore(home).write(SAVED_F1);
    const path = join(home, 'google', 'drive-folder.json');
    writeFileSync(path, '{"id": 1}');
    const error = failure(await readGoogleSelection(home));
    assert.equal(error.kind, 'failed');
    assert.ok(error.hint.includes(path));
    assert.equal(readFileSync(path, 'utf8'), '{"id": 1}');
  });
});

