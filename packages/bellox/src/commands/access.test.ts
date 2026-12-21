/** Runs bellox access through the built CLI's router with a fake gwscli on PATH; the schedule with a stand-in daemon. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HappyHerdAutomation } from '@happyherd/wire';
import { ACCESS_SYNC_TAG, ensureAccessSyncAutomation, handleAccessCommand } from './access';

const cli = fileURLToPath(new URL('../../bin/bellox.mjs', import.meta.url));
const fake = fileURLToPath(new URL('../google/testing/fake-gwscli.mjs', import.meta.url));
const owner = 'owner@example.com';
const link = 'https://docs.google.com/document/d/hub-fixture/edit';
const ada = { name: 'Ada', email: 'ada@example.com' };
const text = (content: string) => ({ textRun: { content } });
const chip = ({ name, email }: { name: string; email: string }) => ({ person: { personProperties: { name, email } } });
const paragraph = (elements: unknown[], extra: Record<string, unknown> = {}) => ({ paragraph: { elements, ...extra } });
const heading = (title: string) => paragraph([text(`${title}\n`)], { paragraphStyle: { namedStyleType: 'HEADING_2' } });
const tab = (tabId: string, title: string, content: unknown[]) => ({ tabProperties: { tabId, title }, documentTab: { body: { content: [{ sectionBreak: {} }, ...content] } } });
// The Hub: the README lists the owner and mentions Ada below the list; the
// Projects tab, which agents write, mentions Zed, who must not be added.
const hubDocument = { documentId: 'hub-fixture', tabs: [
  tab('t.0', 'README', [heading('Who may trigger agents'), { endIndex: 40, ...paragraph([chip({ name: 'Owner', email: owner }), text('\n')], { bullet: { listId: 'kix.list' } }) },
    heading('Tabs'), paragraph([text('Ask '), chip(ada), text(' about access\n')])]),
  tab('t.1', 'Projects', [paragraph([text('Ask '), chip({ name: 'Zed', email: 'zed@example.com' }), text(' to review\n')])]),
] };
let directory: string;
let home: string;
let bin: string;
let state: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'bellox-access-'));
  home = path.join(directory, 'bellox-home');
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
    'docs read_doc': { stdout: { content: hubDocument } },
    'docs update_doc': { stdout: { replies: [{}, {}] } },
  }));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

const environment = () => ({ HOME: directory, BELLOX_HOME_DIR: home, PATH: bin, FAKE_GWSCLI_DIR: state });
function runCli(...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], { env: { ...process.env, ...environment() }, encoding: 'utf8', timeout: 30_000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json: () => JSON.parse(result.stdout) };
}

function bellox(...args: string[]) { return runCli('access', ...args); }

async function googleCalls(): Promise<string[][]> {
  const log = path.join(state, 'calls.jsonl');
  if (!existsSync(log)) return [];
  return (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((call: string[]) => call[0] !== 'people');
}

async function recordHub(filled = true) {
  await mkdir(path.join(home, 'google'), { recursive: true });
  await writeFile(path.join(home, 'google', 'hub.json'), JSON.stringify({ account: owner, id: 'hub-fixture', filled }));
}

describe('standalone data commands through the bundled entry', () => {
  it.each(['access', 'drive', 'hub', 'integration', 'tracker'])('serves %s help without legacy state', async command => {
    const result = runCli(command, '--help');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`bellox ${command}`);
    expect(await readdir(home)).toEqual([]);
    expect(existsSync(path.join(directory, '.claude.json'))).toBe(false);
    expect(await googleCalls()).toEqual([]);
  });

  it.each([
    { args: ['access', 'list'], code: 2, receipt: { kind: 'no-hub' } },
    { args: ['access', 'sync', '--once'], code: 2, receipt: { kind: 'no-hub' } },
    { args: ['drive', 'show'], code: 0, receipt: { name: 'BellOx', id: null, account: null } },
    { args: ['hub', 'show'], code: 2, receipt: { error: 'No BellOx Hub is recorded yet.' } },
    { args: ['tracker', 'show'], code: 1, receipt: { error: expect.stringContaining('Account-level machine control is not linked.') } },
  ])('preserves $args receipts without legacy initialization', async ({ args, code, receipt }) => {
    const result = runCli(...args, '--json');
    expect(result.status, result.stderr).toBe(code);
    expect(result.json()).toMatchObject(receipt);
    expect(await readdir(home)).toEqual([]);
    expect(existsSync(path.join(directory, '.claude.json'))).toBe(false);
    expect(await googleCalls()).toEqual([]);
  });
});

describe('bellox access', () => {
  it('names list, sync and bind-owner in its help, and needs a finished Hub', async () => {
    const help = bellox('--help');
    expect(help.status, help.stderr).toBe(0);
    for (const usage of ['bellox access list [--json]', 'bellox access sync [--json]', 'bellox access bind-owner [--json]']) expect(help.stdout).toContain(usage);
    const noHub = bellox('list', '--json');
    expect(noHub.status).toBe(2);
    expect(noHub.json()).toMatchObject({ kind: 'no-hub', hint: 'Run bellox hub ensure: it copies the Hub template into the BellOx Drive folder.' });
    await recordHub(false);
    expect(bellox('sync', '--once', '--json')).toMatchObject({ status: 2 });
    expect(bellox('copy')).toMatchObject({ status: 1 });
    expect(await googleCalls()).toEqual([]);
    expect(existsSync(path.join(directory, '.claude.json'))).toBe(false);
    expect(existsSync(path.join(home, 'logs'))).toBe(false);
  }, 60_000);

  it('explicitly binds an existing Hub once and reuses the direct receipt without changing access', async () => {
    await recordHub();
    const document = { ...hubDocument, revisionId: 'fixture-revision-1', tabs: [
      tab('t.0', 'README', [paragraph([{ startIndex: 1, ...text('Who may trigger agents\n') }],
        { paragraphStyle: { namedStyleType: 'HEADING_2' } }),
      paragraph([chip({ name: 'Owner', email: owner }), text('\n')], { bullet: { listId: 'fixture-list' } })]),
    ] };
    await writeFile(path.join(state, 'scenario.json'), JSON.stringify({
      'people get_user_profile': { stdout: { emailAddress: owner, name: 'Owner' } },
      'docs read_doc': { stdout: { content: document } },
      'docs update_doc': { insertComment: true },
    }));
    const first = bellox('bind-owner', '--json');
    expect(first.status, first.stderr).toBe(0);
    expect(first.json()).toEqual({ bound: true, reused: false });
    const proofFile = path.join(home, 'google', 'owner-identity.json');
    const proof = await readFile(proofFile, 'utf8');
    expect(JSON.parse(proof)).toMatchObject({ account: owner, hubId: 'hub-fixture', status: 'bound',
      user: 'users/123456789012345678901', commentId: 'fixture-owner-binding', postId: 'fixture-owner-post' });
    const second = bellox('bind-owner', '--json');
    expect(second.status, second.stderr).toBe(0);
    expect(second.json()).toEqual({ bound: true, reused: true });
    expect(await readFile(proofFile, 'utf8')).toBe(proof);
    expect(bellox('list', '--json').json()).toEqual({ authors: ['Owner'], owner: 'Owner', source: 'readme', hub: { id: 'hub-fixture', link } });
    const updates = (await googleCalls()).filter(([, tool]) => tool === 'update_doc');
    expect(updates).toHaveLength(1);
    expect(updates[0]).toContain('--writeControl={"requiredRevisionId":"fixture-revision-1"}');
    expect(updates[0]!.filter(arg => arg.startsWith('--requests=')).map(arg => JSON.parse(arg.slice(11))))
      .toEqual([{ insertComment: { content: expect.stringMatching(/^BellOx-agent: /), range: { tabId: 't.0', startIndex: 1, endIndex: 2 } } }]);
    expect(existsSync(path.join(home, 'native'))).toBe(false);
  }, 60_000);

  it.each([
    ['pending', JSON.stringify({ version: 1, account: owner, hubId: 'hub-fixture', status: 'pending' }), 'owner-identity-uncertain'],
    ['damaged', '{', 'owner-identity-invalid'],
    ['another Hub', JSON.stringify({ version: 1, account: owner, hubId: 'other-hub', status: 'pending' }), 'owner-identity-mismatch'],
  ])('bind-owner fails closed with %s proof and preserves it', async (_name, bytes, code) => {
    await recordHub();
    const proofFile = path.join(home, 'google', 'owner-identity.json');
    await writeFile(proofFile, bytes, { mode: 0o600 });
    const result = bellox('bind-owner', '--json');
    expect(result.status, result.stderr).toBe(1);
    expect(result.json()).toMatchObject({ code });
    expect(await readFile(proofFile, 'utf8')).toBe(bytes);
    expect(await googleCalls()).toEqual([]);
    const list = bellox('list', '--json');
    expect(list.status).toBe(1);
    expect(list.json()).toMatchObject({ kind: 'damaged-record' });
    expect(existsSync(path.join(home, 'native'))).toBe(false);
  }, 60_000);

  it('lists who may trigger agents from the Hub README, the list hub watch reads, and sync adds who is mentioned on that tab', async () => {
    await recordHub();
    // Google resolves the inserted email back to a named chip on later reads.
    const syncedDocument = structuredClone(hubDocument);
    syncedDocument.tabs[0]!.documentTab.body.content.splice(3, 0,
      { endIndex: 42, ...paragraph([chip(ada), text('\n')], { bullet: { listId: 'kix.list' } }) });
    await writeFile(path.join(state, 'scenario.json'), JSON.stringify({
      'people get_user_profile': { stdout: { emailAddress: owner, name: 'Owner' } },
      'docs read_doc': [hubDocument, hubDocument, hubDocument, syncedDocument].map(content => ({ stdout: { content } })),
      'docs update_doc': { stdout: { replies: [{}, {}] } },
    }));
    const list = bellox('list', '--json');
    expect(list.status, list.stderr).toBe(0);
    expect(list.json()).toEqual({ authors: ['Owner'], owner: 'Owner', source: 'readme', hub: { id: 'hub-fixture', link } });
    expect(bellox('list').stdout).toBe('Who may trigger agents, from the README of your BellOx Hub:\n- Owner\n');

    const sync = bellox('sync', '--once', '--json');
    expect(sync.status, sync.stderr).toBe(0);
    expect(sync.json()).toEqual({ added: [ada], authors: ['Owner', 'Ada'], owner: 'Owner', source: 'readme', hub: { id: 'hub-fixture', link } });
    const requests = [
      { insertText: { text: '\n', location: { index: 39, tabId: 't.0' } } },
      { insertPerson: { personProperties: { email: ada.email }, location: { index: 40, tabId: 't.0' } } },
    ];
    // Each person once: a second sync adds nobody and writes nothing.
    expect(bellox('sync', '--once', '--json').json()).toMatchObject({ added: [], authors: ['Owner', 'Ada'] });
    expect(bellox('list', '--json').json()).toEqual({ authors: ['Owner', 'Ada'], owner: 'Owner', source: 'readme', hub: { id: 'hub-fixture', link } });
    expect(JSON.parse(await readFile(path.join(home, 'google', 'access-sync.json'), 'utf8'))).toEqual({ hubId: 'hub-fixture', seen: [owner, ada.email] });
    expect(existsSync(path.join(directory, '.claude.json'))).toBe(false);
    expect(existsSync(path.join(home, 'logs'))).toBe(false);
    expect(await googleCalls()).toEqual([
      ['docs', 'read_doc', '--documentId=hub-fixture'], ['docs', 'read_doc', '--documentId=hub-fixture'], ['docs', 'read_doc', '--documentId=hub-fixture'],
      ['docs', 'update_doc', '--documentId=hub-fixture', ...requests.map((request) => `--requests=${JSON.stringify(request)}`)],
      ['docs', 'read_doc', '--documentId=hub-fixture'],
      ['docs', 'read_doc', '--documentId=hub-fixture'],
    ]);
  }, 60_000);

  it('makes sure one schedule runs sync every 5 minutes, and keeps or resumes it', async () => {
    await recordHub();
    for (const [key, value] of Object.entries(environment())) vi.stubEnv(key, value);
    const automations: HappyHerdAutomation[] = [];
    const action = vi.fn(async (name: string, options: { id?: string; input?: unknown } = {}) => {
      if (name === 'list') return { automations };
      if (name === 'create') {
        const created = { ...(options.input as object), id: 'automation-1' } as unknown as HappyHerdAutomation;
        automations.push(created);
        return created;
      }
      if (name === 'resume') return Object.assign(automations[0]!, { status: 'active' });
      throw new Error(`unexpected ${name}`);
    });
    const dependencies = { automationAction: action as never, ensureDaemon: async () => {}, executable: '/fixture/node', cliPath: '/fixture/bellox.mjs' };
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((value) => { output.push(String(value)); });

    expect(await handleAccessCommand(['sync', '--json'], home, dependencies)).toBe(0);
    expect(JSON.parse(output[0]!)).toMatchObject({ added: [ada], schedule: { id: 'automation-1', reused: false } });
    expect(automations[0]).toMatchObject({
      kind: 'scheduled', rail: 'exec', executable: '/fixture/node', workspace: home, schedule: '*/5 * * * *', timezone: 'UTC', tags: [ACCESS_SYNC_TAG],
      arguments: ['/fixture/bellox.mjs', 'access', 'sync', '--once', '--json'],
    });

    Object.assign(automations[0]!, { status: 'paused' });
    expect(await ensureAccessSyncAutomation(home, dependencies)).toMatchObject({ automation: { id: 'automation-1', status: 'active' }, reused: true });
    expect(action.mock.calls.filter(([name]) => name === 'create')).toHaveLength(1);
    Object.assign(automations[0]!, { schedule: '* * * * *' });
    await expect(ensureAccessSyncAutomation(home, dependencies)).rejects.toThrow(/runs a different command or schedule/);
    automations.push({ ...automations[0]!, id: 'automation-2' });
    await expect(ensureAccessSyncAutomation(home, dependencies)).rejects.toThrow(/More than one schedule is tagged bellox-access-sync/);
  }, 60_000);
});
