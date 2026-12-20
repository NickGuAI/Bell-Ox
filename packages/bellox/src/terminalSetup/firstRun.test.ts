import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DefaultAssistantReceipt } from '@/daemon/defaultAssistant';
import { HANDOVER, handover, runFirstRun, type FirstRunDaemon } from './firstRun';

// The steps after the account run in process against Google's stand-in
// (google/testing/fake-gwscli.mjs, found on PATH as gwscli) and a stand-in
// daemon, in a temporary BellOx home. Nothing contacts Google.
const FAKE_GWSCLI = fileURLToPath(new URL('../google/testing/fake-gwscli.mjs', import.meta.url));
const HANDOVER_FILE = fileURLToPath(new URL('../../../../hub/HANDOVER.md', import.meta.url));
const OWNER = 'owner@example.com';
const FOLDER = { id: 'fixture-folder', title: 'BellOx', mimeType: 'application/vnd.google-apps.folder', parentId: 'root', owner: OWNER, trashed: false };
const HUB = { id: 'fixture-hub', title: 'BellOx Hub', mimeType: 'application/vnd.google-apps.document', parentId: FOLDER.id, trashed: false };
const FOLDER_LINK = 'https://drive.google.com/drive/folders/fixture-folder';
const HUB_LINK = 'https://docs.google.com/document/d/fixture-hub/edit';
const LINKS = { hub: HUB_LINK, folder: FOLDER_LINK };
const NOT_SIGNED_IN = { stderr: 'Error: failed to obtain token source: no valid cached token found. Run `gwscli auth login` before rerunning this command', code: 1 };
const AGAIN = 'Then run bellox setup again: it keeps what is done and goes on.';
const START_DAEMON = '- Start the BellOx daemon: bellox daemon start.';

// Docs answers for the copy, as in commands/hub.test.ts: the converted README tab, then the Doc with its three tabs.
const tab = (tabId: string, title: string, content: string) => ({
  tabProperties: { tabId, title },
  documentTab: { body: { content: [{ sectionBreak: {} }, { startIndex: 1, paragraph: { elements: [{ startIndex: 1, textRun: { content } }] } }] } },
});
const doc = (...tabs: ReturnType<typeof tab>[]) => ({ stdout: { content: { documentId: HUB.id, tabs } } });
const COPIED = doc(tab('t.0', 'Tab 1', '{{OWNER}}\n'));
const FILLED = doc(tab('t.0', 'README', 'Owner\n'), tab('t.1', 'Projects', '\n'), tab('t.2', 'Global Rules', '\n'));

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A BellOx home and, unless the scenario is false, a gwscli stand-in signed in as OWNER on PATH. */
function fixture(scenario: Record<string, unknown> | false) {
  const root = mkdtempSync(join(tmpdir(), 'bellox-first-run-'));
  roots.push(root);
  const [home, bin, google] = ['home', 'bin', 'google'].map((name) => join(root, name));
  for (const directory of [home, bin, google]) mkdirSync(directory);
  if (scenario) {
    writeFileSync(join(google, 'scenario.json'), JSON.stringify({ 'people get_user_profile': { stdout: { emailAddress: OWNER, name: 'Owner' } }, ...scenario }));
    writeFileSync(join(bin, 'gwscli'), `#!${process.execPath}\nimport(${JSON.stringify(pathToFileURL(FAKE_GWSCLI).href)});\n`);
    chmodSync(join(bin, 'gwscli'), 0o755);
  }
  vi.stubEnv('PATH', bin);
  vi.stubEnv('FAKE_GWSCLI_DIR', google);
  const log = join(google, 'calls.jsonl');
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => (JSON.parse(line) as string[]).slice(0, 2).join(' ')) : []);
  const record = (name: string) => join(home, 'google', name);
  const read = (name: string) => (existsSync(record(name)) ? JSON.parse(readFileSync(record(name), 'utf8')) : undefined);
  const save = (name: string, value: unknown) => {
    mkdirSync(join(home, 'google'), { recursive: true });
    writeFileSync(record(name), typeof value === 'string' ? value : JSON.stringify(value));
  };
  return { home, calls, record, read, save };
}

