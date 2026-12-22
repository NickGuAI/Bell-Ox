import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readArchiveConfig, type ArchiveConfig } from '../archive/command.js';
import { handleCredentialsCommand } from '../credentials/command.js';
import { createCredentialStore } from '../credentials/store.js';
import { createGwscli } from '../google/gwscli.js';
import { managedFolderStore } from '../google/managedFolder.js';
import { configureArchiveFromSetup } from './archiveSetup.js';

const seams = vi.hoisted(() => ({ list: vi.fn(), add: vi.fn(), token: `ghp_${'x'.repeat(36)}` }));
vi.mock('../credentials/command.js', () => ({ handleCredentialsCommand: seams.add }));
vi.mock('../credentials/store.js', async importOriginal => ({
  ...await importOriginal<typeof import('../credentials/store.js')>(),
  createCredentialStore: vi.fn(() => ({
    list: seams.list,
    async withValues<T>(mapping: ReadonlyMap<string, string>, use: (values: Record<string, string>) => Promise<T>): Promise<T> {
      expect([...mapping.values()]).toEqual(['uwa-github']);
      return use({ OXBELL_ARCHIVE_TOKEN: seams.token });
    },
  })),
}));
vi.mock('../google/gwscli.js', () => ({ createGwscli: vi.fn(({ account }: { account: string }) => ({ account })) }));

const config: ArchiveConfig = { owner: 'example-org', repository: 'archive', category: 'Q&A',
  credentialName: 'uwa-github', googleAccount: 'owner@example.com' };
