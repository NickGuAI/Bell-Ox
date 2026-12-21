import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import packageJson from '../package.json';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
let root: string;
let stagedPackage: string;
let belloxHome: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'bellox-package-guidance-'));
  stagedPackage = path.join(root, 'package');
  belloxHome = path.join(root, 'custom bellox home');
  await mkdir(path.join(stagedPackage, 'scripts'), { recursive: true });
  await mkdir(path.join(root, 'empty-bin'));
  await copyFile(path.join(packageRoot, 'scripts', 'seed-shared-knowledge.cjs'), path.join(stagedPackage, 'scripts', 'seed-shared-knowledge.cjs'));
  await writeFile(path.join(root, 'claude-help.cjs'), "if (!process.argv.includes('--help')) process.exit(97); console.log('Isolated Claude help fixture');\n");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function environment() {
  return {
    ...process.env,
    HOME: path.join(root, 'os-home'),
    USERPROFILE: path.join(root, 'os-home'),
    BELLOX_HOME_DIR: belloxHome,
    HAPPYHERD_SERVER_URL: 'http://127.0.0.1:9',
    HAPPYHERD_WEBAPP_URL: 'http://127.0.0.1:9',
    HAPPYHERD_CLAUDE_PATH: path.join(root, 'claude-help.cjs'),
    HAPPYHERD_VARIANT: 'stable',
    PATH: path.join(root, 'empty-bin'),
    CI: '1',
  };
}

function runCli(...args: string[]) {
  return spawnSync(process.execPath, [path.join(stagedPackage, 'dist', 'index.mjs'), ...args], {
    cwd: stagedPackage,
    encoding: 'utf8',
    timeout: 10_000,
    env: environment(),
  });
}

function expectSuccess(result: ReturnType<typeof runCli>) {
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe('');
}

async function stageBuiltPackage() {
  await cp(path.join(packageRoot, 'dist'), path.join(stagedPackage, 'dist'), { recursive: true });
  await copyFile(path.join(packageRoot, 'package.json'), path.join(stagedPackage, 'package.json'));
  await symlink(path.join(packageRoot, 'node_modules'), path.join(stagedPackage, 'node_modules'), 'junction');
  await symlink(path.resolve(packageRoot, '../../node_modules'), path.join(root, 'node_modules'), 'junction');
}

describe('shared guidance starts with CLI use', () => {
  it('postinstall prepares package files without invoking the built CLI', async () => {
    // Run every command in the actual lifecycle chain. Package-only preparation
    // is stubbed so this unit test does not unpack tools.
    expect(packageJson.scripts.postinstall).toBe('node scripts/unpack-tools.cjs');
    await mkdir(path.join(stagedPackage, 'dist'));
    await writeFile(path.join(stagedPackage, 'dist', 'index.mjs'), "throw new Error('postinstall must not start the CLI');\n");
    await writeFile(path.join(stagedPackage, 'scripts', 'unpack-tools.cjs'), '');
    for (const command of packageJson.scripts.postinstall.split(' && ')) {
      const [executable, ...args] = command.split(' ');
      expect(executable).toBe('node');
      const result = spawnSync(process.execPath, args, {
        cwd: stagedPackage, encoding: 'utf8', timeout: 10_000, env: environment(),
      });
      expectSuccess(result);
    }
    expect(existsSync(belloxHome)).toBe(false);
    expect(existsSync(path.join(root, 'os-home'))).toBe(false);
  });

  it('keeps root help and version pure, seeds on runtime help, and preserves guides and private state', async () => {
    // Reproduce the published layout using the exact build and installed
    // dependencies, without invoking npm or touching the user's package home.
    await stageBuiltPackage();
    expectSuccess(runCli('--version'));
    expect(existsSync(belloxHome)).toBe(false);
    expect(existsSync(path.join(root, 'os-home'))).toBe(false);
    const help = runCli('--help');
    expectSuccess(help);
    expect(help.stdout).toContain('Usage:');
    expect(help.stdout).toContain('Default journey:');
    expect(help.stdout).not.toContain('Isolated Claude help fixture');
    expect(existsSync(belloxHome)).toBe(false);
    expect(existsSync(path.join(root, 'os-home'))).toBe(false);

    // Imported runtime commands still seed missing guidance. Native root help
    // must return before that initialization, without creating any home state.
    expectSuccess(runCli('doctor', '--help'));
    const guides = ['AGENTS.md', 'agentcontext/README.md', 'agentcontext/bellox-cli.md'];
    const initial = await Promise.all(guides.map(file => readFile(path.join(belloxHome, file), 'utf8')));
    expect(initial[0]).toContain('agentcontext/README.md');
    expect(initial[1]).toContain('bellox-cli.md');
    expect(initial[2]).toContain('bellox session send');
    expect(initial.join('\n')).not.toContain('OldBlue');
    expect(initial.join('\n')).not.toContain('BigBoss');
    expect(existsSync(path.join(belloxHome, 'commanders'))).toBe(false);
    expectSuccess(runCli('doctor', '--help'));
    expect(await Promise.all(guides.map(file => readFile(path.join(belloxHome, file), 'utf8')))).toEqual(initial);

    const privateFiles = ['commanders/private/COMMANDER.md', 'commanders/private/agentcontext/memory/1-working-memory.md'];
    const existingFiles = [...guides, ...privateFiles];
    for (const file of existingFiles) {
      await mkdir(path.dirname(path.join(belloxHome, file)), { recursive: true });
      await writeFile(path.join(belloxHome, file), `Owner content: ${file}\n`);
    }
    expectSuccess(runCli('--help'));
    expectSuccess(runCli('doctor', '--help'));
    for (const file of existingFiles) {
      expect(await readFile(path.join(belloxHome, file), 'utf8')).toBe(`Owner content: ${file}\n`);
    }
    for (const state of ['access.key', 'agent.key', 'daemon.state.json', 'daemon.state.json.lock', 'sessions.json', 'server-data', 'native']) {
      expect(existsSync(path.join(belloxHome, state))).toBe(false);
    }
  }, 30_000);

  it('lets the explicit guide command report creation before preservation', async () => {
    await stageBuiltPackage();
    const first = runCli('commander', 'guide', '--json');
    expectSuccess(first);
    expect(JSON.parse(first.stdout).files.map((file: { status: string }) => file.status))
      .toEqual(['created', 'created', 'created']);
    const second = runCli('commander', 'guide', '--json');
    expectSuccess(second);
    expect(JSON.parse(second.stdout).files.map((file: { status: string }) => file.status))
      .toEqual(['preserved', 'preserved', 'preserved']);
  }, 30_000);
});
