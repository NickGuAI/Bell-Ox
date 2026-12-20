/** Exercise the command with a fake gwscli on PATH, placed the way npm installs gwscli on each system. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cli = fileURLToPath(new URL('../../bin/bellox.mjs', import.meta.url));
const fake = fileURLToPath(new URL('../google/testing/fake-gwscli.mjs', import.meta.url));
const owner = 'owner@example.com';
const folderType = 'application/vnd.google-apps.folder';
const profile = ['people', 'get_user_profile'];
const search = ['drive', 'search_files', `--query=title = 'BellOx' and mimeType = '${folderType}' and parentId = 'root' and owner = 'me' and trashed = false`, '--excludeContentSnippets'];
const create = ['drive', 'create_file', '--title=BellOx', '--parentId=root', `--contentMimeType=${folderType}`];
const get = (id: string) => ['drive', 'get_file_metadata', `--fileId=${id}`, '--excludeContentSnippets'];
const folder = (id: string) => ({ id, title: 'BellOx', mimeType: folderType, parentId: 'root', owner, trashed: false });
const signInStep = 'Install gwscli and sign in with: bellox setup google-workspace';
let directory: string;
let home: string;
let bin: string;
let state: string;

beforeEach(async () => {
  vi.resetModules();
  directory = await mkdtemp(path.join(tmpdir(), 'bellox-drive-'));
  home = path.join(directory, 'bellox-home');
  bin = path.join(directory, 'bin');
  state = path.join(directory, 'state');
  for (const folder of [home, bin, state]) await mkdir(folder, { recursive: true });
  if (process.platform === 'win32') {
    // npm's gwscli.cmd needs a shell; the adapter runs the launcher behind it with Node.
    await writeFile(path.join(bin, 'gwscli.cmd'), '@exit /b 1\r\n');
    const launcher = path.join(bin, 'node_modules', '@googleworkspace', 'gwscli', 'bin');
    await mkdir(launcher, { recursive: true });
    await writeFile(path.join(launcher, 'gwscli.js'), `import(${JSON.stringify(pathToFileURL(fake).href)});\n`);
  } else {
    await writeFile(path.join(bin, 'gwscli'), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
    await chmod(path.join(bin, 'gwscli'), 0o755);
  }
  await scenario({});
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

/** gwscli's replies by command; it is signed in as the owner unless a test says otherwise. */
async function scenario(replies: Record<string, unknown>) {
  await writeFile(path.join(state, 'scenario.json'), JSON.stringify({ 'people get_user_profile': { stdout: { emailAddress: owner, name: 'Owner' } }, ...replies }));
}

async function calls(): Promise<string[][]> {
  const file = path.join(state, 'calls.jsonl');
  return existsSync(file) ? (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)) : [];
}

/** The saved folder, in the BellOx home, where backups read it too. */
const recordPath = () => path.join(home, 'google', 'drive-folder.json');
const record = async () => JSON.parse(await readFile(recordPath(), 'utf8'));
async function save(saved: { account: string; id: string; name: string }) {
  await mkdir(path.dirname(recordPath()), { recursive: true });
  await writeFile(recordPath(), JSON.stringify(saved));
}

async function run(args: string[], extra: Record<string, string> = {}) {
  for (const [key, value] of Object.entries({ BELLOX_HOME_DIR: home, PATH: bin, FAKE_GWSCLI_DIR: state, ...extra })) vi.stubEnv(key, value);
  const output: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((value) => { output.push(String(value)); });
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  let stderr = '';
  try {
    const { handleDriveCommand } = await import('./drive');
    await handleDriveCommand(args);
  } catch (error) {
    stderr = String(error);
    process.exitCode = 1;
  }
  const status = Number(process.exitCode ?? 0);
  process.exitCode = previousExitCode;
  log.mockRestore();
  return { status, stdout: output.join('\n'), stderr };
}

/** What other commands read: the selection behind the command's record. */
async function selection() {
  const { readGoogleSelection } = await import('@/google/managedFolder');
  return readGoogleSelection(home);
}

async function runJson(args: string[], extra: Record<string, string> = {}) {
  const result = await run([...args, '--json'], extra);
  return { status: result.status, report: JSON.parse(result.stdout) };
}

