/**
 * Drives the built CLI in an isolated home with fake gwscli, gh, ticktick, brew
 * and npm, and a fake account server that keeps the app's sealed settings.
 */
import { spawn as spawnProcess, spawnSync, type ChildProcess } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn as spawnPty } from '@lydell/node-pty';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BELLOX_COMMANDS } from '@/google/gwscli';
import type { SetupDependencies } from './setup';

const cli = fileURLToPath(new URL('../../bin/bellox.mjs', import.meta.url));
const gwscliStandIn = fileURLToPath(new URL('../google/testing/fake-gwscli.mjs', import.meta.url));
const packageSkills = fileURLToPath(new URL('../../skills/', import.meta.url));
const googleLogin = ['gwscli', 'auth', 'login', ...BELLOX_COMMANDS];
const notSignedIn = 'gwscli: no Google sign-in is stored for the commands BellOx runs';
const skills = ['bellox-google-workspace', 'bellox-github', 'bellox-ticktick'];
const tokenFragments = ['tkfixture', 'gho_'];
const notLinked = 'Account-level machine control is not linked. Run `bellox machine auth login` and approve its public key on a terminal holding this account.';
const linkStep = `Link account control so the task tracker and each Project's place are kept with the account, then run \`bellox setup\` again. (${notLinked})`;
const accountToken = 'fixture-account-token';
let directory: string;
let home: string;
let bin: string;
let tools: string;
let state: string;
let accountServer: ChildProcess | undefined;
let accountUrl: string | undefined;
let accountSecret: Uint8Array = new Uint8Array(32);


