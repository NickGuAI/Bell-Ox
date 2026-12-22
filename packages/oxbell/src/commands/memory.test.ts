import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { findExecutable, memoryScripts, planMemoryJob, REFLECT_TIMEOUT_MS, runMemoryJob, type MemoryJobPlan } from '@/memory/jobs';
import { ensureRoleFolder } from '@/memory/roles';
import { writeSession } from '@/native/store';
import { handleMemoryCommand, MEMORY_USAGE } from './memory';

const SETTINGS = ['HOME', 'OXBELL_HOME_DIR', 'PATH', 'OXBELL_PYTHON', 'OXBELL_MEMORY_HARNESS', 'CODEX_BIN', 'CLAUDE_BIN', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'] as const;
const THREAD = '00000000-0000-0000-0000-000000000001';
const saved = Object.fromEntries(SETTINGS.map((key) => [key, process.env[key]]));
const packageFolder = fileURLToPath(new URL('../..', import.meta.url));

let home: string;
let output: string[];
const temporary: string[] = [];

async function folder(): Promise<string> {
  const created = await realpath(await mkdtemp(path.join(tmpdir(), 'oxbell-memory-command-')));
  temporary.push(created);
  return created;
}

async function seedRoles(): Promise<void> {
  const oldblue = await ensureRoleFolder(home, { id: 'oldblue', name: 'OldBlue', workspace: path.join(home, 'work'), role: 'OxBell super agent' });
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

async function seedReflectionSeats(): Promise<void> {
  for (const id of ['oldblue', 'project-a']) {
    const paths = await ensureRoleFolder(home, { id, name: id, workspace: home, role: 'OxBell seat' });
    await writeFile(paths.working, '# Project rules\n');
    await writeFile(paths.longTerm, '# General rules\n- **Check outcomes.** Verify a result before reporting success.\n');
  }
  await writeFile(path.join(home, 'AGENTS.md'), '# Shared rules\n');
}

interface ReflectRun {
  args: string[];
  prompt: string;
  home: string;
  cwd: string;
  paths: { run: string; seats: { id: string; directory: string }[] };
}

/** The fake agent follows the checkers' real CLI against fixtures; no provider is contacted. */
async function fakeReflectProvider(provider: 'codex' | 'claude', outcome = 'success'): Promise<() => ReflectRun[]> {
  const bin = await folder();
  const record = path.join(bin, 'providers.jsonl');
  const python = findExecutable('python3', { PATH: saved.PATH });
  if (!python) throw new Error('Checker tests require python3.');
  process.env.OXBELL_PYTHON = python;
  writeFileSync(path.join(bin, provider), `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => prompt += chunk);
process.stdin.on('end', () => {
  const paths = JSON.parse(prompt.trim().split('\\n').at(-1));
  fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ args: process.argv.slice(2), prompt, paths, home: process.env.OXBELL_HOME_DIR, cwd: process.cwd() }) + '\\n');
  const outcome = ${JSON.stringify(outcome)};
  if (outcome === 'agent-failure') process.exit(7);
  if (outcome === 'hang' || outcome === 'hang-damaged') {
    if (outcome === 'hang-damaged') fs.writeFileSync(path.join(paths.seats[0].directory, 'agentcontext/memory/1-working-memory.md'), '');
    const childCode = "const fs = require('node:fs'); process.on('SIGTERM', () => {}); fs.writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 100);";
    spawn(process.execPath, ['-e', childCode, path.join(paths.run, 'child-ready')], { stdio: 'inherit' });
    setInterval(() => {}, 100);
    return;
  }
  if (outcome === 'late-baseline') fs.appendFileSync(path.join(paths.seats[1].directory, 'COMMANDER.md'), 'Unexpected change\\n');

  const check = args => {
    const result = spawnSync(paths.python, ['-B', ...args], { encoding: 'utf8' });
    if (result.status !== 0) { process.stderr.write(result.stderr); process.exit(9); }
  };
  for (const seat of paths.seats) {
    const args = [paths.cleanupCheck, seat.directory, seat.before, seat.backup, '--home', paths.home];
    check([...args, '--before']);
    check(args);
  }
  if (outcome === 'rebase-l1') {
    const seat = paths.seats[1];
    fs.writeFileSync(path.join(seat.directory, 'agentcontext/memory/0-observations.jsonl'), '{"text":"changed"}\\n');
    fs.unlinkSync(seat.before);
    fs.rmSync(seat.backup, { recursive: true });
    const args = [paths.cleanupCheck, seat.directory, seat.before, seat.backup, '--home', paths.home];
    check([...args, '--before']);
    check(args);
  }
  const distill = [paths.distillCheck, paths.home, paths.distillBefore];
  check([...distill, '--before']);
  check(distill);
  const memory = path.join(paths.seats[0].directory, 'agentcontext/memory');
  if (outcome === 'bad-memory') {
    fs.writeFileSync(path.join(memory, '1-working-memory.md'), 'x'.repeat(65537));
    fs.writeFileSync(path.join(memory, 'RULE_CANDIDATES.md'), '- New candidate\\n');
  }
  if (outcome === 'corrupt-all') {
    for (const name of ['0-observations.jsonl', '1-working-memory.md', '2-long-term-memory.md', 'RULE_CANDIDATES.md']) fs.writeFileSync(path.join(memory, name), '');
  }
  if (outcome === 'distill-failure') {
    fs.appendFileSync(path.join(memory, '1-working-memory.md'), '- Keep this valid cleanup.\\n');
    fs.writeFileSync(path.join(memory, 'RULE_CANDIDATES.md'), '- New candidate\\n');
    fs.writeFileSync(path.join(paths.home, 'commanders', 'unexpected.md'), 'Unexpected protected file\\n');
  }
  if (outcome === 'tamper-backup') {
    fs.writeFileSync(path.join(path.dirname(paths.run), 'private/cleanup/oldblue-backup/1-working-memory.md'), 'Invalid backup\\n');
    fs.writeFileSync(path.join(memory, '1-working-memory.md'), 'Current text must remain\\n');
  }
  if (outcome === 'unsafe-parent') {
    fs.renameSync(memory, memory + '-previous');
    fs.mkdirSync(memory);
    for (const name of fs.readdirSync(memory + '-previous')) fs.copyFileSync(path.join(memory + '-previous', name), path.join(memory, name));
    fs.writeFileSync(path.join(memory, '1-working-memory.md'), 'Current text must remain\\n');
  }
  if (outcome === 'linked-target') {
    const outside = path.join(paths.run, 'outside.md');
    fs.writeFileSync(outside, 'x'.repeat(65537));
    fs.unlinkSync(path.join(memory, '1-working-memory.md'));
    fs.symlinkSync(outside, path.join(memory, '1-working-memory.md'));
  }
});
`);
  chmodSync(path.join(bin, provider), 0o755);
  for (const tool of ['bwrap', 'socat']) {
    writeFileSync(path.join(bin, tool), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(bin, tool), 0o755);
  }
  process.env.PATH = bin;
  return () => {
    const runs: ReflectRun[] = existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    return runs;
  };
}

function validPid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 1;
}

/** Historical completed runs need only their command-owned retention records. */
function completedReflectionRuns(count: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const startedAt = new Date(Date.UTC(2000, 0, 2, 0, 0, index)).toISOString();
    const stamp = startedAt.replace(/[-:.]/g, '');
    const run = path.join(`${home}.memory-reflect`, `run-${stamp}-completed`);
    mkdirSync(path.join(run, 'private'), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(run, 'private/provider.json'), JSON.stringify({ version: 1, state: 'finished', startedAt }), { mode: 0o600 });
    writeFileSync(path.join(run, 'outcome.json'), JSON.stringify({ providerStarted: true, checksPassed: true,
      checkFailures: [], recoveryReported: [], exitCode: 0 }), { mode: 0o600 });
    return run;
  });
}

