import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as guidance from './guidedSetup.js';
import { handleNativeSetup } from './command.js';
import { setupNative, type NativeSetupResult } from './setup.js';
import type { NativeProvider } from './claudeProvider.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('./setup.js', () => ({ setupNative: vi.fn() }));
vi.mock('./archiveSetup.js', () => ({ configureArchiveFromSetup: vi.fn(async () => {}) }));

let home: string;
const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
const tty = (stdin: boolean, stdout = stdin) => {
  Object.defineProperty(process.stdin, 'isTTY', { value: stdin, configurable: true });
  Object.defineProperty(process.stdout, 'isTTY', { value: stdout, configurable: true });
};
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'oxbell-guided-setup-'));
  tty(false);
  vi.clearAllMocks();
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const [stream, descriptor] of [[process.stdin, stdinTTY], [process.stdout, stdoutTTY]] as const) {
    if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor);
    else Reflect.deleteProperty(stream, 'isTTY');
  }
  await rm(home, { recursive: true, force: true });
});

function prompts(...answers: string[]) {
  return { ask: vi.fn(async (text: string) => {
    void text;
    const answer = answers.shift();
    if (answer === undefined) throw new Error('Unexpected question');
    return answer;
  }), notice: vi.fn() };
}

async function savedSession(provider: NativeProvider) {
  await mkdir(join(home, 'native'));
  const record = JSON.stringify({ schemaVersion: 1, provider, role: 'oldblue', projectId: null,
    path: home, threadId: 'saved-thread', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
  await writeFile(join(home, 'native', 'oldblue.json'), record);
  return record;
}

describe('guided engine setup', () => {
  it('installs the chosen engine only after consent and verifies sign-in after its official login', async () => {
    const io = prompts('2', 'i', 'l');
    let installed = false;
    let authenticated = false;
    const run = vi.fn(async (command: string, args: string[], interactive: boolean) => {
      if (command === 'npm') { installed = true; return true; }
      if (interactive) { authenticated = true; return true; }
      return authenticated;
    });
    expect(await guidance.prepareGuidedSetup({ home }, { ...io, providers: () => installed ? ['claude'] : [], run })).toBe('claude');
    expect(run.mock.calls).toEqual([
      ['npm', ['install', '--global', '@anthropic-ai/claude-code'], true],
      ['claude', ['auth', 'status'], false],
      ['claude', ['auth', 'login'], true],
      ['claude', ['auth', 'status'], false],
    ]);
    expect(io.notice.mock.calls.flat().join('\n')).toContain('[done] Claude Code sign-in confirmed');
  });

  it('keeps a saved provider and signed-in account without selection, installation or login', async () => {
    const record = await savedSession('claude');
    const io = prompts();
    const run = vi.fn(async () => true);
    expect(await guidance.prepareGuidedSetup({ home }, { ...io, providers: () => ['codex', 'claude'], run })).toBe('claude');
    expect(io.ask).not.toHaveBeenCalled();
    expect(run.mock.calls).toEqual([['claude', ['auth', 'status'], false]]);
    expect(await readFile(join(home, 'native', 'oldblue.json'), 'utf8')).toBe(record);
    await expect(guidance.prepareGuidedSetup({ home, provider: 'codex' }, { ...io, run })).rejects.toMatchObject({ code: 'provider-mismatch' });
    expect(run).toHaveBeenCalledOnce();
  });

  it('defaults to the available engine and allows stopping before any install', async () => {
    const io = prompts('');
    const run = vi.fn(async () => true);
    expect(await guidance.prepareGuidedSetup({ home }, { ...io, providers: () => ['claude'], run })).toBe('claude');
    expect(io.ask.mock.calls[0][0]).toContain('[2]');
    const declined = prompts('');
    await expect(guidance.prepareGuidedSetup({ home, provider: 'codex' }, { ...declined, providers: () => [], run })).rejects.toMatchObject({ code: 'provider-unavailable' });
    expect(run).toHaveBeenCalledOnce();
  });

  it('offers installation recovery in the same flow and never accepts a failed login as success', async () => {
    const io = prompts('i', 'i', 'l', 's');
    let attempts = 0;
    const run = vi.fn(async (command: string) => command === 'npm' && ++attempts === 2);
    await expect(guidance.prepareGuidedSetup({ home, provider: 'codex' }, {
      ...io, providers: () => attempts === 2 ? ['codex'] : [], run,
    })).rejects.toMatchObject({ code: 'not-signed-in' });
    expect(run.mock.calls).toEqual([
      ['npm', ['install', '--global', '@openai/codex'], true],
      ['npm', ['install', '--global', '@openai/codex'], true],
      ['codex', ['login', 'status'], false],
      ['codex', ['login'], true],
      ['codex', ['login', 'status'], false],
    ]);
    const output = io.notice.mock.calls.flat().join('\n');
    expect(output).toContain('installation did not finish');
    expect(output).toContain('sign-in did not finish');
    expect(output).not.toContain('sign-in confirmed;');
  });

  it('discards status output and passes terminal control to login without a shell', async () => {
    let executions = 0;
    vi.mocked(spawn).mockImplementation(() => {
      const child = new EventEmitter();
      const code = ++executions === 1 ? 1 : 0;
      queueMicrotask(() => child.emit('close', code));
      return child as ReturnType<typeof spawn>;
    });
    const io = prompts('l');
    expect(await guidance.prepareGuidedSetup({ home, provider: 'codex' }, { ...io, providers: () => ['codex'] })).toBe('codex');
    expect(spawn).toHaveBeenNthCalledWith(1, 'codex', ['login', 'status'], { shell: false, stdio: 'ignore' });
    expect(spawn).toHaveBeenNthCalledWith(2, 'codex', ['login'], { shell: false, stdio: 'inherit' });
    expect(spawn).toHaveBeenNthCalledWith(3, 'codex', ['login', 'status'], { shell: false, stdio: 'ignore' });
  });

  it('keeps missing Python in the setup flow and refuses readiness if the user stops', async () => {
    const io = prompts('r', 's');
    const run = vi.fn(async () => false);
    await expect(guidance.prepareGuidedMemory({ ...io, run })).rejects.toMatchObject({ code: 'python-missing' });
    expect(run.mock.calls).toEqual([
      ['python3', ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'], false],
      ['python3', ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'], false],
    ]);
    expect(io.notice.mock.calls.flat().join('\n')).toContain('https://www.python.org/downloads/');
    expect(io.notice.mock.calls.flat().join('\n')).not.toContain('[done]');
  });
});

describe('guided command boundary', () => {
  const result = (): NativeSetupResult => ({
    account: 'owner@example.com',
    folder: { created: false, folder: { id: 'folder', name: 'OxBell', account: 'owner@example.com' } },
    hub: { state: 'kept', id: 'hub', link: 'https://docs.google.com/document/d/hub/edit' },
    oldblue: { created: false, desktop: undefined, session: { schemaVersion: 1, provider: 'codex', role: 'oldblue', projectId: null,
      path: '/workspace', threadId: 'saved-thread', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' } },
    pm: null,
  });

  it.each(['json', 'non-tty', 'redirected', 'injected'] as const)('does not prompt or probe providers for %s callers', async mode => {
    tty(mode !== 'non-tty', mode !== 'redirected' && mode !== 'non-tty');
    vi.mocked(setupNative).mockResolvedValue(result());
    const prepare = vi.spyOn(guidance, 'prepareGuidedSetup');
    const finish = vi.spyOn(guidance, 'finishGuidedSetup');
    const print = vi.fn();
    expect(await handleNativeSetup(['setup', ...(mode === 'json' ? ['--json'] : [])], {
      home, print, ...(mode === 'injected' ? { dependencies: {} } : {}),
    })).toBe(0);
    expect(prepare).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    if (mode === 'json') {
      expect(print).toHaveBeenCalledOnce();
      expect(JSON.parse(print.mock.calls[0][0])).toMatchObject({ type: 'native-setup' });
    }
  });

  it('prepares the engine first and prints the Hub and scheduling failure before offering UWA', async () => {
    tty(true);
    vi.spyOn(guidance, 'prepareGuidedSetup').mockResolvedValue('claude');
    const events: string[] = [];
    vi.mocked(setupNative).mockImplementation(async input => {
      expect(input.provider).toBe('claude');
      events.push('setup');
      return { ...result(), watch: { scheduled: false, code: 'scheduler-failed', error: 'Repair cron, then rerun oxbell hub watch.' } };
    });
    vi.spyOn(guidance, 'finishGuidedSetup').mockImplementation(async () => { events.push('archive'); });
    expect(await handleNativeSetup(['setup'], { home, print: text => events.push(text), error: text => events.push(text) })).toBe(1);
    const hub = events.findIndex(text => text.includes('https://docs.google.com/document/d/hub/edit'));
    expect(events.indexOf('setup')).toBeLessThan(hub);
    expect(hub).toBeLessThan(events.indexOf('archive'));
    expect(events.indexOf('Repair cron, then rerun oxbell hub watch.')).toBeLessThan(events.indexOf('archive'));
    expect(events.at(-1)).toContain('Setup needs the schedule repairs');
  });
});