// One fake executable, copied under each tool name; it records every call.
const fakeTool = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
// On Windows, gwscli runs as the launcher npm installs: gwscli.js.
const tool = path.basename(process.argv[1]).replace(/\\.js$/, '');
const args = process.argv.slice(2);
const key = args.join(' ');
const state = process.env.FAKE_STATE;
fs.appendFileSync(path.join(state, 'calls.jsonl'), JSON.stringify([tool, ...args]) + '\\n');
const signed = (name) => fs.existsSync(path.join(state, name + '.signed'));
const sign = (name) => fs.writeFileSync(path.join(state, name + '.signed'), '');
if (tool === 'gwscli' && key === 'people get_user_profile') {
  if (!signed('gwscli')) {
    console.error('Error: failed to obtain token source: no valid cached token found. Run \`gwscli auth login people get_user_profile\` before rerunning this command');
    process.exit(1);
  }
  if (process.env.FAKE_GWSCLI_PROFILE === 'denied') { console.error('Error: PERMISSION_DENIED: the caller does not have permission'); process.exit(1); }
  console.log(JSON.stringify({ emailAddress: 'fixture@example.com', name: 'Fixture' }));
} else if (tool === 'gwscli' && args[0] === 'auth' && args[1] === 'setup') {
  // Takes the OAuth client; the call itself is recorded.
} else if (tool === 'gwscli' && args[0] === 'auth' && args[1] === 'login') {
  sign('gwscli');
} else if (tool === 'gh' && key === 'auth status --hostname github.com') {
  if (!signed('gh')) { console.error('You are not logged into any GitHub hosts.'); process.exit(1); }
  console.log('Logged in to github.com account fixture-user\\n  - Token: gho_fixturetoken');
} else if (tool === 'gh' && key === 'auth login --hostname github.com --web') {
  if (process.env.FAKE_GH_LOGIN_WAITS) { console.log('Waiting for the browser'); setInterval(() => {}, 1000); return; }
  sign('gh');
} else if (tool === 'ticktick' && key === 'auth status') {
  console.log(signed('ticktick') ? '\\u2713 Signed in\\n  Token: tkfixture...9xyz' : 'Not signed in\\nRun ticktick auth login to sign in');
} else if (tool === 'ticktick' && key === 'auth login') {
  sign('ticktick');
} else if (tool === 'brew' || tool === 'npm') {
  const installed = { 'install --global @googleworkspace/gwscli': 'gwscli', 'install gh': 'gh', 'install --global @ticktick/ticktick-cli': 'ticktick' }[key];
  if (!installed || process.env.FAKE_INSTALL_FAIL === installed) { console.log('install failed'); process.exit(1); }
  console.log('installing ' + installed);
  const bin = path.dirname(process.argv[1]);
  let target = path.join(bin, installed);
  if (installed === 'gwscli' && process.platform === 'win32') {
    // As npm on Windows: gwscli.cmd on PATH, and the launcher behind it.
    fs.writeFileSync(path.join(bin, 'gwscli.cmd'), '@exit /b 1\\r\\n');
    target = path.join(bin, 'node_modules', '@googleworkspace', 'gwscli', 'bin', 'gwscli.js');
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }
  fs.copyFileSync(path.join(process.env.FAKE_TOOLS, 'tool'), target);
  fs.chmodSync(target, 0o755);
} else if (tool === 'gwscli' && process.env.FAKE_GWSCLI_DIR) {
  // Drive and Docs calls answer from a scenario, through the Google adapter's own stand-in.
  import(require('node:url').pathToFileURL(process.env.FAKE_GWSCLI_STANDIN).href);
} else {
  process.exit(64);
}
`;

// The account settings endpoints, with the server's version check, and an empty
// Project list. `concurrent` stands for an app save that lands before setup's;
// a path in `stall` is accepted and never answered.
const fakeAccountServer = `
const http = require('node:http');
const fs = require('node:fs');
const [stateFile, portFile] = process.argv.slice(2);
http.createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => { body += chunk; });
  request.on('end', () => {
    const account = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    account.requests.push(request.method + ' ' + request.url);
    if ((account.stall || []).includes(request.url)) return fs.writeFileSync(stateFile, JSON.stringify(account));
    const send = (code, value) => {
      fs.writeFileSync(stateFile, JSON.stringify(account));
      // In-process setup shares a fetch pool across synchronous CLI calls.
      // Do not leave idle fixture sockets to expire while that event loop is blocked.
      response.writeHead(code, { 'content-type': 'application/json', connection: 'close' });
      response.end(JSON.stringify(value));
    };
    if (request.headers.authorization !== 'Bearer ' + account.token) return send(401, { error: 'Invalid token' });
    if (request.method === 'GET' && request.url === '/v1/account/settings') {
      return send(200, { settings: account.settings, settingsVersion: account.version });
    }
    if (request.method === 'POST' && request.url === '/v1/account/settings') {
      if (account.concurrent) {
        account.settings = account.concurrent;
        account.version += 1;
        delete account.concurrent;
      }
      const update = JSON.parse(body);
      if (update.expectedVersion !== account.version) {
        return send(200, { success: false, error: 'version-mismatch', currentVersion: account.version, currentSettings: account.settings });
      }
      account.settings = update.settings;
      account.version += 1;
      return send(200, { success: true, version: account.version });
    }
    if (request.method === 'GET' && request.url === '/v1/projects') return send(200, { projects: [] });
    send(404, { error: 'Not found' });
  });
}).listen(0, '127.0.0.1', function () { fs.writeFileSync(portFile, String(this.address().port)); });
`;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'happyherd-setup-'));
  home = path.join(directory, 'home');
  bin = path.join(directory, 'bin');
  tools = path.join(directory, 'tools');
  state = path.join(directory, 'state');
  for (const folder of [home, bin, tools, state]) await mkdir(folder, { recursive: true });
  await writeFile(path.join(tools, 'tool'), fakeTool);
});

afterEach(async () => {
  accountServer?.kill();
  accountServer = undefined;
  accountUrl = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

/** Puts each fake tool where its installer would; on Windows, gwscli is npm's gwscli.cmd and the launcher behind it. */
async function install(...names: string[]) {
  for (const name of names) {
    let target = path.join(bin, name);
    if (name === 'gwscli' && process.platform === 'win32') {
      await writeFile(path.join(bin, 'gwscli.cmd'), '@exit /b 1\r\n');
      target = path.join(bin, 'node_modules', '@googleworkspace', 'gwscli', 'bin', 'gwscli.js');
      await mkdir(path.dirname(target), { recursive: true });
    }
    await copyFile(path.join(tools, 'tool'), target);
    await chmod(target, 0o755);
  }
}

async function signIn(...names: string[]) {
  for (const name of names) await writeFile(path.join(state, `${name}.signed`), '');
}

// A minimal environment: nothing from the parent session, its homes or its tokens.
function env(extra: Record<string, string> = {}): Record<string, string> {
  return {
    HOME: home,
    USERPROFILE: home,
    // ConPTY/Node need the Windows runtime location, not the parent's credentials or PATH.
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    ...(process.env.WINDIR ? { WINDIR: process.env.WINDIR } : {}),
    PATH: bin,
    BELLOX_HOME_DIR: path.join(home, '.happyherd'),
    HAPPYHERD_VARIANT: 'stable',
    HAPPYHERD_SERVER_URL: accountUrl ?? 'http://127.0.0.1:9',
    FAKE_STATE: state,
    FAKE_TOOLS: tools,
    ...extra,
  };
}

function run(args: string[], extra: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: directory, env: env(extra), encoding: 'utf8', timeout: 30_000 });
  for (const fragment of tokenFragments) expect(result.stdout + result.stderr).not.toContain(fragment);
  return result;
}

function runJson(args: string[], extra: Record<string, string> = {}) {
  const result = run([...args, '--json'], extra);
  return { status: result.status, stderr: result.stderr, report: JSON.parse(result.stdout) };
}

/** Runs the CLI in a pseudo-terminal and types each answer when its prompt appears. */
function runInTerminal(args: string[], answers: [RegExp, string][], extra: Record<string, string> = {}, launch: string[] = [cli]): Promise<{ status: number; output: string }> {
  return new Promise((resolve, reject) => {
    const terminal = spawnPty(process.execPath, [...launch, ...args], { name: 'xterm-256color', cols: 200, rows: 60, cwd: directory, env: env(extra) });
    let output = '';
    let searched = 0;
    const timer = setTimeout(() => { terminal.kill(); reject(new Error(`No exit. Output:\n${output}`)); }, 30_000);
    terminal.onData((data) => {
      output += data;
      const [prompt, answer] = answers[0] ?? [];
      if (prompt && prompt.test(output.slice(searched))) {
        answers.shift();
        searched = output.length;
        terminal.write(answer === '\x03' ? answer : `${answer}\r`);
      }
    });
    terminal.onExit(({ exitCode }) => {
      clearTimeout(timer);
      for (const fragment of tokenFragments) expect(output).not.toContain(fragment);
      resolve({ status: exitCode, output });
    });
  });
}

async function calls(): Promise<string[][]> {
  const file = path.join(state, 'calls.jsonl');
  if (!existsSync(file)) return [];
  return (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
}

function skillPath(root: string, skill: string) {
  return path.join(home, root, skill, 'SKILL.md');
}

// The app's format: base64 of a nonce and the NaCl secretbox of the JSON, with the account secret.
function seal(settings: unknown): string {
  const nonce = tweetnacl.randomBytes(tweetnacl.secretbox.nonceLength);
  return Buffer.concat([nonce, tweetnacl.secretbox(new TextEncoder().encode(JSON.stringify(settings)), nonce, accountSecret)]).toString('base64');
}

function unseal(sealed: string): unknown {
  const bytes = Buffer.from(sealed, 'base64');
  const nonceLength = tweetnacl.secretbox.nonceLength;
  const opened = tweetnacl.secretbox.open(bytes.subarray(nonceLength), bytes.subarray(0, nonceLength), accountSecret);
  if (!opened) throw new Error('The stored settings do not open with the account secret');
  return JSON.parse(new TextDecoder().decode(opened));
}

/** Links account control for this home and starts the account server, optionally with settings. */
async function startAccount(settings?: Record<string, unknown>, concurrent?: Record<string, unknown>, stall: string[] = []) {
  accountSecret = tweetnacl.randomBytes(32);
  await mkdir(path.join(home, '.happyherd'), { recursive: true });
  await writeFile(path.join(home, '.happyherd', 'agent.key'), JSON.stringify({ token: accountToken, secret: Buffer.from(accountSecret).toString('base64') }));
  const stateFile = path.join(directory, 'account.json');
  const portFile = path.join(directory, 'account.port');
  await writeFile(stateFile, JSON.stringify({
    token: accountToken,
    settings: settings ? seal(settings) : null,
    version: settings ? 1 : 0,
    requests: [],
    stall,
    ...(concurrent ? { concurrent: seal(concurrent) } : {}),
  }));
  await writeFile(path.join(directory, 'account-server.cjs'), fakeAccountServer);
  accountServer = spawnProcess(process.execPath, [path.join(directory, 'account-server.cjs'), stateFile, portFile], { stdio: 'ignore' });
  for (let attempt = 0; !(existsSync(portFile) && (await readFile(portFile, 'utf8')).trim()); attempt++) {
    if (attempt > 200) throw new Error('The fake account server did not start');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  accountUrl = `http://127.0.0.1:${(await readFile(portFile, 'utf8')).trim()}`;
}

