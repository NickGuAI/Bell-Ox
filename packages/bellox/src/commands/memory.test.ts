import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { memoryScripts } from '@/memory/jobs';
import { ensureRoleFolder } from '@/memory/roles';
import { writeSession } from '@/native/store';
import { handleMemoryCommand, MEMORY_USAGE } from './memory';

const SETTINGS = ['BELLOX_HOME_DIR', 'PATH', 'BELLOX_PYTHON', 'BELLOX_MEMORY_HARNESS', 'CODEX_BIN', 'CLAUDE_BIN', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'] as const;
const THREAD = '00000000-0000-0000-0000-000000000001';
const saved = Object.fromEntries(SETTINGS.map((key) => [key, process.env[key]]));
const packageFolder = fileURLToPath(new URL('../..', import.meta.url));

let home: string;
let output: string[];
const temporary: string[] = [];

async function folder(): Promise<string> {
  const created = await realpath(await mkdtemp(path.join(tmpdir(), 'bellox-memory-command-')));
  temporary.push(created);
  return created;
}

async function seedRoles(): Promise<void> {
  const oldblue = await ensureRoleFolder(home, { id: 'oldblue', name: 'OldBlue', workspace: path.join(home, 'work'), role: 'BellOx super agent' });
  const project = await ensureRoleFolder(home, { id: 'project-a', name: 'Project A manager', workspace: path.join(home, 'work', 'a'), role: 'Project manager' });
  await writeFile(oldblue.working, 'OldBlue working memory.\n');
  await writeFile(project.working, 'Project A working memory.\n');
  await writeFile(project.longTerm, 'x'.repeat(64 * 1024 + 1));
}

/** A PATH with only a fake `python3`, which records each run and exits with `exitCode`, and the fake engines named. */
async function fakeTools(exitCode: number, engines: readonly ('codex' | 'claude')[] = ['codex']): Promise<() => { args: string[]; env: Record<string, string | null> }[]> {
  const bin = await folder();
  const record = path.join(bin, 'runs.jsonl');
  writeFileSync(path.join(bin, 'python3'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('-c')) { process.stdout.write('3.12\\n'); process.exit(0); }
const keys = ['HAPPYHERD_HOME_DIR', 'HAPPYHERD_CLI_BIN'];
fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ args, env: Object.fromEntries(keys.map((key) => [key, process.env[key] ?? null])) }) + '\\n');
process.exit(${exitCode});
`);
  chmodSync(path.join(bin, 'python3'), 0o755);
  // Claude Code's sandbox tools on Linux are stand-ins too.
  for (const tool of [...engines, 'bwrap', 'socat']) {
    writeFileSync(path.join(bin, tool), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(bin, tool), 0o755);
  }
  process.env.PATH = bin;
  return () => (existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
}

/** A saved OldBlue and one transcript of its own session, in stand-in engine stores. */
async function bindOldBlue(provider: 'codex' | 'claude'): Promise<void> {
  const at = '2026-12-01T00:00:00.000Z';
  await writeSession(home, { schemaVersion: 1, provider, role: 'oldblue', projectId: null, path: home, threadId: THREAD, createdAt: at, updatedAt: at });
  const stores = await folder();
  process.env.CODEX_HOME = path.join(stores, 'codex');
  process.env.CLAUDE_CONFIG_DIR = path.join(stores, 'claude');
  const transcript = provider === 'claude'
    ? path.join(stores, 'claude', 'projects', 'workspace', `${THREAD}.jsonl`)
    : path.join(stores, 'codex', 'sessions', '2026', '12', '18', `rollout-2026-12-18T00-00-00-${THREAD}.jsonl`);
  mkdirSync(path.dirname(transcript), { recursive: true });
  writeFileSync(transcript, '{"timestamp":"2026-12-18T12:00:00Z"}\n');
}

beforeEach(async () => {
  home = await folder();
  process.env.BELLOX_HOME_DIR = home;
  for (const key of ['BELLOX_PYTHON', 'BELLOX_MEMORY_HARNESS', 'CODEX_BIN', 'CLAUDE_BIN', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'] as const) delete process.env[key];
  output = [];
  vi.spyOn(console, 'log').mockImplementation((...values: unknown[]) => { output.push(values.join(' ')); });
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const key of SETTINGS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await Promise.all(temporary.splice(0).map((created) => rm(created, { recursive: true, force: true })));
});

describe('bellox memory', () => {
  it('prints its usage, which names no Commander', async () => {
    await expect(handleMemoryCommand(['--help'])).resolves.toBe(0);
    await expect(handleMemoryCommand([])).resolves.toBe(0);
    expect(output).toEqual([MEMORY_USAGE, MEMORY_USAGE]);
    expect(MEMORY_USAGE).not.toMatch(/commander/i);
    for (const command of ['list', 'show', 'observe', 'reflect']) expect(MEMORY_USAGE).toContain(`bellox memory ${command}`);
  });

  it('lists each role with its memory sizes, OldBlue first', async () => {
    await expect(handleMemoryCommand(['list'])).resolves.toBe(0);
    expect(output.pop()).toMatch(/^No role has a memory folder yet/);

    await seedRoles();
    await expect(handleMemoryCommand(['list', '--json'])).resolves.toBe(0);
    const { roles } = JSON.parse(output.pop()!);
    expect(roles.map((role: { id: string; name: string }) => [role.id, role.name])).toEqual([['oldblue', 'OldBlue'], ['project-a', 'Project A manager']]);
    expect(roles[1].working).toMatchObject({ bytes: 26, overLoadLimit: false });
    expect(roles[1].longTerm).toMatchObject({ bytes: 64 * 1024 + 1, overLoadLimit: true });

    await expect(handleMemoryCommand(['list'])).resolves.toBe(0);
    const table = output.pop()!.split('\n');
    expect(table[0]).toMatch(/^Role\s+Name\s+Observations \(L1\)\s+Working \(L2\)\s+Long-term \(L3\)$/);
    expect(table[1]).toMatch(/^oldblue\s+OldBlue\s+0 B\s+24 B\s+0 B$/);
    expect(table[2]).toMatch(/^project-a\s+Project A manager\s+0 B\s+26 B\s+64\.0 KiB \(first 64 KiB loaded\)$/);
  });

  it("shows one role's working and long-term memory with their paths", async () => {
    await seedRoles();
    await expect(handleMemoryCommand(['show', 'oldblue'])).resolves.toBe(0);
    const text = output.pop()!;
    const memory = path.join(home, 'commanders', 'oldblue', 'agentcontext', 'memory');
    expect(text).toContain('# OldBlue (oldblue)');
    expect(text).toContain(`## Working memory (L2)\n${path.join(memory, '1-working-memory.md')}\n\nOldBlue working memory.`);
    expect(text).toContain(`## Long-term memory (L3)\n${path.join(memory, '2-long-term-memory.md')}\n\n(empty)`);
    expect(text).not.toContain('Project A');

    await expect(handleMemoryCommand(['show', 'project-a', '--json'])).resolves.toBe(0);
    expect(JSON.parse(output.pop()!)).toMatchObject({ id: 'project-a', working: { text: 'Project A working memory.\n' } });

    await expect(handleMemoryCommand(['show', 'project-z'])).rejects.toMatchObject({ code: 'not-found' });
    await expect(handleMemoryCommand(['show'])).rejects.toMatchObject({ code: 'bad-arguments' });
  });

  it('refuses unknown commands, options and extra arguments before running anything', async () => {
    await expect(handleMemoryCommand(['forget'])).rejects.toMatchObject({ code: 'bad-arguments' });
    await expect(handleMemoryCommand(['list', '--all'])).rejects.toMatchObject({ code: 'bad-arguments', message: expect.stringContaining("'--all'") });
    // The jobs' argument checks, on a system where the jobs run: on Windows the platform refusal comes first (tested below).
    await expect(handleMemoryCommand(['observe', '2026-12-17', '2026-12-18'], 'linux')).rejects.toMatchObject({ code: 'bad-arguments' });
    await expect(handleMemoryCommand(['reflect', '--model'], 'linux')).rejects.toMatchObject({ code: 'bad-arguments' });
    for (const days of ['0', '15', '2.5', '1e1', 'three']) {
      await expect(handleMemoryCommand(['observe', '--days', days], 'linux')).rejects.toMatchObject({ code: 'bad-arguments', message: '--days takes a whole number from 1 to 14.' });
    }
    await expect(handleMemoryCommand(['observe', '--days', '-3'], 'linux')).rejects.toMatchObject({ code: 'bad-arguments' });
    await expect(handleMemoryCommand(['observe', '2026-12-18', '--days', '3'], 'linux')).rejects.toMatchObject({ code: 'bad-arguments' });
  });

  describe.skipIf(process.platform === 'win32')('observe and reflect', () => {
    it('observe runs the shipped observer on a private copy of each bound role, and starts nothing without one', async () => {
      const runs = await fakeTools(3);
      await expect(handleMemoryCommand(['observe', '--since', '2026-12-01', '--until', '2026-12-07'])).resolves.toBe(0);
      expect(runs()).toEqual([]);
      await bindOldBlue('codex');
      await expect(handleMemoryCommand(['observe', '--since', '2026-12-01', '--until', '2026-12-07'])).resolves.toBe(1);
      const [run] = runs();
      expect(run!.args).toEqual(['-B', memoryScripts(packageFolder).observer, '--since', '2026-12-01', '--until', '2026-12-07']);
      // Not the BellOx home: a private copy holding this role alone, removed afterwards.
      expect(run!.env.HAPPYHERD_HOME_DIR).not.toBe(home);
      expect(existsSync(run!.env.HAPPYHERD_HOME_DIR!)).toBe(false);
    });

    it('observe --days runs the observer over the last complete days, as the daily schedule does', async () => {
      await bindOldBlue('codex');
      const runs = await fakeTools(0);
      await expect(handleMemoryCommand(['observe', '--days', '3'])).resolves.toBe(0);
      const [run] = runs();
      expect(run!.args.slice(0, 3)).toEqual(['-B', memoryScripts(packageFolder).observer, '--since']);
      const [since, until] = [run!.args[3]!, run!.args[5]!];
      expect(run!.args[4]).toBe('--until');
      expect((Date.parse(until) - Date.parse(since)) / 86_400_000).toBe(2);
    });

    it.each(['claude', 'codex'] as const)('both jobs run on the engine OldBlue was set up with: %s', async (provider) => {
      await bindOldBlue(provider);
      const runs = await fakeTools(0, [provider]);
      await expect(handleMemoryCommand(['observe', '2026-12-18'])).resolves.toBe(0);
      await expect(handleMemoryCommand(['reflect'])).resolves.toBe(0);
      const harness = provider === 'claude' ? ['--harness', 'claude'] : [];
      expect(runs().map((run) => run.args)).toEqual([
        ['-B', memoryScripts(packageFolder).observer, '2026-12-18', ...harness],
        ['-B', memoryScripts(packageFolder).reflector, 'weekly', ...harness],
      ]);
    });

    it('stops with a clear message when the engine OldBlue was set up with is missing', async () => {
      const at = '2026-12-01T00:00:00.000Z';
      await writeSession(home, { schemaVersion: 1, provider: 'claude', role: 'oldblue', projectId: null, path: home, threadId: '00000000-0000-0000-0000-000000000001', createdAt: at, updatedAt: at });
      const runs = await fakeTools(0, ['codex']);
      await expect(handleMemoryCommand(['observe'])).rejects.toMatchObject({
        code: 'harness-missing',
        message: expect.stringContaining('Claude Code, the engine OldBlue was set up with: install `claude` and sign in'),
      });
      expect(runs()).toEqual([]);
    });

    it("reflect runs the shipped reflector for every role, with this installation's bellox for its roster", async () => {
      const runs = await fakeTools(0);
      await expect(handleMemoryCommand(['reflect', '--max-concurrency', '2', '--model', 'gpt-test', '--no-timeout'])).resolves.toBe(0);
      expect(runs()).toEqual([{
        args: ['-B', memoryScripts(packageFolder).reflector, 'weekly', '--max-concurrency', '2', '--model', 'gpt-test', '--no-timeout'],
        env: { HAPPYHERD_HOME_DIR: home, HAPPYHERD_CLI_BIN: path.join(packageFolder, 'bin', 'bellox.mjs') },
      }]);
      await expect(handleMemoryCommand(['reflect', '--max-concurrency', '4'])).rejects.toMatchObject({ code: 'bad-arguments' });
      expect(runs()).toHaveLength(1);
    });
  });

  // docs/MEMORY.md: on Windows, sessions still load memory, but `observe` and `reflect` refuse before running anything.
  it.each(['observe', 'reflect'] as const)('%s refuses on Windows before reading its arguments or starting Python', async (job) => {
    const runs = await fakeTools(0);
    const refusal = {
      code: 'unsupported-platform',
      message: expect.stringMatching(/^The memory jobs, `bellox memory observe` and `reflect`, need Linux or macOS: .+ Sessions on Windows still load their memory\.$/),
    };
    await expect(handleMemoryCommand([job, '--not-an-option'], 'win32')).rejects.toMatchObject(refusal);
    // A Windows machine also refuses through its own platform, as the router calls the command.
    if (process.platform === 'win32') await expect(handleMemoryCommand([job])).rejects.toMatchObject(refusal);
    expect(runs()).toEqual([]);
  });
});