const initial = ['yes', 'yes', 'example-org/archive', 'Q&A', 'uwa-github'];
let home: string;
let fetchMock: ReturnType<typeof vi.fn>;
let isPrivate: boolean;
let answerable: boolean;
beforeEach(async () => {
  vi.clearAllMocks();
  seams.list.mockReset().mockResolvedValue(['uwa-github']);
  seams.add.mockReset().mockResolvedValue(0);
  home = await mkdtemp(join(tmpdir(), 'oxbell-archive-setup-'));
  await managedFolderStore(home).write({ account: 'owner@example.com', id: 'folder-1', name: 'OxBell' });
  isPrivate = true; answerable = true;
  fetchMock = vi.fn(async (_url: string, input: RequestInit) => {
    const body = JSON.parse(String(input.body));
    expect(body.query).not.toContain('mutation');
    expect(body.variables).toMatchObject({ owner: 'example-org', name: 'archive' });
    return new Response(JSON.stringify({ data: { repository: {
      id: 'repo-id', nameWithOwner: 'example-org/archive', isPrivate, visibility: isPrivate ? 'PRIVATE' : 'PUBLIC',
      discussionCategories: { nodes: [{ id: 'category-id', name: 'Q&A', isAnswerable: answerable }], pageInfo: { hasNextPage: false } },
    } } }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(async () => { vi.unstubAllGlobals(); await rm(home, { recursive: true, force: true }); });

async function wizard(answers: Array<string | Error>, fails = false) {
  const messages: string[] = [];
  const ask = vi.fn(async (prompt: string) => {
    messages.push(prompt);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    if (next === undefined) throw new Error('Unexpected prompt');
    return next;
  });
  const work = configureArchiveFromSetup(home, { ask, notice: text => messages.push(text) });
  if (fails) await expect(work).rejects.toMatchObject({ code: 'archive-setup-incomplete' });
  else await work;
  expect(messages.join('\n')).not.toContain(seams.token);
  expect(messages.join('\n')).not.toContain(home);
  expect((await readdir(home)).some(name => name.startsWith('.archive-setup-'))).toBe(false);
  return { ask, text: messages.join('\n') };
}

describe('optional archive setup', () => {
  it.each([[''], ['yes', 'no'], ['yes', 'yes', 'cancel']])('leaves local setup untouched when declined: %j', async (...answers) => {
    const result = await wizard(answers);
    await expect(readFile(join(home, 'archive.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(createCredentialStore).not.toHaveBeenCalled();
    expect(handleCredentialsCommand).not.toHaveBeenCalled();
    expect(result.text).toContain('local memory jobs and Drive');
  });

  it('validates private scope and the selected credential while keeping declined memory local', async () => {
    const result = await wizard([...initial, 'no']);
    expect(await readArchiveConfig(home)).toEqual(config);
    expect((await stat(join(home, 'archive.json'))).mode & 0o777).toBe(0o600);
    expect(createGwscli).toHaveBeenCalledWith({ account: 'owner@example.com' });
    expect(createCredentialStore).toHaveBeenCalledWith(expect.objectContaining({
      readOnly: true, selectedFolder: { id: 'folder-1', name: 'OxBell' }, keyPath: join(home, 'credentials.key'),
    }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(handleCredentialsCommand).not.toHaveBeenCalled();
    expect(result.text).toContain('GitHub memory archival and retrieval are off');
    expect(await readFile(join(home, 'archive.json'), 'utf8')).not.toContain(seams.token);
  });

  it.each(['yes', 'no'])('records exact repository and labels only with explicit memory consent: %s', async consent => {
    const result = await wizard([...initial, 'yes', 'global,pm/example', consent]);
    expect((await readArchiveConfig(home)).memory).toEqual(consent === 'yes'
      ? { repository: 'example-org/archive', labels: ['global', 'pm/example'] } : undefined);
    expect(result.text).toContain('Allow ongoing memory uploads to example-org/archive only for labels global, pm/example?');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reuses validated configuration and existing memory consent without rewriting it', async () => {
    const existing = `${JSON.stringify({ ...config, memory: { repository: 'example-org/archive', labels: ['global'] } })}\n`;
    await writeFile(join(home, 'archive.json'), existing, { mode: 0o600 });
    const result = await wizard(['yes']);
    expect(await readFile(join(home, 'archive.json'), 'utf8')).toBe(existing);
    expect(result.ask).toHaveBeenCalledTimes(1);
    expect(result.text).toContain('Existing memory-upload consent is unchanged');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(handleCredentialsCommand).not.toHaveBeenCalled();
  });

  it('refuses malformed saved settings without accessing credentials or overwriting them', async () => {
    const existing = '{"owner":"example-org","token":"do-not-echo"}';
    await writeFile(join(home, 'archive.json'), existing);
    const result = await wizard(['yes'], true);
    expect(await readFile(join(home, 'archive.json'), 'utf8')).toBe(existing);
    expect(result.text).not.toContain('do-not-echo');
    expect(createCredentialStore).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['public', 'not-answerable'])('does not save a config rejected by real archive validation: %s', async failure => {
    if (failure === 'public') isPrivate = false; else answerable = false;
    await wizard([...initial], true);
    await expect(readFile(join(home, 'archive.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uses only the official hidden-input command after credential consent and never passes a token', async () => {
    seams.list.mockResolvedValue([]);
    await wizard([...initial, 'yes', 'no']);
    expect(handleCredentialsCommand).toHaveBeenCalledWith(['add', 'uwa-github'], {
      home, print: expect.any(Function), error: expect.any(Function),
    });
    expect(await readArchiveConfig(home)).toEqual(config);
    expect(JSON.stringify(vi.mocked(handleCredentialsCommand).mock.calls)).not.toContain(seams.token);
  });

  it('does not create a credential when consent is declined', async () => {
    seams.list.mockResolvedValue([]);
    await wizard([...initial, 'no']);
    expect(handleCredentialsCommand).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(readFile(join(home, 'archive.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects pasted secrets and wildcard memory scope without persisting or repeating either', async () => {
    const result = await wizard([...initial.slice(0, -1), seams.token, 'uwa-github', 'yes', 'pm/*', 'global', 'yes']);
    expect(await readArchiveConfig(home)).toEqual({ ...config, memory: { repository: 'example-org/archive', labels: ['global'] } });
    expect(result.text).not.toContain('pm/*');
    expect(await readFile(join(home, 'archive.json'), 'utf8')).not.toContain(seams.token);
  });

  it('surfaces cancellation and credential-save failure as incomplete without saving configuration', async () => {
    await wizard(['yes', 'yes', new Error(`${home}: ${seams.token}`)], true);
    seams.list.mockResolvedValue([]);
    seams.add.mockResolvedValue(1);
    await wizard([...initial, 'yes'], true);
    await expect(readFile(join(home, 'archive.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
