import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ARTIFACT_HELP } from '../artifacts/index.js';
import { BACKUP_HELP } from '../backup/command.js';
import { ensureRoleFolder, rolePaths } from '../memory/roles.js';
import { main, ROOT_HELP } from './cli.js';
import { NATIVE_ROLE_HELP } from './roleCommands.js';
import { NATIVE_WATCH_HELP } from './watch.js';

// The public launcher runs the built native graph, which global setup builds.
const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
const launcher = join(packageRoot, 'bin', 'bellox.mjs');
let root: string;
let home: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bellox-cli-'));
  home = join(root, '.bellox');
  await mkdir(join(root, 'empty-bin'));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function bellox(args: string[], nodeFlags: string[] = []) {
  return spawnSync(process.execPath, [...nodeFlags, launcher, ...args], {
    cwd: root, encoding: 'utf8', timeout: 20_000,
    env: {
      ...process.env, CI: '1', HOME: join(root, 'user'), USERPROFILE: join(root, 'user'),
      // No codex, claude, gwscli or python3 can be found: no command here may start one.
      BELLOX_HOME_DIR: home, PATH: join(root, 'empty-bin'), BELLOX_PYTHON: 'not-installed',
    },
  });
}

const KEPT = ['Usage:', 'Default journey:', 'bellox setup', 'bellox oldblue status', 'bellox pm list', 'bellox pm show',
  'bellox pm send', 'bellox hub watch', 'bellox worker', '--via codex|claude', '--via happyherd', '--via ssh',
  'bellox cowork serve', 'bellox drive', 'bellox hub', 'bellox access', 'bellox artifact', 'bellox memory',
  'bellox backup', 'bellox credentials', 'bellox archive', 'read-only', 'explicit consent', 'manual import',
  'desktop visibility is unverified'];
// Every command group that left BellOx with the HappyHerd runtime.
const REMOVED = ['auth', 'logout', 'machine', 'project', 'session', 'daemon', 'automation', 'claude', 'codex',
  'agy', 'grok', 'dsh', 'acp', 'gemini', 'resume', 'connect', 'accounts', 'doctor', 'sandbox', 'notify', 'bye',
  'integration', 'tracker'];
// Not in the help either: the retired server, and commander, whose one form left is the reflector's hidden list.
const UNLISTED = [...REMOVED, 'server', 'commander'];

describe('bellox --help', () => {
  it.each(['--help', '-h', 'help'])('%s lists every kept command and no removed one, without creating state', flag => {
    const result = bellox([flag]);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout.trim()).toBe(ROOT_HELP.trim());
    for (const text of KEPT) expect(result.stdout).toContain(text);
    for (const command of UNLISTED) expect(result.stdout).not.toMatch(new RegExp(`bellox ${command}\\b`));
    for (const text of ['setup google-workspace', 'oldblue ensure', 'pm create', 'pm remove', '--legacy', '3005', 'sync server']) {
      expect(result.stdout).not.toContain(text);
    }
    expect(existsSync(home)).toBe(false);
    expect(existsSync(join(root, 'user'))).toBe(false);
  });

  it('leaves existing private state untouched, with or without Node warning flags', async () => {
    await mkdir(home);
    await writeFile(join(home, 'settings.json'), '{private-state-sentinel');
    for (const flags of [[], ['--no-warnings', '--no-deprecation']]) {
      const result = bellox(['--help'], flags);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).not.toContain('private-state-sentinel');
    }
    expect(await readdir(home)).toEqual(['settings.json']);
    expect(await readFile(join(home, 'settings.json'), 'utf8')).toBe('{private-state-sentinel');
  });
});

describe('bellox --version', () => {
  it.each(['--version', '-v'])('%s prints the package version without warnings or state', async flag => {
    const { version } = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as { version: string };
    const result = bellox([flag]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(`bellox version: ${version}`);
    expect(result.stderr).toBe('');
    expect(existsSync(home)).toBe(false);
  });
});

describe('removed and retired commands', () => {
  it.each(REMOVED.map(command => [command]))('bellox %s is unknown and touches nothing', command => {
    const result = bellox([command, 'list', '--json']);
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr.trim()).toBe('Unknown command. Run bellox --help for supported commands.');
    expect(result.stdout).toBe('');
    expect(existsSync(home)).toBe(false);
  });

  it.each([['oldblue', 'ensure'], ['pm', 'create'], ['pm', 'remove', 'project-a'], ['pm', 'list', '--legacy']])(
    'bellox %s %s of the runtime OldBlue and PMs is unknown', (...args) => {
      const result = bellox(args);
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toContain('Unknown command');
      expect(existsSync(join(home, 'native'))).toBe(false);
    });

  it.each([
    ['server'], ['server', '--port', '3005'], ['--legacy'], ['--server=https://server.invalid'],
    ['--server', 'https://server.invalid'], ['--recovery-file', 'saved.json'], ['--link-account'],
  ])('rejects the retired startup form %j before touching state', async (...args) => {
    await mkdir(home);
    await writeFile(join(home, 'settings.json'), '{existing-private-state');
    const result = bellox(args);
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toContain('have been retired');
    expect(result.stdout).toBe('');
    expect(await readdir(home)).toEqual(['settings.json']);
  });

  it.each([['google-workspace'], ['github'], ['ticktick'], ['--all'], ['--tracker', 'github'], ['--project', 'p', '--place', 'x']])(
    'setup %j names the native setup instead and changes nothing', (...args) => {
      const text = bellox(['setup', ...args]);
      expect(text.status, text.stderr).toBe(2);
      expect(text.stderr).toContain('Run bellox setup');
      const json = bellox(['setup', ...args, '--json']);
      expect(json.status).toBe(2);
      expect(JSON.parse(json.stdout)).toMatchObject({ code: 'usage', error: expect.stringContaining('removed') });
      expect(existsSync(home)).toBe(false);
    });
});

