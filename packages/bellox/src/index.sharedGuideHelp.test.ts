import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SHARED_CLI_MARKDOWN } from './agentContext/sharedKnowledgeTemplates';
import { NATIVE_SETUP_HELP } from './native/command.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'happyherd-guide-help-'));
  await mkdir(path.join(root, 'empty-bin'));
  await writeFile(path.join(root, 'claude-help.cjs'), "if (!process.argv.includes('--help')) process.exit(97); console.log('Isolated Claude help fixture');\n");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

// Keep rejection covered even after the retired server leaves the shared guide.
const commands = [...new Set([
  ...SHARED_CLI_MARKDOWN.match(/~~~sh\n([\s\S]*?)\n~~~/)![1].split('\n'),
  'bellox server --help',
])];

describe('installed shared guide help against the built CLI', () => {
  it.each(commands)('%s resolves without login, daemon, or provider startup', command => {
    const belloxHome = path.join(root, 'bellox');
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('../dist/index.mjs', import.meta.url)),
      ...command.split(' ').slice(1),
    ], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        CI: '1',
        HOME: path.join(root, 'home'),
        USERPROFILE: path.join(root, 'home'),
        BELLOX_HOME_DIR: belloxHome,
        HAPPYHERD_SERVER_URL: 'http://127.0.0.1:9',
        HAPPYHERD_WEBAPP_URL: 'http://127.0.0.1:9',
        HAPPYHERD_VARIANT: 'stable',
        // Explicitly override provider discovery, including its Homebrew fallback.
        HAPPYHERD_CLAUDE_PATH: path.join(root, 'claude-help.cjs'),
        PATH: path.join(root, 'empty-bin'),
      },
    });
    expect(result.error).toBeUndefined();
    if (command === 'bellox server --help') {
      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('Bundled server startup and service setup options have been retired. Use bellox setup for native setup.\n');
    } else {
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toBe('');
      if (command === 'bellox setup --help') {
        expect(result.stdout.trim()).toBe(NATIVE_SETUP_HELP.trim());
      } else {
        expect(result.stdout).toContain('Usage:');
      }
    }
    expect(result.stdout).not.toContain('Doctor diagnosis complete!');
    if (command === 'bellox --help') {
      expect(result.stdout).toContain('Default journey:');
      expect(result.stdout).toContain('bellox pm send');
      expect(result.stdout).not.toContain('Isolated Claude help fixture');
    }
    if (['bellox --help', 'bellox setup --help', 'bellox server --help'].includes(command)) {
      expect(result.stdout).not.toContain('Isolated Claude help fixture');
      expect(existsSync(belloxHome)).toBe(false);
      expect(existsSync(path.join(root, 'home'))).toBe(false);
    }
    for (const state of ['access.key', 'agent.key', 'daemon.state.json', 'daemon.state.json.lock', 'sessions.json', 'server-data', 'native']) {
      expect(existsSync(path.join(belloxHome, state))).toBe(false);
    }
  }, 15_000);
});