describe('drive', () => {
  it('shows that no folder is recorded, without calling gwscli', async () => {
    expect(await runJson(['show'])).toEqual({ status: 0, report: { name: 'BellOx', id: null, link: null, account: null } });
    expect((await run(['show'])).stdout).toBe('BellOx: no folder is recorded yet. Run: bellox drive ensure --account EMAIL\nAccount: not recorded');
    expect(await selection()).toMatchObject({ ok: false, error: { kind: 'not-set-up' } });
    expect(await calls()).toEqual([]);
  });

  it('creates the folder for the chosen account, then reuses it by ID with the saved account', async () => {
    await scenario({
      'drive search_files': { stdout: { files: [] } },
      'drive create_file': { stdout: folder('fixture-folder') },
      'drive get_file_metadata': { stdout: folder('fixture-folder') },
    });
    const receipt = { name: 'BellOx', id: 'fixture-folder', link: 'https://drive.google.com/drive/folders/fixture-folder', account: owner };
    expect(await runJson(['ensure', '--account', owner])).toEqual({ status: 0, report: { ...receipt, created: true } });
    expect(await record()).toEqual({ account: owner, id: 'fixture-folder', name: 'BellOx' });
    expect(await selection()).toMatchObject({ ok: true, value: { account: owner, folder: { id: 'fixture-folder', name: 'BellOx' } } });
    expect(await runJson(['ensure'])).toEqual({ status: 0, report: { ...receipt, created: false } });
    expect(await calls()).toEqual([profile, search, create, profile, get('fixture-folder')]);
    expect((await runJson(['show'])).report).toEqual(receipt);
    expect((await run(['show'])).stdout).toBe(`BellOx\nID: fixture-folder\n${receipt.link}\nAccount: ${owner}`);
    expect(await calls()).toHaveLength(5);
  });

  it('switches to a newly chosen account and saves the folder of that account', async () => {
    await save({ account: 'previous@example.com', id: 'fixture-previous', name: 'BellOx' });
    await scenario({ 'drive search_files': { stdout: { files: [folder('fixture-folder')] } } });
    expect((await runJson(['ensure', '--account', ` ${owner} `])).report).toMatchObject({ id: 'fixture-folder', account: owner, created: false });
    expect(await record()).toEqual({ account: owner, id: 'fixture-folder', name: 'BellOx' });
    expect(await calls()).toEqual([profile, search]);
  });

  it('lists every match and saves nothing when two folders are named BellOx', async () => {
    await scenario({ 'drive search_files': { stdout: { files: [folder('fixture-one'), folder('fixture-two')] } } });
    const { status, report } = await runJson(['ensure', '--account', owner]);
    expect(status).toBe(1);
    expect(report.error).toContain('(fixture-one, fixture-two)');
    expect(report.error).toContain('\nRename, move or delete all but one of them, then try again.');
    expect(report.matches.map((match: { id: string }) => match.id)).toEqual(['fixture-one', 'fixture-two']);
    const text = await run(['ensure', '--account', owner]);
    expect(text.status).toBe(1);
    expect(text.stdout).toContain('\nBellOx\tfixture-two\thttps://drive.google.com/drive/folders/fixture-two');
    expect(existsSync(recordPath())).toBe(false);
    expect(await calls()).toEqual([profile, search, profile, search]);
  });

  it('runs nothing until an account is chosen', async () => {
    expect(await runJson(['ensure'])).toEqual({
      status: 1,
      report: { error: 'No Google account is selected for BellOx, so nothing was run.\nChoose the Google account: bellox drive ensure --account EMAIL' },
    });
    expect((await run(['ensure'])).stderr).toContain('bellox drive ensure --account EMAIL');
    expect(await calls()).toEqual([]);
  });

  it('refuses to run when gwscli is signed in as another account, and keeps the saved folder', async () => {
    const saved = { account: 'saved@example.com', id: 'fixture-saved', name: 'BellOx' };
    await save(saved);
    expect((await runJson(['ensure'])).report.error).toBe('gwscli is signed in as owner@example.com, but BellOx uses saved@example.com.\n'
      + 'Run gwscli auth logout, then sign in again as the account BellOx uses.');
    expect(await calls()).toEqual([profile]);
    expect(await record()).toEqual(saved);
  });

  it.each([
    ['not installed', { PATH: path.join(tmpdir(), 'bellox-no-such-folder') }, 'gwscli was not found on PATH.'],
    ['not signed in', {}, 'failed to obtain token source: no valid cached token found.'],
  ])('names the setup step when gwscli is %s, and keeps the saved folder', async (_, extra, message) => {
    const saved = { account: owner, id: 'fixture-saved', name: 'BellOx' };
    await save(saved);
    await scenario({ 'people get_user_profile': { stderr: 'Error: failed to obtain token source: no valid cached token found.', code: 1 } });
    expect((await runJson(['ensure'], extra)).report.error).toBe(`${message}\n${signInStep}`);
    expect(await record()).toEqual(saved);
  });

  it('reports a damaged record for show and ensure, calls nothing, and leaves it as it is', async () => {
    await mkdir(path.dirname(recordPath()), { recursive: true });
    await writeFile(recordPath(), '{"id": 1}');
    for (const args of [['show'], ['ensure', '--account', owner]]) {
      const { status, report } = await runJson(args);
      expect(status).toBe(1);
      expect(report.error).toMatch(/^BellOx could not read its Google selection: .*\nFix or delete .*drive-folder\.json, then run: bellox drive ensure --account EMAIL$/s);
    }
    expect(await calls()).toEqual([]);
    expect(await readFile(recordPath(), 'utf8')).toBe('{"id": 1}');
  });

  it('rejects set, a misplaced or empty --account, and unknown actions, without calling gwscli', async () => {
    expect((await runJson(['set', '--id', 'fixture-folder'])).report.error).toBe('BellOx does not let you choose its folder. Run: bellox drive ensure');
    expect((await runJson(['show', '--account', owner])).report.error).toBe('Usage: bellox drive show [--json]');
    expect((await runJson(['ensure', '--account', ' '])).report.error).toBe('Usage: bellox drive ensure [--account EMAIL] [--json]');
    expect(await runJson(['rename'])).toEqual({ status: 1, report: { error: 'Unknown drive command: rename' } });
    expect(await calls()).toEqual([]);
  });

  // This starts the built CLI; Windows runner load can make process startup
  // exceed the ordinary five-second unit-test budget.
  it('documents both actions in the built help and the shared guide, and no guidance names context-folder', async () => {
    const result = spawnSync(process.execPath, [cli, 'drive', '--help'], {
      env: { ...process.env, HOME: directory, BELLOX_HOME_DIR: home }, encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(0);
    for (const usage of ['bellox drive show [--json]', 'bellox drive ensure [--account EMAIL] [--json]']) expect(result.stdout).toContain(usage);
    expect(result.stdout).not.toContain('set --id');
    const read = (file: string) => readFile(new URL(file, import.meta.url), 'utf8');
    const guide = await read('../agentContext/sharedKnowledgeTemplates.ts');
    for (const command of ['bellox drive show --json', 'bellox drive ensure --account EMAIL --json']) expect(guide).toContain(command);
    expect(guide).not.toMatch(/\bgog\b/);
    // The command was renamed from context-folder: the router, the hints and what agents read name only bellox drive.
    // Credentials sends the User to it before first use: every file in its folder, and its guide, names the new command.
    const credentials = (await readdir(new URL('../credentials/', import.meta.url), { withFileTypes: true }))
      .filter((entry) => entry.isFile()).map((entry) => `../credentials/${entry.name}`);
    expect(credentials).toContain('../credentials/command.ts');
    for (const file of ['../index.ts', '../google/managedFolder.ts', '../agentContext/sharedKnowledgeTemplates.ts',
      '../agentContext/defaultAssistantTemplate.ts', '../../skills/bellox-google-workspace/SKILL.md',
      ...credentials, '../../../../docs/CREDENTIALS.md']) {
      expect(await read(file), file).not.toContain('context-folder');
    }
  }, process.platform === 'win32' ? 15_000 : 5_000);
});