/** A daemon that answers as told; start makes it run. */
function daemon(state: { running?: boolean; receipt?: Partial<DefaultAssistantReceipt>; error?: string } = {}) {
  let running = state.running ?? false;
  return {
    running: vi.fn(async () => running),
    start: vi.fn(async () => { running = true; }),
    ensureOldBlue: vi.fn(async (): Promise<DefaultAssistantReceipt> => {
      if (state.error) throw new Error(state.error);
      return { schemaVersion: 1, type: 'default-assistant', sessionId: 'fixture-oldblue', status: 'created', ...state.receipt };
    }),
  } satisfies FirstRunDaemon;
}

async function run(home: string, options: { interactive?: boolean; answers?: (string | undefined)[]; daemon?: FirstRunDaemon } = {}) {
  const answers = [...options.answers ?? []];
  const ask = vi.fn<(question: string) => Promise<string | undefined>>(async () => answers.shift());
  const output = vi.fn();
  const status = await runFirstRun({ homeDir: home, output, interactive: options.interactive ?? false, ask, daemon: options.daemon ?? daemon() });
  expect(output).toHaveBeenCalledTimes(1);
  return { status, text: output.mock.calls[0][0] as string, questions: ask.mock.calls.map(([question]) => question) };
}

describe.skipIf(process.platform === 'win32')('bare setup after the account', () => {
  it('names the Google sign-in and changes nothing while gwscli is missing or holds no sign-in', async () => {
    for (const scenario of [false, { 'people get_user_profile': NOT_SIGNED_IN }] as const) {
      const { home, calls } = fixture(scenario);
      const standIn = daemon({ running: true });
      const result = await run(home, { interactive: true, answers: ['y', 'y'], daemon: standIn });
      expect(result.status).toBe(2);
      expect(result.text).toBe([
        '',
        scenario ? 'Google account: gwscli holds no Google sign-in for the commands BellOx runs' : 'Google account: gwscli, Google\'s Workspace CLI, is not installed',
        'OldBlue: starts once the Hub is ready',
        '',
        'Next steps:',
        '- Sign in to Google for the commands BellOx runs: bellox setup google-workspace. It installs gwscli when it is missing and asks before it opens your browser.',
        '',
        AGAIN,
      ].join('\n'));
      // No question, no sign-in started, nothing saved, no daemon asked.
      expect(result.questions).toEqual([]);
      expect(calls()).toEqual(scenario ? ['people get_user_profile'] : []);
      expect(existsSync(join(home, 'google'))).toBe(false);
      expect(standIn.running).not.toHaveBeenCalled();
    }
  });

  it('never chooses the signed-in Google account by itself', async () => {
    const { home, calls } = fixture({});
    const standIn = daemon({ running: true });
    for (const [interactive, answers] of [[false, []], [true, ['']], [true, ['n']], [true, [undefined]]] as const) {
      const result = await run(home, { interactive, answers: [...answers], daemon: standIn });
      expect(result.status).toBe(2);
      expect(result.text).toContain(`Google account: not chosen yet (gwscli is signed in as ${OWNER})`);
      expect(result.text).toContain(`- Choose the Google account BellOx uses: bellox drive ensure --account EMAIL. gwscli must be signed in as that account; it is signed in as ${OWNER} now.`);
      expect(result.text).not.toContain('Your BellOx Hub is ready');
      expect(result.questions).toEqual(interactive ? [`Use the Google account ${OWNER} for BellOx? BellOx keeps its Drive folder and Hub there. (y/N) `] : []);
    }
    expect(calls()).toEqual(Array(4).fill('people get_user_profile'));
    expect(existsSync(join(home, 'google'))).toBe(false);
    expect(standIn.running).not.toHaveBeenCalled();
  });

  it('makes the folder and the Hub once you say yes, starts OldBlue, hands over the links, and keeps all of it on the next run', async () => {
    const { home, calls, read } = fixture({
      'drive search_files': { stdout: { files: [] } },
      'drive create_file': [{ stdout: FOLDER }, { stdout: HUB }],
      'docs read_doc': [COPIED, FILLED],
      'docs update_doc': { stdout: { replies: [] } },
      'drive get_file_metadata': [{ stdout: FOLDER }, { stdout: HUB }],
    });
    const standIn = daemon();
    const first = await run(home, { interactive: true, answers: ['y', ''], daemon: standIn });
    expect(first.questions).toEqual([
      `Use the Google account ${OWNER} for BellOx? BellOx keeps its Drive folder and Hub there. (y/N) `,
      'Start the BellOx daemon, which runs OldBlue? It keeps running in the background until bellox daemon stop. (Y/n) ',
    ]);
    expect(first.text).toBe([
      '',
      `Google account: ${OWNER}`,
      `BellOx Drive folder: ${FOLDER_LINK} (created now)`,
      `BellOx Hub: ${HUB_LINK} (copied from the template now)`,
      'OldBlue: created (session fixture-oldblue)',
      '',
      handover(LINKS),
    ].join('\n'));
    expect(first.status).toBe(0);
    expect(standIn.start).toHaveBeenCalledTimes(1);
    expect(standIn.ensureOldBlue).toHaveBeenCalledTimes(1);
    expect(read('drive-folder.json')).toEqual({ account: OWNER, id: FOLDER.id, name: 'BellOx' });
    expect(read('hub.json')).toEqual({ account: OWNER, id: HUB.id, filled: true });
    expect(calls()).toEqual([
      'people get_user_profile', // who is signed in, for the question
      'people get_user_profile', 'drive search_files', 'drive create_file', // the folder
      'people get_user_profile', 'drive search_files', 'drive create_file', 'docs read_doc', 'people get_user_profile', 'docs update_doc', 'docs read_doc', 'docs update_doc', // the Hub
    ]);

    // Again, now without a terminal: the saved account, folder and Hub are checked and kept; nothing is copied twice.
    const copied = calls().length;
    const again = await run(home, { daemon: daemon({ running: true, receipt: { status: 'existing' } }) });
    expect(again.text).toBe([
      '',
      `Google account: ${OWNER}`,
      `BellOx Drive folder: ${FOLDER_LINK} (kept)`,
      `BellOx Hub: ${HUB_LINK} (kept as it is)`,
      'OldBlue: existing (session fixture-oldblue)',
      '',
      handover(LINKS),
    ].join('\n'));
    expect(again.status).toBe(0);
    expect(again.questions).toEqual([]);
    expect(calls().slice(copied)).toEqual(['people get_user_profile', 'drive get_file_metadata', 'people get_user_profile', 'drive get_file_metadata']);
  });

  it('stops the Hub at a missing Docs sign-in without starting one, and the next run finishes the same Hub', async () => {
    const { home, calls, read, save } = fixture({
      'drive get_file_metadata': [{ stdout: FOLDER }, { stdout: FOLDER }, { stdout: HUB }],
      'drive search_files': { stdout: { files: [] } },
      'drive create_file': { stdout: HUB },
      'docs read_doc': [COPIED, COPIED, FILLED],
      'docs update_doc': [NOT_SIGNED_IN, { stdout: { replies: [] } }],
    });
    save('drive-folder.json', { account: OWNER, id: FOLDER.id, name: 'BellOx' });
    const standIn = daemon({ running: true });
    const stopped = await run(home, { interactive: true, answers: ['y', 'y'], daemon: standIn });
    expect(stopped.status).toBe(2);
    expect(stopped.text).toContain(`BellOx Hub: The BellOx Hub ${HUB_LINK} is copied, but its tabs are not all filled in: failed to obtain token source`);
    expect(stopped.text).toContain('- Sign in once, in your own terminal: gwscli auth login "people get_user_profile"');
    expect(stopped.text).toContain('OldBlue: starts once the Hub is ready');
    expect(stopped.text).not.toContain('Your BellOx Hub is ready');
    expect(stopped.questions).toEqual([]);
    expect(read('hub.json')).toEqual({ account: OWNER, id: HUB.id, filled: false });
    expect(standIn.running).not.toHaveBeenCalled();

    const finished = await run(home, { daemon: standIn });
    expect(finished.status).toBe(0);
    expect(finished.text).toContain(`BellOx Hub: ${HUB_LINK} (its tabs filled in now)`);
    expect(finished.text).toContain(handover(LINKS));
    expect(read('hub.json')).toEqual({ account: OWNER, id: HUB.id, filled: true });
    expect(calls().filter((call) => call === 'drive create_file')).toHaveLength(1);
    expect(calls().some((call) => call.startsWith('auth'))).toBe(false);
  });

  it('keeps the saved Google account: another signed-in account stops setup before any change', async () => {
    const { home, calls, read, save } = fixture({ 'people get_user_profile': { stdout: { emailAddress: 'other@example.com', name: 'Other' } } });
    save('drive-folder.json', { account: OWNER, id: FOLDER.id, name: 'BellOx' });
    const result = await run(home, { interactive: true, answers: ['y', 'y'] });
    expect(result.status).toBe(2);
    expect(result.text).toContain(`Google account: ${OWNER}\nBellOx Drive folder: gwscli is signed in as other@example.com, but BellOx uses ${OWNER}.`);
    expect(result.text).toContain('- Run gwscli auth logout, then sign in again as the account BellOx uses.');
    expect(result.questions).toEqual([]);
    expect(calls()).toEqual(['people get_user_profile']);
    expect(read('drive-folder.json')).toEqual({ account: OWNER, id: FOLDER.id, name: 'BellOx' });
    expect(read('hub.json')).toBeUndefined();
  });

  it('reports a damaged record and leaves it in place, without a new folder or Hub', async () => {
    const damagedFolder = fixture({});
    damagedFolder.save('drive-folder.json', '{"account":');
    const folder = await run(damagedFolder.home, { interactive: true, answers: ['y', 'y'] });
    expect(folder.status).toBe(2);
    expect(folder.text).toContain('Google account: BellOx could not read its Google selection:');
    expect(folder.text).toContain(`- Fix or delete ${damagedFolder.record('drive-folder.json')}, then run: bellox drive ensure --account EMAIL`);
    expect(readFileSync(damagedFolder.record('drive-folder.json'), 'utf8')).toBe('{"account":');
    expect(damagedFolder.calls()).toEqual([]);

    const damagedHub = fixture({ 'drive get_file_metadata': { stdout: FOLDER } });
    damagedHub.save('drive-folder.json', { account: OWNER, id: FOLDER.id, name: 'BellOx' });
    damagedHub.save('hub.json', 'not a record');
    const hub = await run(damagedHub.home);
    expect(hub.status).toBe(2);
    expect(hub.text).toContain(`- Fix or delete ${damagedHub.record('hub.json')}, then run bellox hub ensure`);
    expect(readFileSync(damagedHub.record('hub.json'), 'utf8')).toBe('not a record');
    expect(damagedHub.calls()).toEqual(['people get_user_profile', 'drive get_file_metadata']);
  });

  it('stops at two BellOx folders, lists them and saves nothing', async () => {
    const { home, calls } = fixture({ 'drive search_files': { stdout: { files: [FOLDER, { ...FOLDER, id: 'fixture-folder-2' }] } } });
    const result = await run(home, { interactive: true, answers: ['yes'] });
    expect(result.status).toBe(2);
    expect(result.text).toContain('BellOx Drive folder: There are 2 folders named BellOx at the top of your My Drive');
    expect(result.text).toContain(`\n  ${FOLDER_LINK}\n  https://drive.google.com/drive/folders/fixture-folder-2\n`);
    expect(result.text).toContain('- Rename, move or delete all but one of them, then try again.');
    expect(calls()).toEqual(['people get_user_profile', 'people get_user_profile', 'drive search_files']);
    expect(existsSync(join(home, 'google'))).toBe(false);
  });

  it('starts OldBlue only once its daemon runs and a coding agent is ready, and hands over the Hub meanwhile', async () => {
    const { home, save } = fixture({ 'drive get_file_metadata': Array(5).fill([{ stdout: FOLDER }, { stdout: HUB }]).flat() });
    save('drive-folder.json', { account: OWNER, id: FOLDER.id, name: 'BellOx' });
    save('hub.json', { account: OWNER, id: HUB.id, filled: true });
    const cases: { daemon: ReturnType<typeof daemon>; interactive?: boolean; answers?: string[]; line: string; step: string }[] = [
      { daemon: daemon(), line: 'OldBlue: not started; the BellOx daemon, which runs it, is not running', step: START_DAEMON },
      { daemon: daemon(), interactive: true, answers: ['n'], line: 'OldBlue: not started; the BellOx daemon, which runs it, is not running', step: START_DAEMON },
      { daemon: daemon({ running: true, receipt: { status: 'waiting-for-provider', sessionId: null } }), line: 'OldBlue: waiting for a coding agent on this machine', step: '- Install a coding agent, such as Codex or Claude Code, and sign in to it.' },
      { daemon: daemon({ running: true, error: 'No daemon running, no state file found' }), line: 'OldBlue: not started: No daemon running, no state file found', step: START_DAEMON },
      { daemon: daemon({ running: true, error: 'Daemon returned an invalid default Assistant receipt' }), line: 'OldBlue: not started: Daemon returned an invalid default Assistant receipt', step: '- Check the BellOx daemon: bellox daemon status.' },
    ];
    for (const { daemon: standIn, interactive, answers, line, step } of cases) {
      const result = await run(home, { daemon: standIn, interactive, answers });
      expect(result.status).toBe(2);
      expect(result.text).toBe([
        '',
        `Google account: ${OWNER}`,
        `BellOx Drive folder: ${FOLDER_LINK} (kept)`,
        `BellOx Hub: ${HUB_LINK} (kept as it is)`,
        line,
        '',
        'Next steps:',
        step,
        '',
        AGAIN,
        '',
        handover(LINKS),
      ].join('\n'));
      // What remains comes before the handover's request for a comment.
      expect(result.text.indexOf('Next steps:')).toBeLessThan(result.text.indexOf('To start, comment on the Projects tab'));
      expect(standIn.start).not.toHaveBeenCalled();
      expect(result.questions).toHaveLength(interactive ? 1 : 0);
    }
  });
});