describe('kept commands through the launcher', () => {
  it('reaches the artifact commands', async () => {
    const help = bellox(['artifact', '--help']);
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout.trim()).toBe(ARTIFACT_HELP);
    const list = bellox(['artifact', 'list', '--json']);
    expect(list.status, list.stderr).toBe(0);
    expect(JSON.parse(list.stdout)).toEqual({ artifacts: [] });
    await writeFile(join(root, 'page.html'), '<h1>Page</h1>');
    const publish = bellox(['artifact', 'publish', join(root, 'page.html'), '--json']);
    expect(publish.status, publish.stderr).toBe(1);
    expect(JSON.parse(publish.stdout)).toMatchObject({ code: 'missing' });
    expect(bellox(['artifact', 'nothing']).status).toBe(2);
  }, 60_000);

  it('reaches the backup commands and stays offline without a Google selection', async () => {
    const help = bellox(['backup', '--help']);
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout.trim()).toBe(BACKUP_HELP);
    const status = bellox(['backup', 'status', '--json']);
    expect(status.status, status.stderr).toBe(0);
    expect(JSON.parse(status.stdout)).toEqual({ pending: 0 });
    const now = bellox(['backup', 'now', '--json']);
    expect(now.status, now.stderr).toBe(1);
    expect(JSON.parse(now.stdout)).toMatchObject({ code: 'setup-required' });
    expect(JSON.parse(now.stdout).error).toContain('bellox drive ensure --account EMAIL');
    await expect(access(join(home, 'backup'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(bellox(['backup', 'nothing']).status).toBe(2);
  }, 60_000);

  it('reaches credentials, archive and memory help without Google or a provider', () => {
    for (const command of ['credentials', 'archive', 'memory']) {
      const result = bellox([command, '--help']);
      expect(result.status, `${command}: ${result.stderr}`).toBe(0);
      expect(result.stdout).toContain(`bellox ${command}`);
    }
  }, 60_000);

  it('reaches hub watch and the saved native roles', () => {
    const watch = bellox(['hub', 'watch', '--help']);
    expect(watch.status, watch.stderr).toBe(0);
    expect(watch.stdout.trim()).toBe(NATIVE_WATCH_HELP.trim());
    const roles = bellox(['oldblue', '--help']);
    expect(roles.status, roles.stderr).toBe(0);
    expect(roles.stdout.trim()).toBe(NATIVE_ROLE_HELP.trim());
    const managers = bellox(['pm', 'list', '--json']);
    expect(managers.status, managers.stderr).toBe(0);
    expect(JSON.parse(managers.stdout)).toMatchObject({ type: 'pm-list', mode: 'native', projectManagers: [] });
  }, 60_000);

  it('reaches drive, hub and access without a Google call when nothing is recorded', () => {
    const drive = bellox(['drive', 'show', '--json']);
    expect(drive.status, drive.stderr).toBe(0);
    expect(JSON.parse(drive.stdout)).toMatchObject({ name: 'BellOx', id: null });
    const hub = bellox(['hub', 'show', '--json']);
    expect(hub.status, hub.stderr).toBe(2);
    expect(JSON.parse(hub.stdout).hint).toContain('bellox hub ensure');
    const accessHelp = bellox(['access', '--help']);
    expect(accessHelp.status, accessHelp.stderr).toBe(0);
    expect(accessHelp.stdout).toContain('bellox access');
  }, 60_000);

  it('prints the role roster the memory reflector reads', async () => {
    const workspace = join(root, 'work');
    await ensureRoleFolder(home, { id: 'oldblue', name: 'OldBlue', workspace, role: 'BellOx super agent' });
    const result = bellox(['commander', 'list', '--json']);
    expect(result.status, result.stderr).toBe(0);
    const roster = JSON.parse(result.stdout);
    expect(roster.commanders).toEqual([expect.objectContaining({
      id: 'oldblue', name: 'OldBlue', workspace, commanderPath: rolePaths(await realHome(), 'oldblue').roleFile,
    })]);
    expect(bellox(['commander', 'create', '--manifest', 'x.json']).status).toBe(2);
    expect(bellox(['commander', '--help']).stdout).toContain('memory reflector');
  }, 60_000);
});

describe('main', () => {
  it('reports a data-command error as one line, without its stack', async () => {
    const lines: string[] = [];
    expect(await main(['drive', 'nothing'], { print: line => lines.push(line), error: line => lines.push(line) })).toBe(1);
    expect(lines).toEqual(['Error: Unknown drive command: nothing']);
  });
});

async function realHome(): Promise<string> {
  const { realpath } = await import('node:fs/promises');
  return realpath(home);
}
