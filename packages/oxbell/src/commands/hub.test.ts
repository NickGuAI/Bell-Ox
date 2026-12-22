/** Runs oxbell hub through the built CLI's router, with a fake gwscli on PATH and a temporary OxBell home. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HUB_LAYOUT } from '../google/hubTemplate.js';

const cli = fileURLToPath(new URL('../../bin/oxbell.mjs', import.meta.url));
const fake = fileURLToPath(new URL('../google/testing/fake-gwscli.mjs', import.meta.url));
const owner = 'owner@example.com';
const link = 'https://docs.google.com/document/d/hub-fixture/edit';
const file = { id: 'hub-fixture', title: 'OxBell Hub', mimeType: 'application/vnd.google-apps.document', parentId: 'folder-fixture', trashed: false };
const tab = (tabId: string, title: string, content: string) => ({
  tabProperties: { tabId, title },
  documentTab: { body: { content: [{ sectionBreak: {} }, { startIndex: 1, paragraph: { elements: [{ startIndex: 1, textRun: { content } }] } }] } },
});
let revision = 0;
const read = (...tabs: unknown[]) => ({ stdout: { content: { documentId: 'hub-fixture', revisionId: `fixture-revision-${revision++}`, tabs } } });
const ids: Record<string, string> = { README: 't.0', 'Post Office': 't.1', Projects: 't.2', template: 't.3' };
const roots = HUB_LAYOUT.filter(page => !page.parent);
const empty = (page: (typeof HUB_LAYOUT)[number]) => tab(ids[page.title], page.title, '\n');
const filled = (page: (typeof HUB_LAYOUT)[number]) => {
  let at = 1;
  return { tabProperties: { tabId: ids[page.title], title: page.title }, documentTab: { body: { content: page.lines.map(line => {
    const owner = line.text === '{{OWNER}}';
    const block = { startIndex: at, paragraph: { elements: owner ? [
      { startIndex: at, person: { personProperties: { email: 'owner@example.com', name: 'Owner' } } },
      { startIndex: at + 1, textRun: { content: '\n' } },
    ] : [{ startIndex: at, textRun: { content: line.text + '\n' } }] } };
    at += owner ? 2 : line.text.length + 1;
    return block;
  }) } } };
};
let directory: string;
let home: string;
let bin: string;
let state: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'oxbell-hub-'));
  home = path.join(directory, 'oxbell-home');
  bin = path.join(directory, 'bin');
  state = path.join(directory, 'state');
  for (const folder of [home, bin, state]) await mkdir(folder, { recursive: true });
  if (process.platform === 'win32') {
    await writeFile(path.join(bin, 'gwscli.cmd'), '@exit /b 1\r\n');
    const launcher = path.join(bin, 'node_modules', '@googleworkspace', 'gwscli', 'bin');
    await mkdir(launcher, { recursive: true });
    await writeFile(path.join(launcher, 'gwscli.js'), `import(${JSON.stringify(pathToFileURL(fake).href)});\n`);
  } else {
    await writeFile(path.join(bin, 'gwscli'), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
    await chmod(path.join(bin, 'gwscli'), 0o755);
  }
  await writeFile(path.join(state, 'scenario.json'), JSON.stringify({
    'people get_user_profile': { stdout: { emailAddress: owner, name: 'Owner' } },
    'drive search_files': { stdout: { files: [] } },
    'drive create_file': { stdout: file },
    'drive get_file_metadata': { stdout: file },
    'docs read_doc': [read(tab('t.0', 'Tab 1', '\n')), read(empty(HUB_LAYOUT[0])), read(...roots.map(empty)),
      read(...roots.map(page => ({ ...empty(page), childTabs: HUB_LAYOUT.filter(child => child.parent === page.title).map(empty) }))),
      read(...roots.map(page => ({ ...filled(page), childTabs: HUB_LAYOUT.filter(child => child.parent === page.title).map(filled) })))],
    'docs update_doc': { stdout: { replies: [] } },
  }));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function oxbell(...args: string[]) {
  const result = spawnSync(process.execPath, [cli, 'hub', ...args], {
    env: { ...process.env, HOME: directory, OXBELL_HOME_DIR: home, PATH: bin, FAKE_GWSCLI_DIR: state }, encoding: 'utf8', timeout: 30_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json: () => JSON.parse(result.stdout) };
}

async function googleCalls(): Promise<string[]> {
  const log = path.join(state, 'calls.jsonl');
  if (!existsSync(log)) return [];
  return (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line).slice(0, 2).join(' ')).filter((command) => command !== 'people get_user_profile');
}

const record = () => path.join(home, 'google', 'hub.json');
async function chooseFolder() {
  await mkdir(path.join(home, 'google'), { recursive: true });
  await writeFile(path.join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: owner, id: 'folder-fixture', name: 'OxBell' }));
}

describe('oxbell hub', () => {
  it('names ensure and show in its help, and refuses other actions', () => {
    const help = oxbell('--help');
    expect(help.status, help.stderr).toBe(0);
    for (const usage of ['oxbell hub ensure [--json]', 'oxbell hub show [--json]']) expect(help.stdout).toContain(usage);
    expect(oxbell('copy', '--json')).toMatchObject({ status: 1 });
    expect(oxbell('copy', '--json').json()).toEqual({ error: 'Unknown hub command: copy. Run oxbell hub --help.' });
  }, 60_000);

  it('copies the Hub once the OxBell Drive folder is chosen, keeps it on a second ensure, and shows its link', async () => {
    const noHub = oxbell('show', '--json');
    expect(noHub.status).toBe(2);
    expect(noHub.json()).toEqual({ error: 'No OxBell Hub is recorded yet.', hint: 'Run oxbell hub ensure: it copies the Hub template into the OxBell Drive folder.' });
    const noFolder = oxbell('ensure', '--json');
    expect(noFolder.status).toBe(2);
    expect(noFolder.json()).toMatchObject({ state: 'needs-drive-folder', hint: 'Run oxbell drive ensure --account EMAIL, then oxbell hub ensure.' });
    expect(await googleCalls()).toEqual([]);

    await chooseFolder();
    const first = oxbell('ensure', '--json');
    expect(first.status, first.stderr).toBe(0);
    expect(first.json()).toEqual({ state: 'created', id: 'hub-fixture', account: owner, link });
    const second = oxbell('ensure');
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toBe(`OxBell Hub: ${link} (kept as it is)\nAccount: ${owner}\n`);
    expect(await googleCalls()).toEqual(['drive search_files', 'drive create_file', 'docs read_doc', 'docs update_doc', 'docs read_doc', 'docs update_doc', 'docs read_doc', 'docs update_doc', 'docs read_doc', 'docs update_doc', 'docs read_doc', 'drive get_file_metadata']);

    // show reads the record only: no Google call.
    expect(oxbell('show', '--json')).toMatchObject({ status: 0 });
    expect(oxbell('show', '--json').json()).toEqual({ id: 'hub-fixture', account: owner, link, filled: true });
    expect(oxbell('show').stdout).toBe(`OxBell Hub\n${link}\nAccount: ${owner}\n`);
    expect(await googleCalls()).toHaveLength(12);
  }, 60_000);

  it('shows an unfinished copy as not ready, and stops at a damaged record without copying', async () => {
    await chooseFolder();
    await writeFile(record(), JSON.stringify({ account: owner, id: 'hub-fixture', filled: false }));
    const unfinished = oxbell('show', '--json');
    expect(unfinished.status).toBe(2);
    expect(unfinished.json()).toEqual({ id: 'hub-fixture', account: owner, link, filled: false,
      error: 'The OxBell Hub is copied, but its tabs are not all filled in yet.', hint: 'Run oxbell hub ensure to finish it.' });

    await writeFile(record(), '{"account":');
    const shown = oxbell('show', '--json');
    expect(shown.status).toBe(1);
    expect(shown.json()).toMatchObject({ error: expect.stringMatching(/^OxBell could not read its Hub record: /), hint: expect.stringContaining(`Fix or delete ${record()}, then run oxbell hub ensure`) });
    const ensured = oxbell('ensure', '--json');
    expect(ensured.status).toBe(1);
    expect(ensured.json()).toMatchObject({ state: 'failed', error: expect.stringMatching(/^OxBell could not read its Hub record: /), hint: expect.stringContaining(`Fix or delete ${record()}`) });
    expect(await readFile(record(), 'utf8')).toBe('{"account":');
    expect(await googleCalls()).toEqual([]);
  }, 60_000);
});