async function account(): Promise<{ settings: Record<string, any> | null; version: number; requests: string[] }> {
  const stored = JSON.parse(await readFile(path.join(directory, 'account.json'), 'utf8'));
  return { settings: stored.settings ? unseal(stored.settings) as Record<string, any> : null, version: stored.version, requests: stored.requests };
}

/** Runs the setup handler in this process, with the Project list and the terminal answers given. */
async function setupInProcess(args: string[], dependencies: SetupDependencies): Promise<{ status: number; output: string }> {
  for (const [key, value] of Object.entries(env())) vi.stubEnv(key, value);
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
  vi.stubEnv('CODEX_HOME', undefined);
  vi.resetModules();
  const lines: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((value?: unknown) => { lines.push(String(value)); });
  const previous = process.exitCode;
  process.exitCode = undefined;
  try {
    const { handleSetupCommand } = await import('./setup');
    await handleSetupCommand(args, dependencies);
    return { status: Number(process.exitCode ?? 0), output: lines.join('\n') };
  } finally {
    process.exitCode = previous;
    log.mockRestore();
    vi.unstubAllEnvs();
  }
}

/** Answers each terminal question in order; an unexpected question fails the test. */
function answers(script: [RegExp, string | undefined][]): (question: string) => Promise<string | undefined> {
  return async (question) => {
    const [expected, answer] = script.shift() ?? [];
    if (!expected?.test(question)) throw new Error(`Unexpected question: ${question}`);
    return answer;
  };
}

const signInCall = (call: string[]) => call.includes('login') || call.includes('--login');
const machineSettings = () => path.join(home, '.happyherd', 'settings.json');