describe('handover text', () => {
  it('gives the watcher step itself, before the first comment, and claims no schedule or lasting sole author', () => {
    const lines = HANDOVER.split('\n');
    // The user turns the watcher on, once the daemon and OldBlue run; nothing says it runs already.
    expect(HANDOVER).toContain('Comments get answers only while the comment watcher runs, and you turn it on yourself. Once the BellOx daemon and OldBlue are running, run this in a terminal on this machine:');
    expect(lines).toContain('    bellox hub watch --json');
    expect(HANDOVER.indexOf('bellox hub watch --json')).toBeLessThan(HANDOVER.indexOf('To start, comment on the Projects tab'));
    expect(HANDOVER).not.toMatch(/watcher (?:is|now) (?:running|on)|already (?:runs|running|watches)|BellOx (?:reads|watches) (?:the Hub|your comments)/i);
    // Still true after the user adds people to the list.
    expect(HANDOVER).toContain('At first the list holds only you; to add someone, type @ and their name in that list.');
    expect(HANDOVER).not.toMatch(/\bOnly you can\b/);
    // A Projects request names an existing absolute folder, or OldBlue asks for one.
    expect(HANDOVER).toContain('the folder on this machine for its work, as the absolute path of a folder that exists');
    expect(HANDOVER).toContain('If the path is missing, or the folder does not exist, I ask you for it before I create anything.');
  });

  it('is the text of hub/HANDOVER.md between its rules, with both links filled in', () => {
    const [, text] = readFileSync(HANDOVER_FILE, 'utf8').split('\n---\n');
    expect(HANDOVER).toBe(text.trim());
    const filled = handover({ hub: 'https://example.com/$&hub', folder: FOLDER_LINK });
    expect(filled).toContain('Your BellOx Hub is ready: https://example.com/$&hub\n');
    expect(filled).toContain(`Google Drive (${FOLDER_LINK}).`);
    expect(filled).not.toContain('{{');
  });
});
