import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SHARED_CLI_MARKDOWN } from './agentContext/sharedKnowledgeTemplates';
import { ARCHIVE_HELP } from './archive/command.js';
import { BACKUP_HELP } from './backup/command.js';
import { MEMORY_USAGE } from './commands/memory.js';
import { CREDENTIALS_HELP } from './credentials/command.js';
import { NATIVE_SETUP_HELP } from './native/command.js';
import { NATIVE_ROLE_HELP } from './native/roleCommands.js';
import { WORKER_HELP } from './native/workerCommand.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'happyherd-guide-help-'));
  await mkdir(path.join(root, 'empty-bin'));
  await writeFile(path.join(root, 'claude-help.cjs'), "require('node:fs').writeFileSync(process.env.HELP_PROVIDER_MARKER, 'invoked'); process.exit(97);\n");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

// Native help has command-specific text; several commands have no Usage: heading.
const nativeHelp: Record<string, string> = {
  'bellox setup --help': NATIVE_SETUP_HELP,
  'bellox oldblue --help': NATIVE_ROLE_HELP,
  'bellox pm --help': NATIVE_ROLE_HELP,
  'bellox worker --help': WORKER_HELP,
  'bellox memory --help': MEMORY_USAGE,
  'bellox backup --help': BACKUP_HELP,
  'bellox archive --help': ARCHIVE_HELP,
  'bellox credentials --help': CREDENTIALS_HELP,
};

const commands = [...new Set([
  ...SHARED_CLI_MARKDOWN.match(/~~~sh\n([\s\S]*?)\n~~~/)![1].split('\n'),
  ...Object.keys(nativeHelp),
  // Keep imported capability coverage when the guide moves it out of the first block.
  'bellox session --help',
  'bellox session create --help',
  'bellox session inspect --help',
  'bellox session send --help',
  'bellox session set-project --help',
  'bellox session set-settings --help',
  'bellox project --help',
  'bellox session side-chat --help',
  'bellox resume --help',
  'bellox machine --help',
  'bellox daemon --help',
  'bellox commander --help',
  'bellox automation --help',
  'bellox auth --help',
  'bellox connect --help',
  'bellox accounts --help',
  'bellox doctor --help',
  'bellox sandbox --help',
  'bellox notify --help',
  // Keep rejection covered even after the retired server leaves the shared guide.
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
        HELP_PROVIDER_MARKER: path.join(root, 'provider-invoked'),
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
      if (nativeHelp[command] !== undefined) {
        expect(result.stdout.trim()).toBe(nativeHelp[command].trim());
      } else {
        expect(result.stdout).toContain('Usage:');
      }
    }
    expect(existsSync(path.join(root, 'provider-invoked'))).toBe(false);
    expect(result.stdout).not.toContain('Doctor diagnosis complete!');
    if (command === 'bellox --help') {
      expect(result.stdout).toContain('Default journey:');
      expect(result.stdout).toContain('bellox pm send');
    }
    if (nativeHelp[command] !== undefined || ['bellox --help', 'bellox server --help'].includes(command)) {
      expect(existsSync(belloxHome)).toBe(false);
      expect(existsSync(path.join(root, 'home'))).toBe(false);
    }
    for (const state of ['access.key', 'agent.key', 'daemon.state.json', 'daemon.state.json.lock', 'sessions.json', 'server-data', 'native']) {
      expect(existsSync(path.join(belloxHome, state))).toBe(false);
    }
  }, 15_000);
});