describe('bellox setup', () => {
  it('names each install step, and the account-control link for the tracker, when nothing is set up', async () => {
    const { status, report } = runJson(['setup', '--all']);
    expect(status).toBe(2);
    expect(report.status).toBe('action-required');
    expect(report.integrations.map(({ name, tool, state: integrationState, skillInstalled }: Record<string, unknown>) => [name, tool, integrationState, skillInstalled])).toEqual([
      ['google-workspace', 'gwscli', 'not-installed', false],
      ['github', 'gh', 'not-installed', false],
      ['ticktick', 'ticktick', 'not-installed', false],
    ]);
    expect(report.tracker).toBeNull();
    expect(report.skillProviders).toEqual(['claude']);
    expect(report.nextSteps).toEqual([
      'Install gwscli (install Node.js 22 or later, then run npm install --global @googleworkspace/gwscli), then run `bellox setup google-workspace`.',
      'Install gh (see https://cli.github.com for your system), then run `bellox setup github`.',
      'Install ticktick (install Node.js 20 or later, then run npm install --global @ticktick/ticktick-cli), then run `bellox setup ticktick`.',
      linkStep,
    ]);
    expect(existsSync(path.join(home, '.claude'))).toBe(false);

    const text = run(['setup', '--all']);
    expect(text.status).toBe(2);
    expect(text.stdout).toContain('google-workspace  gwscli    not installed');
    expect(text.stdout).toContain('Task tracker: unknown');
    expect(text.stdout).toContain('Next steps:\n- Install gwscli');
  }, 60_000);

  it('installs missing tools and skills without starting a sign-in when no terminal is attached', async () => {
    await install('brew', 'npm');
    await mkdir(path.join(home, '.codex'));
    const { status, report, stderr } = runJson(['setup', '--all']);
    expect(status).toBe(2);
    expect(stderr).toContain('installing gwscli');
    expect((await calls()).filter(([tool]) => tool === 'brew' || tool === 'npm')).toEqual([
      ['npm', 'install', '--global', '@googleworkspace/gwscli'],
      ['brew', 'install', 'gh'],
      ['npm', 'install', '--global', '@ticktick/ticktick-cli'],
    ]);
    expect((await calls()).some(signInCall)).toBe(false);
    expect(report.integrations.map(({ state: integrationState }: { state: string }) => integrationState)).toEqual(['not-signed-in', 'not-signed-in', 'not-signed-in']);
    expect(report.integrations[0].detail).toBe(notSignedIn);
    expect(report.skillProviders).toEqual(['claude', 'codex']);
    for (const skill of skills) {
      const source = await readFile(path.join(packageSkills, skill, 'SKILL.md'), 'utf8');
      expect(source).toMatch(new RegExp(`^---\\r?\\nname: ${skill}\\r?\\ndescription: .+\\r?\\n---\\r?\\n`));
      expect(await readFile(skillPath('.claude/skills', skill), 'utf8')).toBe(source);
      expect(await readFile(skillPath('.codex/skills', skill), 'utf8')).toBe(source);
    }
    expect(existsSync(path.join(home, '.gemini'))).toBe(false);
    expect(report.nextSteps).toEqual([
      'Run `bellox setup google-workspace` in a terminal on this machine and finish the Google Workspace sign-in in your browser. gwscli signs in with your own OAuth client: if it asks for one, create it as https://developers.google.com/workspace/guides/workspace-cli shows, then run `bellox setup google-workspace --credentials FILE`. (gwscli: no Google sign-in is stored for the commands BellOx runs)',
      'Run `bellox setup github` in a terminal on this machine and finish the GitHub sign-in in your browser. (gh: a github.com account has no working sign-in, or GitHub could not be reached)',
      'Run `bellox setup ticktick` in a terminal on this machine and finish the TickTick sign-in in your browser. (ticktick: no sign-in is stored)',
      linkStep,
    ]);
  }, 60_000);

  it('names the install step when the package manager fails', async () => {
    await install('brew', 'npm');
    const { status, report } = runJson(['setup', 'github'], { FAKE_INSTALL_FAIL: 'gh' });
    expect(status).toBe(2);
    expect(report.integrations).toEqual([{ name: 'github', title: 'GitHub', tool: 'gh', state: 'not-installed', skillInstalled: false }]);
    expect(report.nextSteps).toEqual(['Install gh (see https://cli.github.com for your system), then run `bellox setup github`.']);
  }, 60_000);

  it('saves the tracker with the account, keeps the app settings, then skips what is ready', async () => {
    await install('gwscli', 'gh', 'ticktick', 'brew', 'npm');
    await signIn('gwscli', 'gh', 'ticktick');
    await mkdir(path.join(home, '.gemini', 'antigravity'), { recursive: true });
    await mkdir(path.dirname(skillPath('.claude/skills', 'bellox-github')), { recursive: true });
    await writeFile(skillPath('.claude/skills', 'bellox-github'), 'an older copy');
    await writeFile(path.join(home, '.claude', 'skills', 'unrelated.md'), 'kept');
    await startAccount({ schemaVersion: 2, experiments: true });

    const first = runJson(['setup', '--all', '--tracker', 'ticktick']);
    expect(first.status).toBe(0);
    expect(first.report).toMatchObject({ status: 'ready', tracker: 'ticktick', nextSteps: [], skillProviders: ['claude', 'agy'] });
    expect(await account()).toMatchObject({ settings: { schemaVersion: 2, experiments: true, taskTracker: 'ticktick' }, version: 2 });
    expect(existsSync(machineSettings())).toBe(false);
    const source = await readFile(path.join(packageSkills, 'bellox-github', 'SKILL.md'), 'utf8');
    expect(await readFile(skillPath('.claude/skills', 'bellox-github'), 'utf8')).toBe(source);
    expect(await readFile(skillPath('.gemini/config/skills', 'bellox-github'), 'utf8')).toBe(source);
    expect(await readFile(path.join(home, '.claude', 'skills', 'unrelated.md'), 'utf8')).toBe('kept');

    const second = runJson(['setup', '--all']);
    expect(second.status).toBe(0);
    expect(second.report).toMatchObject({ status: 'ready', tracker: 'ticktick', nextSteps: [] });
    expect((await account()).version).toBe(2);
    expect((await calls()).every(([, ...args]) => ['status', 'get_user_profile'].some((action) => args.includes(action)))).toBe(true);

    expect(runJson(['setup', '--all', '--tracker', 'github']).report.tracker).toBe('github');
    expect(await account()).toMatchObject({ settings: { experiments: true, taskTracker: 'github' }, version: 3 });
    expect(runJson(['tracker', 'show']).report).toEqual({ tracker: 'github', projects: [] });
    expect(run(['tracker', 'show']).stdout.trim()).toBe('github');
  }, 60_000);

  it('saves onto the newest account settings when the app saved them meanwhile', async () => {
    await install('gwscli', 'gh', 'ticktick');
    await signIn('gwscli', 'gh', 'ticktick');
    await startAccount({ schemaVersion: 2, experiments: true }, { schemaVersion: 2, experiments: false, viewInline: true });
    expect(runJson(['setup', '--all', '--tracker', 'github']).status).toBe(0);
    const stored = await account();
    expect(stored.settings).toEqual({ schemaVersion: 2, experiments: false, viewInline: true, taskTracker: 'github' });
    expect(stored.version).toBe(3);
    expect(stored.requests.filter((request) => request === 'POST /v1/account/settings')).toHaveLength(2);
  }, 60_000);

  it('sets up one integration without the tracker question', async () => {
    await install('gh');
    await signIn('gh');
    const { status, report } = runJson(['setup', 'github']);
    expect(status).toBe(0);
    expect(report).toEqual({
      status: 'ready',
      integrations: [{ name: 'github', title: 'GitHub', tool: 'gh', state: 'ready', skillInstalled: true }],
      tracker: null,
      skillProviders: ['claude'],
      nextSteps: [],
    });
    expect(await calls()).toEqual([['gh', 'auth', 'status', '--hostname', 'github.com']]);
  }, 60_000);

  it('walks every integration in a terminal: sign-ins with the Google OAuth client, then the tracker', async () => {
    await install('gwscli', 'gh', 'ticktick');
    await startAccount();
    const result = await runInTerminal(
      ['setup', '--all', '--credentials', 'client.json'],
      [
        [/Start the Google sign-in in your browser\? \(Y\/n\)/, ''],
        [/Start the GitHub sign-in in your browser\? \(Y\/n\)/, ''],
        [/Start the TickTick sign-in in your browser\? \(Y\/n\)/, 'y'],
        [/Task tracker \(ticktick or github/, 'GitHub'],
      ],
    );
    expect(result.status, result.output).toBe(0);
    expect((await calls()).filter(signInCall)).toEqual([
      googleLogin,
      ['gh', 'auth', 'login', '--hostname', 'github.com', '--web'],
      ['ticktick', 'auth', 'login'],
    ]);
    // The OAuth client goes to gwscli by its full path, just before the sign-in.
    const googleCalls = (await calls()).filter(([tool]) => tool === 'gwscli');
    expect(googleCalls.slice(1, 3)).toEqual([['gwscli', 'auth', 'setup', `--oauth_client_file=${path.join(realpathSync(directory), 'client.json')}`], googleLogin]);
    expect((await account()).settings).toEqual({ taskTracker: 'github' });
    expect(result.output).toContain('Google Workspace (gwscli): ready');
    expect(result.output).toContain('GitHub (gh): ready');
    expect(result.output).toContain('Task tracker: github');
    expect(result.output).toContain('Usage skills installed for: claude');
  }, 60_000);

  it('keeps or changes the saved tracker when setup runs again in a terminal', async () => {
    await install('gwscli', 'gh', 'ticktick');
    await signIn('gwscli', 'gh', 'ticktick');
    await startAccount({ taskTracker: 'ticktick' });

    const kept = await runInTerminal(['setup', '--all'], [[/Task tracker \(ticktick or github, empty keeps ticktick\)/, '']]);
    expect(kept.status, kept.output).toBe(0);
    expect(await account()).toMatchObject({ settings: { taskTracker: 'ticktick' }, version: 1 });

    const changed = await runInTerminal(['setup', '--all'], [[/Task tracker \(ticktick or github, empty keeps ticktick\)/, 'github']]);
    expect(changed.status, changed.output).toBe(0);
    expect(await account()).toMatchObject({ settings: { taskTracker: 'github' }, version: 2 });
    expect(changed.output).toContain('Task tracker: github');
    expect((await calls()).some(signInCall)).toBe(false);
  }, 60_000);

  it('lets the User skip each sign-in in a terminal, and asks no tracker it cannot save', async () => {
    await install('gwscli', 'gh', 'ticktick');
    const result = await runInTerminal(['setup', '--all'], [
      [/Start the Google sign-in/, 'n'],
      [/Start the GitHub sign-in/, '\x03'],
      [/Start the TickTick sign-in/, 'n'],
    ]);
    expect(result.status, result.output).toBe(2);
    expect((await calls()).some(signInCall)).toBe(false);
    for (const label of ['Google Workspace (gwscli)', 'GitHub (gh)', 'TickTick (ticktick)']) {
      expect(result.output.split(`${label}: not signed in`)).toHaveLength(2);
    }
    expect(result.output).not.toContain('Task tracker (');
    expect(result.output).toContain('- Run `bellox setup google-workspace` in a terminal');
    expect(result.output).toContain('- Link account control');
    expect(existsSync(machineSettings())).toBe(false);
  }, 60_000);

  it('stops entirely when Ctrl+C reaches a running sign-in', async () => {
    await install('gh');
    // Like a shell, this stand-in survives Ctrl+C and keeps the terminal open for two seconds afterwards.
    const shell = 'process.on("SIGINT", () => {}); require("node:child_process").spawn(process.execPath, process.argv.slice(1), { stdio: "inherit" })'
      + '.on("exit", () => setTimeout(() => process.exit(0), 2000));';
    await runInTerminal(['setup', 'github'], [[/Start the GitHub sign-in/, ''], [/Waiting for the browser/, '\x03']], { FAKE_GH_LOGIN_WAITS: '1' }, ['-e', shell, cli]);
    // No setup process carries on after Ctrl+C: nothing checks gh again.
    expect(await calls()).toEqual([
      ['gh', 'auth', 'status', '--hostname', 'github.com'],
      ['gh', 'auth', 'login', '--hostname', 'github.com', '--web'],
    ]);
  }, 60_000);

  it('rejects unknown names, trackers, misplaced options, and picks it cannot save', async () => {
    expect(runJson(['setup', 'linear'])).toMatchObject({ status: 2, stderr: '', report: { code: 'usage', error: 'Use bellox setup [--account EMAIL] [--provider codex|claude] [--credentials FILE] [--json].' } });
    expect(runJson(['setup', '--unknown'])).toMatchObject({ status: 2, stderr: '', report: { code: 'usage', error: 'Invalid setup arguments. Run bellox setup --help.' } });
    // Tracker/place flags and named integrations explicitly select integration setup.
    expect(runJson(['setup', 'linear', '--tracker', 'github'])).toMatchObject({ status: 1, report: { error: 'Unknown integration: linear. Choose google-workspace, github or ticktick.' } });
    expect(runJson(['setup', '--all', '--tracker', 'linear'])).toMatchObject({ status: 1, report: { error: 'Unknown task tracker: linear. Choose ticktick or github.' } });
    expect(runJson(['setup', 'github', '--credentials', 'client.json'])).toMatchObject({ status: 1, report: { error: '--credentials requires google-workspace or --all.' } });
    // The Google Cloud project options are gone: gwscli takes only the OAuth client.
    expect(runJson(['setup', 'google-workspace', '--gcloud-project', 'fixture-project']).status).toBe(1);
    expect(runJson(['setup', '--all', '--project', 'Alpha'])).toMatchObject({ status: 1, report: { error: '--project and --place go together.' } });
    expect(runJson(['setup', '--place', 'Work'])).toMatchObject({ status: 1, report: { error: '--project and --place go together.' } });
    // Without the account-control link nothing can be saved with the account, and nothing is saved on the machine.
    expect(runJson(['setup', '--all', '--tracker', 'ticktick'])).toMatchObject({ status: 1, report: { error: notLinked } });
    expect(runJson(['setup', '--project', 'Alpha', '--place', 'Work'])).toMatchObject({ status: 1, report: { error: notLinked } });
    expect(runJson(['tracker', 'show'])).toMatchObject({ status: 1, report: { error: notLinked } });
    expect(existsSync(machineSettings())).toBe(false);

    await startAccount({ schemaVersion: 2 });
    expect(runJson(['setup', '--project', 'Alpha', '--place', 'Work'])).toMatchObject({
      status: 1, report: { error: 'Choose the task tracker with --tracker ticktick or --tracker github before a place.' },
    });
    expect(runJson(['setup', '--all', '--tracker', 'github', '--project', 'Alpha', '--place', 'octo'])).toMatchObject({
      status: 1, report: { error: 'A GitHub repository place looks like OWNER/REPO.' },
    });
    expect(runJson(['setup', '--all', '--tracker', 'ticktick', '--project', 'Alpha', '--place', 'Work'])).toMatchObject({
      status: 1, report: { error: 'No Project Alpha in this account. Run bellox project list.' },
    });
    expect(await account()).toMatchObject({ settings: { schemaVersion: 2 }, version: 1 });
    expect((await account()).requests).not.toContain('POST /v1/account/settings');

    const text = run(['tracker', 'show', 'extra']);
    expect(text.status).toBe(1);
    expect(text.stderr).toContain('Usage: bellox tracker show [--project PROJECT] [--json]');
    expect(await calls()).toEqual([]);
  }, 60_000);

  it('stops waiting for a Project list that does not come, and names it', async () => {
    await install('gwscli', 'gh', 'ticktick');
    await signIn('gwscli', 'gh', 'ticktick');
    await startAccount({ taskTracker: 'ticktick' }, undefined, ['/v1/projects']);
    const started = Date.now();
    const { status, report } = runJson(['setup', '--all']);
    expect(status).toBe(2);
    expect(report.nextSteps).toHaveLength(1);
    expect(report.nextSteps[0]).toMatch(/^List the account's Projects to choose where each keeps its tasks, then run `bellox setup` again\. \(.*timeout of 15000ms exceeded\)$/);
    expect(Date.now() - started).toBeLessThan(28_000);
  }, 60_000);

  it('stops waiting for account settings that do not come, and names it', async () => {
    await startAccount({ taskTracker: 'ticktick' }, undefined, ['/v1/account/settings']);
    expect(runJson(['tracker', 'show'])).toMatchObject({ status: 1, report: { error: 'The HappyHerd server did not answer within 15 seconds.' } });
  }, 60_000);

  it('counts Google Workspace as ready once gwscli names the signed-in account, after one sign-in for every command BellOx runs', async () => {
    await install('gwscli');
    const unsigned = runJson(['integration', 'check', 'google-workspace']);
    expect(unsigned.status).toBe(2);
    expect(unsigned.report.integrations[0]).toMatchObject({ state: 'not-signed-in', detail: notSignedIn });

    const result = await runInTerminal(['setup', 'google-workspace'], [[/Start the Google sign-in in your browser\? \(Y\/n\)/, '']]);
    expect(result.status, result.output).toBe(0);
    const profile = ['gwscli', 'people', 'get_user_profile'];
    expect(await calls()).toEqual([profile, profile, googleLogin, profile]);
    expect(runJson(['integration', 'check', 'google-workspace']).status).toBe(0);
  }, 60_000);

  it('copies the Hub once the BellOx Drive folder is chosen, keeps it on a second run, and stops at a damaged record', async () => {
    await install('gwscli');
    await signIn('gwscli');
    const google = path.join(home, '.happyherd', 'google');
    const record = path.join(google, 'hub.json');
    const hubCalls = async () => (await calls()).filter(([tool, service]) => tool === 'gwscli' && (service === 'drive' || service === 'docs'))
      .map(([, service, command]) => `${service} ${command}`);

    // Before the folder is chosen, setup copies nothing and says how to go on.
    expect(runJson(['setup', 'google-workspace'])).toMatchObject({ status: 0, report: { status: 'ready', hub: { state: 'needs-drive-folder' }, nextSteps: [] } });
    expect(run(['setup', 'google-workspace']).stdout).toContain('BellOx Hub: not copied yet. Setup copies it once the BellOx Drive folder is chosen: run bellox drive ensure --account EMAIL, then bellox setup google-workspace again.');
    expect(await hubCalls()).toEqual([]);

    await mkdir(google, { recursive: true });
    await writeFile(path.join(google, 'drive-folder.json'), JSON.stringify({ account: 'fixture@example.com', id: 'fixture-folder', name: 'BellOx' }));
    const scenario = path.join(directory, 'gwscli-scenario');
    await mkdir(scenario);
    const file = { id: 'fixture-hub', title: 'BellOx Hub', mimeType: 'application/vnd.google-apps.document', parentId: 'fixture-folder', trashed: false };
    const tab = (tabId: string, title: string, content: string) => ({
      tabProperties: { tabId, title },
      documentTab: { body: { content: [{ sectionBreak: {} }, { startIndex: 1, paragraph: { elements: [{ startIndex: 1, textRun: { content } }] } }] } },
    });
    const read = (...tabs: unknown[]) => ({ stdout: { content: { documentId: 'fixture-hub', tabs } } });
    const resolvedReadme = { tabProperties: { tabId: 't.0', title: 'README' }, documentTab: { body: { content: [
      { sectionBreak: {} }, { startIndex: 1, paragraph: { elements: [
        { startIndex: 1, person: { personProperties: { email: 'fixture@example.com', name: 'Fixture' } } },
        { startIndex: 2, textRun: { content: '\n' } },
      ] } },
    ] } } };
    await writeFile(path.join(scenario, 'scenario.json'), JSON.stringify({
      'drive search_files': { stdout: { files: [] } },
      'drive create_file': { stdout: file },
      'drive get_file_metadata': { stdout: file },
      'docs read_doc': [read(tab('t.0', 'Tab 1', '{{OWNER}}\n')), read(resolvedReadme, tab('t.1', 'Projects', '\n'), tab('t.2', 'Global Rules', '\n'))],
      'docs update_doc': { stdout: { replies: [] } },
    }));
    const withHub = { FAKE_GWSCLI_DIR: scenario, FAKE_GWSCLI_STANDIN: gwscliStandIn };
    const link = 'https://docs.google.com/document/d/fixture-hub/edit';

    const first = runJson(['setup', 'google-workspace'], withHub);
    expect(first).toMatchObject({ status: 0, report: { status: 'ready', hub: { state: 'created', id: 'fixture-hub', link }, nextSteps: [] } });
    const second = runJson(['setup', 'google-workspace'], withHub);
    expect(second).toMatchObject({ status: 0, report: { status: 'ready', hub: { state: 'kept', id: 'fixture-hub', link }, nextSteps: [] } });
    expect(run(['setup', 'google-workspace'], withHub).stdout).toContain(`BellOx Hub: ${link} (kept as it is)`);
    // One copy: the second and third runs only check the recorded Hub.
    expect(await hubCalls()).toEqual(['drive search_files', 'drive create_file', 'docs read_doc', 'docs update_doc', 'docs read_doc', 'docs update_doc',
      'drive get_file_metadata', 'drive get_file_metadata']);
    const owner = (await calls()).find(([tool, , command]) => tool === 'gwscli' && command === 'update_doc');
    expect(owner).toContain('--requests={"insertPerson":{"personProperties":{"email":"fixture@example.com"},"location":{"index":1,"tabId":"t.0"}}}');
    expect(JSON.parse(await readFile(record, 'utf8'))).toEqual({ account: 'fixture@example.com', id: 'fixture-hub', filled: true });

    // A damaged record stops setup with its path; it stays as it is, and nothing is copied.
    await writeFile(record, '{"account": "fixture@example.com"');
    const damaged = runJson(['setup', 'google-workspace'], withHub);
    expect(damaged).toMatchObject({ status: 2, report: { status: 'action-required', hub: { state: 'failed' } } });
    expect(damaged.report.nextSteps).toEqual([expect.stringMatching(/^BellOx Hub: BellOx could not read its Hub record: .* Fix or delete /)]);
    expect(damaged.report.nextSteps[0]).toContain(`Fix or delete ${record}, then run bellox hub ensure`);
    expect(await readFile(record, 'utf8')).toBe('{"account": "fixture@example.com"');
    expect((await hubCalls()).filter((command) => command === 'drive create_file')).toHaveLength(1);
  }, 60_000);

  it('reports a skills folder it cannot write and goes on', async () => {
    await install('gwscli', 'gh', 'ticktick');
    await signIn('gwscli', 'gh', 'ticktick');
    await startAccount();
    const folder = path.join(home, '.claude', 'skills');
    await mkdir(folder, { recursive: true });
    // Permission bits do not deny writes for root or on Windows. Inject the
    // same mkdir failure in the CLI subprocess, only for this fixture folder.
    const preload = path.join(directory, 'deny-skills-write.cjs');
    await writeFile(preload, `
const fs = require('node:fs/promises');
const path = require('node:path');
const originalMkdir = fs.mkdir;
const denied = path.resolve(${JSON.stringify(folder)});
fs.mkdir = async (target, ...options) => {
  if (typeof target === 'string' && path.dirname(path.resolve(target)) === denied) {
    const error = new Error("EACCES: permission denied, mkdir '" + target + "'");
    Object.assign(error, { code: 'EACCES', syscall: 'mkdir', path: target });
    throw error;
  }
  return originalMkdir(target, ...options);
};
require('node:module').syncBuiltinESMExports();
`);
    const { status, report } = runJson(['setup', '--all', '--tracker', 'github'], {
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
      USERPROFILE: home,
    });
    expect(status).toBe(2);
    expect((await account()).settings).toEqual({ taskTracker: 'github' });
    for (const integration of report.integrations) {
      expect(integration).toMatchObject({ state: 'ready', skillInstalled: false });
      expect(integration.skillError).toMatch(/^EACCES: permission denied, mkdir '.+[\\/]bellox-/);
    }
    expect(report.nextSteps.map((step: string) => step.split(':')[0])).toEqual(['Copy the gwscli usage skill', 'Copy the gh usage skill', 'Copy the ticktick usage skill']);
    expect(report.nextSteps[1]).toMatch(/\. Make that folder writable, then run `bellox setup github`\.$/);
  }, 60_000);

  it('prints help without running any tool', async () => {
    const setup = run(['setup', '--help']);
    expect(setup.status).toBe(0);
    expect(setup.stderr).toBe('');
    expect(setup.stdout).toContain('BellOx setup');
    expect(setup.stdout).toContain('bellox setup [--account EMAIL] [--provider codex|claude] [--credentials FILE] [--json]');
    expect(setup.stdout).toContain('Drive folder and filled Hub, and creates or reuses the persistent OldBlue thread.');
    expect(setup.stdout).toContain('No BellOx account, bundled server, daemon or second terminal is required.');
    expect(setup.stdout).toContain('Explicit integration setup connects only the selected tool.');
    expect(setup.stdout).not.toContain('--link-account');
    for (const args of [
      ['setup', 'google-workspace', '--help'], ['setup', 'github', '--help'], ['setup', 'ticktick', '--help'], ['setup', '--all', '--help'],
      ['integration'], ['integration', '--help'], ['tracker'], ['tracker', '--help'],
    ]) {
      const result = run(args);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('Usage:');
      expect(result.stderr).toBe('');
    }
    const setupHelp = run(['setup', '--all', '--help']).stdout;
    expect(setupHelp).toContain('Bare bellox setup prepares Google, the Hub and native OldBlue.');
    expect(setupHelp).toContain('bellox setup [NAME] --project PROJECT --place PLACE [--tracker ticktick|github] [--json]');
    expect(setupHelp).toContain('Both are kept with the account');
    expect(run(['tracker', '--help']).stdout).toContain('bellox tracker show [--project PROJECT] [--json]');
    expect(await calls()).toEqual([]);
  }, 60_000);
});

describe("the place of each Project's tasks", () => {
  const alpha = { id: 'p1', name: 'Alpha' };
  const beta = { id: 'p2', name: 'Beta' };

  it('asks for each place in a terminal, names the missing ones for agents, and shows them', async () => {
    await install('gwscli', 'gh', 'ticktick');
    await signIn('gwscli', 'gh', 'ticktick');
    await startAccount({ schemaVersion: 2 });
    const listProjects = async () => [alpha, beta];
    const first = await setupInProcess(['--all'], {
      interactive: true,
      listProjects,
      ask: answers([
        [/^Task tracker \(ticktick or github, empty to choose later\): $/, 'ticktick'],
        [/^TickTick list for Project Alpha \(empty skips\): $/, 'Work'],
        [/^TickTick list for Project Beta \(empty skips\): $/, ''],
      ]),
    });
    expect(first.status).toBe(2);
    expect(first.output).toContain("- Choose the TickTick list for Project Beta's tasks: `bellox setup --project p2 --place LIST`.");
    expect((await account()).settings).toEqual({
      schemaVersion: 2,
      taskTracker: 'ticktick',
      taskPlaces: { ticktick: { p1: { name: 'Alpha', place: 'Work' }, p2: { name: 'Beta' } } },
    });

    // An agent sets the last place by name, without a question.
    const agent = await setupInProcess(['--project', 'Beta', '--place', 'Home', '--json'], { interactive: false, listProjects });
    expect(agent.status).toBe(0);
    expect(JSON.parse(agent.output)).toMatchObject({ status: 'ready', tracker: 'ticktick', nextSteps: [] });
    expect(runJson(['tracker', 'show']).report).toEqual({
      tracker: 'ticktick',
      projects: [{ id: 'p1', name: 'Alpha', place: 'Work' }, { id: 'p2', name: 'Beta', place: 'Home' }],
    });
    expect(runJson(['tracker', 'show', '--project', 'Alpha']).report).toEqual({ tracker: 'ticktick', project: { id: 'p1', name: 'Alpha', place: 'Work' } });
    expect(runJson(['tracker', 'show', '--project', 'p2']).report.project).toEqual({ id: 'p2', name: 'Beta', place: 'Home' });
    expect(runJson(['tracker', 'show', '--project', 'Gamma']).report).toEqual({ tracker: 'ticktick', project: null });
    expect(run(['tracker', 'show']).stdout.trim()).toBe('ticktick\nAlpha: Work\nBeta: Home');

    // A renamed Project keeps its place; a Project that left the account is dropped.
    const later = await setupInProcess(['--all', '--json'], { interactive: false, listProjects: async () => [{ id: 'p2', name: 'Beta Two' }] });
    expect(later.status, later.output).toBe(0);
    expect((await account()).settings?.taskPlaces).toEqual({ ticktick: { p2: { name: 'Beta Two', place: 'Home' } } });
    expect(existsSync(machineSettings())).toBe(false);
  }, 60_000);

  it('keeps the places of each tracker apart and asks again until a GitHub place is OWNER/REPO', async () => {
    await install('gwscli', 'gh', 'ticktick');
    await signIn('gwscli', 'gh', 'ticktick');
    await startAccount({ taskTracker: 'ticktick', taskPlaces: { ticktick: { p1: { name: 'Alpha', place: 'Work' } } } });
    const listProjects = async () => [alpha];
    const github = await setupInProcess(['--all'], {
      interactive: true,
      listProjects,
      ask: answers([
        [/^Task tracker \(ticktick or github, empty keeps ticktick\): $/, 'github'],
        [/^GitHub repository \(OWNER\/REPO\) for Project Alpha \(empty skips\): $/, 'not a repository'],
        [/^GitHub repository \(OWNER\/REPO\) for Project Alpha \(empty skips\): $/, 'octo/tasks'],
      ]),
    });
    expect(github.status).toBe(0);
    expect((await account()).settings).toEqual({
      taskTracker: 'github',
      taskPlaces: { ticktick: { p1: { name: 'Alpha', place: 'Work' } }, github: { p1: { name: 'Alpha', place: 'octo/tasks' } } },
    });

    const version = (await account()).version;
    const again = await setupInProcess(['--all'], {
      interactive: true,
      listProjects,
      ask: answers([
        [/^Task tracker \(ticktick or github, empty keeps github\): $/, undefined],
        [/^GitHub repository \(OWNER\/REPO\) for Project Alpha \(empty keeps octo\/tasks\): $/, ''],
      ]),
    });
    expect(again.status).toBe(0);
    expect((await account()).version).toBe(version);
  }, 60_000);

  it('saves a given place without asking, even in a terminal', async () => {
    await install('gwscli', 'gh', 'ticktick');
    await signIn('gwscli', 'gh', 'ticktick');
    await startAccount({ taskTracker: 'ticktick' });
    const result = await setupInProcess(['--project', 'Alpha', '--place', 'Work'], { interactive: true, listProjects: async () => [alpha, beta], ask: answers([]) });
    expect(result.status).toBe(2);
    expect(result.output).toContain("- Choose the TickTick list for Project Beta's tasks: `bellox setup --project p2 --place LIST`.");
    expect((await account()).settings?.taskPlaces).toEqual({ ticktick: { p1: { name: 'Alpha', place: 'Work' }, p2: { name: 'Beta' } } });
  }, 60_000);

  it('names the Project list problem when the Projects cannot be listed', async () => {
    await install('gwscli', 'gh', 'ticktick');
    await signIn('gwscli', 'gh', 'ticktick');
    await startAccount();
    const result = await setupInProcess(['--tracker', 'ticktick', '--json'], {
      interactive: false,
      listProjects: async () => { throw new Error('The HappyHerd server could not be reached.'); },
    });
    expect(result.status).toBe(2);
    expect(JSON.parse(result.output).nextSteps).toEqual([
      "List the account's Projects to choose where each keeps its tasks, then run `bellox setup` again. (The HappyHerd server could not be reached.)",
    ]);
    expect((await account()).settings).toEqual({ taskTracker: 'ticktick' });
  }, 60_000);
});

describe('bellox integration', () => {
  it('lists and checks Google Workspace only, without gh, TickTick or the account settings, and changes nothing', async () => {
    await install('brew', 'npm');
    const google = { name: 'google-workspace', title: 'Google Workspace', tool: 'gwscli' };
    const empty = runJson(['integration', 'list']);
    expect(empty).toMatchObject({ status: 0, report: {
      status: 'action-required',
      integrations: [{ ...google, state: 'not-installed' }],
      nextSteps: ['Run `bellox setup google-workspace` to install gwscli and its usage skill.'],
    } });
    expect(empty.report).not.toHaveProperty('tracker');
    const text = run(['integration', 'list']);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('google-workspace  gwscli    not installed');
    expect(text.stdout).not.toMatch(/github|ticktick|Task tracker|account control/);
    expect(runJson(['integration', 'check']).status).toBe(2);

    // Ready once gwscli names the signed-in account, with neither gh nor TickTick on this machine.
    await install('gwscli');
    await signIn('gwscli');
    expect(runJson(['integration', 'check'])).toMatchObject({ status: 0, report: { status: 'ready', nextSteps: [] } });

    // gh and TickTick signed in and a tracker kept with the account change nothing: none of them is consulted.
    await install('gh', 'ticktick');
    await signIn('gh', 'ticktick');
    await startAccount({ taskTracker: 'github' });
    expect(runJson(['integration', 'list'])).toEqual({ status: 0, stderr: '', report: { status: 'ready', integrations: [{ ...google, state: 'ready' }], nextSteps: [] } });
    expect(await calls()).toEqual([['gwscli', 'people', 'get_user_profile'], ['gwscli', 'people', 'get_user_profile']]);
    expect((await account()).requests).toEqual([]);
    expect(existsSync(path.join(home, '.claude'))).toBe(false);
    expect(existsSync(machineSettings())).toBe(false);
  }, 60_000);

  it('checks one integration and exits 0 only when it is ready', async () => {
    // By name, check still takes github and ticktick: the usage skills that setup installs for them run it.
    await install('ticktick', 'gwscli');
    expect(runJson(['integration', 'check', 'ticktick'])).toMatchObject({ status: 2, report: { status: 'action-required' } });
    await signIn('ticktick');
    expect(runJson(['integration', 'check', 'ticktick'])).toMatchObject({ status: 0, report: { status: 'ready', nextSteps: [] } });
    expect(run(['integration', 'check', 'ticktick']).stdout).toContain('ticktick          ticktick  ready');

    await signIn('gwscli');
    expect(runJson(['integration', 'check', 'google-workspace']).report.integrations[0].state).toBe('ready');
    // Google refusing the profile is reported with its reason, not counted as ready.
    const denied = runJson(['integration', 'check', 'google-workspace'], { FAKE_GWSCLI_PROFILE: 'denied' });
    expect(denied.status).toBe(2);
    expect(denied.report.integrations[0]).toMatchObject({
      state: 'not-signed-in',
      detail: 'gwscli: PERMISSION_DENIED: the caller does not have permission',
    });
  }, 60_000);
});