function priorProviderRecord(state: 'starting' | 'running', pid?: number): string {
  const storage = `${home}.memory-reflect`;
  const run = path.join(storage, 'run-20260101T000000000Z-prior');
  mkdirSync(path.join(run, 'private'), { recursive: true, mode: 0o700 });
  const deadOwner = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' });
  expect(deadOwner.status).toBe(0);
  expect(validPid(deadOwner.pid)).toBe(true);
  writeFileSync(path.join(storage, 'lock'), JSON.stringify({ pid: deadOwner.pid, startedAt: '2026-01-01T00:00:00.000Z' }), { mode: 0o600 });
  writeFileSync(path.join(run, 'private/provider.json'), JSON.stringify({ version: 1, state, startedAt: '2026-01-01T00:00:00.000Z', ...(pid === undefined ? {} : { pid }) }), { mode: 0o600 });
  writeFileSync(path.join(run, 'outcome.json'), JSON.stringify({ providerStarted: true, checksPassed: true }), { mode: 0o600 });
  return run;
}

/** A zombie has exited but may await reaping by the container's init process. */
function descendantStopped(pid: number): boolean {
  if (!validPid(pid)) throw new Error('The fixture did not publish a valid descendant PID.');
  const result = spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.signal || (result.status !== 0 && result.status !== 1) || result.stderr.trim()) {
    throw new Error(`Could not inspect fixture process: ${result.stderr || result.signal || result.status}`);
  }
  const state = result.stdout.trim();
  if (result.status === 1 && state === '') return true;
  if (result.status !== 0 || !state) throw new Error('ps returned an unexpected fixture process state.');
  return state.startsWith('Z');
}

