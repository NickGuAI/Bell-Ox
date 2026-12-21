import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
let root: string;
let home: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bellox-help-'));
  home = join(root, 'bellox');
  await mkdir(join(root, 'empty-bin'));
  await writeFile(join(root, 'provider.cjs'), `
    require('node:fs').writeFileSync(process.env.HELP_PROVIDER_MARKER, 'invoked');
    throw new Error('Help must not launch a provider');
  `);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function help(entry: string, flag: string, nodeFlags: string[] = []) {
  return spawnSync(process.execPath, [...nodeFlags, join(packageRoot, entry), flag], {
    cwd: root, encoding: 'utf8', timeout: 10_000,
    env: {
      ...process.env, CI: '1', HOME: join(root, 'user'), USERPROFILE: join(root, 'user'),
      BELLOX_HOME_DIR: home, PATH: join(root, 'empty-bin'),
      HAPPYHERD_SERVER_URL: 'http://127.0.0.1:9', HAPPYHERD_VARIANT: 'stable',
      HAPPYHERD_CLAUDE_PATH: join(root, 'provider.cjs'),
      HELP_PROVIDER_MARKER: join(root, 'provider-invoked'),
    },
  });
}

describe('public top-level help', () => {
  for (const entry of ['dist/index.mjs', 'bin/bellox.mjs']) {
    it.each(['--help', '-h', 'help'])(`${entry} %s describes the native journey without initializing services`, flag => {
      const result = help(entry, flag);
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toBe('');
      for (const text of ['Usage:', 'Default journey:', 'bellox setup', 'bellox oldblue status',
        'bellox pm list', 'bellox pm show', 'bellox pm send', 'bellox hub watch',
        'bellox worker', '--via codex|claude', '--via happyherd', '--via ssh', 'bellox cowork serve',
        'read-only', 'explicit consent', 'manual import', 'desktop visibility is unverified',
        'bellox setup google-workspace|github|ticktick']) {
        expect(result.stdout).toContain(text);
      }
      for (const retired of ['Earlier service-backed commands', 'bellox setup --legacy', '--server URL', '--recovery-file', '--link-account', 'bellox server', 'bellox daemon', '3005']) {
        expect(result.stdout).not.toContain(retired);
      }
      expect(result.stdout).not.toContain('pm send --legacy');
      expect(result.stdout).not.toContain('detected Cowork');
      expect(result.stdout).not.toContain('Start the bundled server and create an account');
      expect(result.stdout).not.toContain('Claude Code options (from claude --help)');
      expect(existsSync(home)).toBe(false);
      expect(existsSync(join(root, 'user'))).toBe(false);
      expect(existsSync(join(root, 'provider-invoked'))).toBe(false);
    });
  }

  it('leaves existing private state untouched through both launcher branches', async () => {
    await mkdir(home);
    // Deliberately invalid settings: help must not load even a damaged profile.
    const privateState = '{private-state-sentinel';
    await writeFile(join(home, 'settings.json'), privateState);
    await writeFile(join(home, 'agent.key'), 'private-account-sentinel');
    for (const flags of [[], ['--no-warnings', '--no-deprecation']]) {
      const result = help('bin/bellox.mjs', '--help', flags);
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toBe('');
      expect(result.stdout).not.toContain('private-state-sentinel');
      expect(result.stdout).not.toContain('private-account-sentinel');
      expect(result.stdout).not.toContain(root);
    }
    expect((await readdir(home)).sort()).toEqual(['agent.key', 'settings.json']);
    expect(await readFile(join(home, 'settings.json'), 'utf8')).toBe(privateState);
    expect(await readFile(join(home, 'agent.key'), 'utf8')).toBe('private-account-sentinel');
    expect(existsSync(join(root, 'provider-invoked'))).toBe(false);
  });
});


describe('retired bundled startup entry', () => {
  for (const entry of ['dist/index.mjs', 'bin/bellox.mjs']) {
    it.each([
      ['server'], ['server', '--help'], ['server', '--port', '3005'],
      ['server', '--host', '127.0.0.1', '--no-persist'],
      ['--legacy'], ['--server=https://server.invalid'],
      ['--server', 'https://server.invalid'], ['--recovery-file', 'saved.json'], ['--link-account'],
    ])(`${entry} rejects %j before runtime setup`, async (...args) => {
      await mkdir(home);
      const privateState = '{existing-private-state';
      await writeFile(join(home, 'settings.json'), privateState);
      const result = spawnSync(process.execPath, [join(packageRoot, entry), ...args], {
        cwd: root, encoding: 'utf8', timeout: 10_000,
        env: {
          ...process.env, BELLOX_HOME_DIR: home, PATH: join(root, 'empty-bin'),
          HAPPYHERD_SERVER_URL: 'http://127.0.0.1:9',
          HAPPYHERD_CLAUDE_PATH: join(root, 'provider.cjs'),
          HELP_PROVIDER_MARKER: join(root, 'provider-invoked'),
        },
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toContain('have been retired');
      expect(result.stdout).toBe('');
      expect(result.stderr).not.toContain(privateState);
      expect(await readFile(join(home, 'settings.json'), 'utf8')).toBe(privateState);
      expect(await readdir(home)).toEqual(['settings.json']);
      expect(existsSync(join(root, 'provider-invoked'))).toBe(false);
    });
  }
});