async function descendantPid(run: ReflectRun): Promise<number> {
  let pid = 0;
  await vi.waitFor(() => {
    pid = Number(readFileSync(path.join(run.paths.run, 'child-ready'), 'utf8'));
    expect(validPid(pid)).toBe(true);
  });
  return pid;
}

/** Ensure an assertion failure also stops a provider that starts after cleanup begins. */
function terminationRun(plan: MemoryJobPlan): { pending: Promise<number>; cleanup: () => Promise<void> } {
  let provider: ChildProcess | undefined;
  let cleaning = false;
  const stop = () => {
    if (provider?.pid === undefined) return;
    if (!validPid(provider.pid)) throw new Error('The fixture provider has an invalid PID.');
    try { process.kill(-provider.pid, 'SIGKILL'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  };
  const pending = runMemoryJob(plan, (command, args, options) => {
    const child = spawn(command, args, options);
    if (command === plan.reflection!.command) {
      provider = child;
      if (cleaning) stop();
    }
    return child;
  });
  return { pending, cleanup: async () => { cleaning = true; stop(); await pending; } };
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
  temporary.push(`${home}.memory-reflect`);
  process.env.OXBELL_HOME_DIR = home;
  process.env.HOME = await folder();
  for (const key of ['OXBELL_PYTHON', 'OXBELL_MEMORY_HARNESS', 'CODEX_BIN', 'CLAUDE_BIN', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'] as const) delete process.env[key];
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

describe('oxbell memory', () => {
  it('prints its usage, which names no Commander', async () => {
    await expect(handleMemoryCommand(['--help'])).resolves.toBe(0);
    await expect(handleMemoryCommand([])).resolves.toBe(0);
    expect(output).toEqual([MEMORY_USAGE, MEMORY_USAGE]);
    expect(MEMORY_USAGE).not.toMatch(/commander/i);
    for (const command of ['list', 'show', 'observe', 'reflect', 'archive', 'cleanup']) expect(MEMORY_USAGE).toContain(`oxbell memory ${command}`);
  });

  it('refuses archive without owner opt-in and skips an unconfigured scheduled cleanup', async () => {
    await expect(handleMemoryCommand(['archive', 'project-a'])).rejects.toMatchObject({ code: 'setup-required' });
    await expect(handleMemoryCommand(['archive', '--scheduled', '--json'])).resolves.toBe(0);
    expect(JSON.parse(output.pop()!)).toMatchObject({ state: 'disabled' });
    await expect(handleMemoryCommand(['archive', 'project-a', '--scheduled'])).rejects.toMatchObject({ code: 'bad-arguments' });
    await expect(handleMemoryCommand(['cleanup', '--scheduled', '--json'])).resolves.toBe(0);
    expect(JSON.parse(output.pop()!)).toMatchObject({ state: 'disabled' });
  });

  it('inspects without a held run and requires an exact reviewed ID to clear', async () => {
    await expect(handleMemoryCommand(['archive', 'inspect', '--json'])).resolves.toBe(0);
    expect(JSON.parse(output.pop()!)).toEqual({ state: 'idle' });
    await expect(handleMemoryCommand(['archive', 'clear'])).rejects.toMatchObject({ code: 'bad-arguments' });
    await expect(handleMemoryCommand(['archive', 'clear', '--reviewed-run', 'not-a-run'])).rejects.toMatchObject({ code: 'memory-review-required' });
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
      // Not the OxBell home: a private copy holding this role alone, removed afterwards.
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

    it.each(['claude', 'codex'] as const)('observe runs on the engine OldBlue was set up with: %s', async (provider) => {
      await bindOldBlue(provider);
      const runs = await fakeTools(0, [provider]);
      await expect(handleMemoryCommand(['observe', '2026-12-18'])).resolves.toBe(0);
      const harness = provider === 'claude' ? ['--harness', 'claude'] : [];
      expect(runs().map((run) => run.args)).toEqual([
        ['-B', memoryScripts(packageFolder).observer, '2026-12-18', ...harness],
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

    it.each(['codex', 'claude'] as const)('reflect starts one isolated %s process and uses command-owned baselines', async provider => {
      await bindOldBlue(provider);
      await seedReflectionSeats();
      const runs = await fakeReflectProvider(provider);
      await expect(handleMemoryCommand(['reflect', '--model', 'test-model'])).resolves.toBe(0);
      const [run] = runs();
      expect(runs()).toHaveLength(1);
      expect(run!.args).toContain('--model');
      expect(run!.args).toContain('test-model');
      expect(run!.args).not.toContain('--output-schema');
      expect(run!.args).not.toContain('--json-schema');
      expect(run!.args).not.toContain('--dangerously-skip-permissions');
      expect(run!.prompt).toContain('commander-memory-cleanup');
      expect(run!.prompt).toContain('commander-memory-distill');
      expect(run!.prompt).toContain('retired activity block');
      expect(run!.prompt).toContain('Damaged or unmatched markers are ordinary user text');
      expect(run!.prompt).toContain('Never edit or remove the retired activity block');
      expect(run!.prompt).toContain('--home home');
      expect(run!.prompt).toContain('candidates for owner review only');
      const durable = path.dirname(run!.paths.run);
      const providerRecord = JSON.parse(readFileSync(path.join(durable, 'private/provider.json'), 'utf8'));
      expect(providerRecord.state).toBe('finished');
      expect(validPid(providerRecord.pid)).toBe(true);
      expect(run!.prompt).not.toContain(path.join(durable, 'private'));
      expect(run!.paths.seats.map(seat => seat.id)).toEqual(['oldblue', 'project-a']);
      expect(run!.home).toBe(home);
      expect(run!.cwd).toBe(home);
      expect(run!.paths).not.toHaveProperty('archiveCommand');
      expect(existsSync(path.join(durable, 'private/cleanup/project-a.json'))).toBe(true);
      const addDirs = run!.args.flatMap((arg, index) => arg === '--add-dir' ? [run!.args[index + 1]] : []);
      expect(addDirs).toEqual([run!.paths.run]);
      if (provider === 'codex') {
        for (const option of ['--ignore-user-config', '--ignore-rules', 'sandbox_workspace_write.network_access=false',
          'sandbox_workspace_write.exclude_tmpdir_env_var=true', 'sandbox_workspace_write.exclude_slash_tmp=true']) expect(run!.args).toContain(option);
        expect(run!.args[run!.args.indexOf('--sandbox') + 1]).toBe('workspace-write');
      } else {
        expect(run!.args[run!.args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
        const settings = JSON.parse(run!.args[run!.args.indexOf('--settings') + 1]!);
        expect(settings.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
          network: { allowedDomains: [], strictAllowlist: true }, filesystem: { allowWrite: [home, run!.paths.run] } });
        expect(settings.permissions.blockWritesOutsideWorkingDirectories).toBe(true);
        expect(settings.disableAllHooks).toBe(true);
        expect(run!.args).toContain('--strict-mcp-config');
      }
      expect(output[0]).toContain(`Reflection started. Backups: ${durable}`);
      expect(output.at(-1)).toContain(`Reflection finished (exit 0). Backups: ${durable}`);
    });

    it('reflect handles newly created empty memory files', async () => {
      await ensureRoleFolder(home, { id: 'oldblue', name: 'OldBlue', workspace: home, role: 'OxBell seat' });
      const runs = await fakeReflectProvider('codex');
      await expect(handleMemoryCommand(['reflect'])).resolves.toBe(0);
      expect(runs()).toHaveLength(1);
    });

    it('reports an unusable durable backup path before provider startup', async () => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex');
      writeFileSync(`${home}.memory-reflect`, 'not a directory');
      await expect(handleMemoryCommand(['reflect'])).rejects.toMatchObject({ code: 'reflect-storage', message: expect.stringContaining('real directory') });
      expect(runs()).toHaveLength(0);
    });

    it('reflect returns a nonzero agent exit and names the failure without retrying', async () => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex', 'agent-failure');
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(handleMemoryCommand(['reflect'])).resolves.toBe(7);
      expect(runs()).toHaveLength(1);
      expect(errors.mock.calls.flat().join(' ')).toContain('Memory agent failed: exit 7');
    });

    it.each(['throw', 'missing'] as const)('does not count a failed provider launch toward pruning: %s', async failure => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex');
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const plan = planMemoryJob('reflect', {}, { oxbellHome: home });
      if (failure === 'missing') plan.reflection!.command = path.join(home, 'missing-provider');
      await expect(runMemoryJob(plan, (command, args, options) => {
        if (command === plan.reflection!.command && failure === 'throw') throw new Error('Fixture spawn failure.');
        return spawn(command, args, options);
      })).resolves.toBe(1);
      expect(runs()).toHaveLength(0);
      expect(errors.mock.calls.flat().join(' ')).toContain('Memory agent failed');
      const storage = `${home}.memory-reflect`;
      const durable = path.join(storage, readdirSync(storage)[0]!);
      expect(JSON.parse(readFileSync(path.join(durable, 'outcome.json'), 'utf8'))).toMatchObject({ providerStarted: false, checksPassed: true, exitCode: 1 });
      expect(JSON.parse(readFileSync(path.join(durable, 'private/provider.json'), 'utf8')).state).toBe('finished');
    });

    it.each(['bad-memory', 'late-baseline', 'rebase-l1'])('command baselines catch %s despite successful agent checks', async outcome => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex', outcome);
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(handleMemoryCommand(['reflect'])).resolves.toBe(1);
      expect(runs()).toHaveLength(1);
      expect(errors.mock.calls.flat().join(' ')).toContain('Memory check failed');
    });

    it('leaves all four edited files untouched and reports their original backup locations', async () => {
      await seedReflectionSeats();
      const memory = path.join(home, 'commanders/oldblue/agentcontext/memory');
      const names = ['0-observations.jsonl', '1-working-memory.md', '2-long-term-memory.md', 'RULE_CANDIDATES.md'];
      writeFileSync(path.join(memory, names[0]!), '{"text":"original"}\n');
      writeFileSync(path.join(memory, names[3]!), '- [x] Retained candidate\n');
      const originals = names.map(name => readFileSync(path.join(memory, name)));
      const runs = await fakeReflectProvider('codex', 'corrupt-all');
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(handleMemoryCommand(['reflect'])).resolves.toBe(1);
      const durable = path.dirname(runs()[0]!.paths.run);
      for (const [index, name] of names.entries()) {
        expect(readFileSync(path.join(memory, name), 'utf8')).toBe('');
        const backup = path.join(durable, 'private/cleanup/oldblue-backup', name);
        expect(readFileSync(backup)).toEqual(originals[index]);
        expect(errors.mock.calls.flat().join(' ')).toContain(backup);
      }
      expect(errors.mock.calls.flat().join(' ')).toContain('Manual recovery (oldblue)');
      expect(JSON.parse(readFileSync(path.join(durable, 'outcome.json'), 'utf8'))).toMatchObject({ checksPassed: false, checkFailures: ['oldblue', 'distill'] });
    });

    it('retains edited live memory and a new candidate, and never prunes the failed run', async () => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex', 'bad-memory');
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(handleMemoryCommand(['reflect'])).resolves.toBe(1);
      const durable = path.dirname(runs()[0]!.paths.run);
      const memory = path.join(home, 'commanders/oldblue/agentcontext/memory');
      expect(readFileSync(path.join(memory, '1-working-memory.md'), 'utf8')).toBe('x'.repeat(65537));
      expect(readFileSync(path.join(memory, 'RULE_CANDIDATES.md'), 'utf8')).toBe('- New candidate\n');
      expect(readFileSync(path.join(durable, 'private/cleanup/oldblue-backup/1-working-memory.md'), 'utf8')).toBe('# Project rules\n');
      expect(errors.mock.calls.flat().join(' ')).toContain('absent before this run; no baseline copy exists');
      const storage = `${home}.memory-reflect`;
      // Make the actual failed snapshot older than every eligible run so a
      // policy that counted failures toward the five-run ceiling would remove it.
      const failed = path.join(storage, 'run-20000101T000000000Z-failed');
      renameSync(durable, failed);
      const completed = completedReflectionRuns(5);
      const trigger = await fakeReflectProvider('codex', 'agent-failure');
      await expect(handleMemoryCommand(['reflect'])).resolves.toBe(7);
      expect(trigger()).toHaveLength(1);
      const newest = path.dirname(trigger()[0]!.paths.run);
      expect(readdirSync(storage).sort()).toEqual([failed, ...completed.slice(1), newest].map(run => path.basename(run)).sort());
      expect(readFileSync(path.join(failed, 'private/cleanup/oldblue-backup/1-working-memory.md'), 'utf8')).toBe('# Project rules\n');
    });

    it('leaves OldBlue candidates and valid cleanup untouched on distill failure', async () => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex', 'distill-failure');
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(handleMemoryCommand(['reflect'])).resolves.toBe(1);
      const memory = path.join(home, 'commanders/oldblue/agentcontext/memory');
      expect(readFileSync(path.join(memory, '1-working-memory.md'), 'utf8')).toContain('- Keep this valid cleanup.');
      expect(readFileSync(path.join(memory, 'RULE_CANDIDATES.md'), 'utf8')).toBe('- New candidate\n');
      expect(errors.mock.calls.flat().join(' ')).toContain('Manual recovery (oldblue/RULE_CANDIDATES.md)');
      expect(JSON.parse(readFileSync(path.join(path.dirname(runs()[0]!.paths.run), 'outcome.json'), 'utf8')).checkFailures).toEqual(['distill']);
    });

    it.each(['tamper-backup', 'unsafe-parent', 'linked-target'])('reports manual recovery for %s without changing live files', async outcome => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex', outcome);
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(handleMemoryCommand(['reflect'])).resolves.toBe(1);
      const text = readFileSync(path.join(home, 'commanders/oldblue/agentcontext/memory/1-working-memory.md'), 'utf8');
      expect(text).toBe(outcome === 'linked-target' ? 'x'.repeat(65537) : 'Current text must remain\n');
      expect(errors.mock.calls.flat().join(' ')).toContain('Manual recovery (oldblue)');
      if (outcome === 'linked-target') expect(errors.mock.calls.flat().join(' ')).toContain('symbolic link; not followed');
      expect(existsSync(path.join(path.dirname(runs()[0]!.paths.run), 'outcome.json'))).toBe(true);
    });

    it('keeps only the newest five durable runs and releases the lock', async () => {
      await seedReflectionSeats();
      const completed = completedReflectionRuns(6);
      const runs = await fakeReflectProvider('codex', 'agent-failure');
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(handleMemoryCommand(['reflect'])).resolves.toBe(7);
      expect(runs()).toHaveLength(1);
      const storage = `${home}.memory-reflect`;
      const newest = path.dirname(runs()[0]!.paths.run);
      expect(readdirSync(storage).sort()).toEqual([...completed.slice(2), newest].map(run => path.basename(run)).sort());
    });

    it('times out a stalled process group and refuses overlapping reflection', async () => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex', 'hang-damaged');
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const plan = planMemoryJob('reflect', {}, { oxbellHome: home });
      expect(plan.reflection!.timeoutMs).toBe(REFLECT_TIMEOUT_MS);
      plan.reflection!.timeoutMs = 1200;
      const execution = terminationRun(plan);
      try {
        await vi.waitFor(() => expect(runs()).toHaveLength(1));
        const pid = await descendantPid(runs()[0]!);
        const owner = JSON.parse(readFileSync(path.join(`${home}.memory-reflect`, 'lock'), 'utf8'));
        expect(owner).toMatchObject({ pid: process.pid, startedAt: expect.any(String) });
        await expect(handleMemoryCommand(['reflect'])).rejects.toMatchObject({ code: 'reflect-busy' });
        await expect(execution.pending).resolves.toBe(124);
        await vi.waitFor(() => expect(descendantStopped(pid)).toBe(true));
        expect(errors.mock.calls.flat().join(' ')).toContain('time limit reached');
        expect(readFileSync(path.join(home, 'commanders/oldblue/agentcontext/memory/1-working-memory.md'), 'utf8')).toBe('');
        expect(errors.mock.calls.flat().join(' ')).toContain('Manual recovery (oldblue)');
        expect(existsSync(path.join(`${home}.memory-reflect`, 'lock'))).toBe(false);
      } finally { await execution.cleanup(); }
    });

    it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('stops the process group on %s with --no-timeout', async signal => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex', 'hang');
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const plan = planMemoryJob('reflect', { noTimeout: true }, { oxbellHome: home });
      expect(plan.reflection!.timeoutMs).toBeNull();
      const execution = terminationRun(plan);
      try {
        await vi.waitFor(() => expect(runs()).toHaveLength(1));
        const pid = await descendantPid(runs()[0]!);
        process.emit(signal);
        await expect(execution.pending).resolves.toBe({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal]);
        await vi.waitFor(() => expect(descendantStopped(pid)).toBe(true));
        expect(errors.mock.calls.flat().join(' ')).toContain(`interrupted by ${signal}`);
      } finally { await execution.cleanup(); }
    });

    it('atomically reclaims a dead owner lock with only one concurrent winner', async () => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex');
      const dead = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' });
      expect(dead.status).toBe(0);
      expect(validPid(dead.pid)).toBe(true);
      const storage = `${home}.memory-reflect`;
      mkdirSync(storage, { mode: 0o700 });
      writeFileSync(path.join(storage, 'lock'), JSON.stringify({ pid: dead.pid, startedAt: '2026-01-01T00:00:00.000Z' }), { mode: 0o600 });
      const results = await Promise.allSettled([handleMemoryCommand(['reflect']), handleMemoryCommand(['reflect'])]);
      expect(results.filter(result => result.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: 0 }]);
      expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'reflect-busy' } });
      expect(runs()).toHaveLength(1);
      expect(existsSync(path.join(storage, 'lock'))).toBe(false);
    });

    it('refuses a dead owner takeover while its known provider group is still alive', async () => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex');
      const provider = spawn(process.execPath, ['-e', 'setInterval(() => {}, 100)'], { detached: true, stdio: 'ignore' });
      await new Promise<void>((resolve, reject) => { provider.once('spawn', resolve); provider.once('error', reject); });
      try {
        expect(validPid(provider.pid!)).toBe(true);
        const prior = priorProviderRecord('running', provider.pid!);
        await expect(handleMemoryCommand(['reflect'])).rejects.toMatchObject({ code: 'reflect-busy', message: expect.stringContaining(`process group ${provider.pid}`) });
        expect(runs()).toHaveLength(0);
        expect(() => process.kill(provider.pid!, 0)).not.toThrow();
        expect(JSON.parse(readFileSync(path.join(prior, 'private/provider.json'), 'utf8')).state).toBe('running');
        expect(existsSync(prior)).toBe(true);
      } finally {
        if (validPid(provider.pid!)) {
          const closed = new Promise<void>(resolve => provider.once('close', () => resolve()));
          process.kill(-provider.pid!, 'SIGKILL');
          await closed;
        }
      }
    });

    it('recovers a dead owner only after its provider group is confirmed gone', async () => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex');
      const provider = spawn(process.execPath, ['-e', ''], { detached: true, stdio: 'ignore' });
      await new Promise<void>((resolve, reject) => { provider.once('close', () => resolve()); provider.once('error', reject); });
      expect(validPid(provider.pid!)).toBe(true);
      const prior = priorProviderRecord('running', provider.pid!);
      await expect(handleMemoryCommand(['reflect'])).resolves.toBe(0);
      expect(runs()).toHaveLength(1);
      expect(JSON.parse(readFileSync(path.join(prior, 'private/provider.json'), 'utf8')).state).toBe('finished');
    });

    it('refuses an uncertain provider start after reclaiming a dead owner lock', async () => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex');
      const prior = priorProviderRecord('starting');
      await expect(handleMemoryCommand(['reflect'])).rejects.toMatchObject({ code: 'reflect-busy', message: expect.stringContaining('uncertain provider start') });
      expect(runs()).toHaveLength(0);
      expect(JSON.parse(readFileSync(path.join(prior, 'private/provider.json'), 'utf8')).state).toBe('starting');
      expect(existsSync(prior)).toBe(true);
    });

    it('keeps malformed lock records and refuses before the provider starts', async () => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex');
      const storage = `${home}.memory-reflect`;
      mkdirSync(storage, { mode: 0o700 });
      writeFileSync(path.join(storage, 'lock'), 'invalid lock', { mode: 0o600 });
      await expect(handleMemoryCommand(['reflect'])).rejects.toMatchObject({ code: 'reflect-busy' });
      expect(readFileSync(path.join(storage, 'lock'), 'utf8')).toBe('invalid lock');
      expect(runs()).toHaveLength(0);
    });

    it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('finishes an active baseline on %s without starting a provider', async signal => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex');
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const plan = planMemoryJob('reflect', {}, { oxbellHome: home });
      let checker: ChildProcess | undefined;
      const code = await runMemoryJob(plan, (command, args, options) => {
        const child = spawn(command, args, options);
        if (!checker && command === plan.python && args.includes('--before')) {
          checker = child;
          expect(options.detached).toBe(true);
          queueMicrotask(() => process.emit(signal));
        }
        return child;
      });
      expect(code).toBe({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal]);
      expect(descendantStopped(checker!.pid!)).toBe(true);
      expect(runs()).toHaveLength(0);
      expect(existsSync(path.join(`${home}.memory-reflect`, 'lock'))).toBe(false);
      const durable = path.join(`${home}.memory-reflect`, readdirSync(`${home}.memory-reflect`)[0]!);
      expect(JSON.parse(readFileSync(path.join(durable, 'outcome.json'), 'utf8'))).toMatchObject({ providerStarted: false, checksPassed: false });
    });

    it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('finishes postchecks and leaves edited live files untouched on %s', async signal => {
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex', 'bad-memory');
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const plan = planMemoryJob('reflect', {}, { oxbellHome: home });
      let checker: ChildProcess | undefined;
      const code = await runMemoryJob(plan, (command, args, options) => {
        const child = spawn(command, args, options);
        if (!checker && command === plan.python && !args.includes('--before')) {
          checker = child;
          expect(options.detached).toBe(true);
          queueMicrotask(() => process.emit(signal));
        }
        return child;
      });
      expect(code).toBe({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[signal]);
      expect(descendantStopped(checker!.pid!)).toBe(true);
      expect(runs()).toHaveLength(1);
      expect(readFileSync(path.join(home, 'commanders/oldblue/agentcontext/memory/1-working-memory.md'), 'utf8')).toBe('x'.repeat(65537));
      expect(existsSync(path.join(`${home}.memory-reflect`, 'lock'))).toBe(false);
    });

    it('keeps harness override and --no-timeout, and rejects retired concurrency', async () => {
      await bindOldBlue('claude');
      await seedReflectionSeats();
      const runs = await fakeReflectProvider('codex');
      process.env.OXBELL_MEMORY_HARNESS = 'codex';
      await expect(handleMemoryCommand(['reflect', '--no-timeout'])).resolves.toBe(0);
      expect(runs()).toHaveLength(1);
      await expect(handleMemoryCommand(['reflect', '--max-concurrency', '2'])).rejects.toMatchObject({ code: 'bad-arguments' });
      expect(runs()).toHaveLength(1);
    });
  });

  // docs/MEMORY.md: on Windows, sessions still load memory, but `observe` and `reflect` refuse before running anything.
  it.each(['observe', 'reflect'] as const)('%s refuses on Windows before reading its arguments or starting Python', async (job) => {
    const runs = await fakeTools(0);
    const refusal = {
      code: 'unsupported-platform',
      message: expect.stringMatching(/^The memory jobs, `oxbell memory observe` and `reflect`, need Linux or macOS: .+ Sessions on Windows still load their memory\.$/),
    };
    await expect(handleMemoryCommand([job, '--not-an-option'], 'win32')).rejects.toMatchObject(refusal);
    // A Windows machine also refuses through its own platform, as the router calls the command.
    if (process.platform === 'win32') await expect(handleMemoryCommand([job])).rejects.toMatchObject(refusal);
    expect(runs()).toEqual([]);
  });
});
