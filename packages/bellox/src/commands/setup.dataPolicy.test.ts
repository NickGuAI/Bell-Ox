import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  readCredentials: vi.fn(() => null),
  readFile: vi.fn(async () => 'synthetic skill'),
  mkdir: vi.fn(),
  writeFile: vi.fn(),
  existsSync: vi.fn(() => false),
  createDefaultClient: vi.fn(),
  signedInProfile: vi.fn(async () => ({ ok: true as const, value: { emailAddress: 'fixture@example.invalid', name: 'Fixture' } })),
}));
vi.mock('cross-spawn', () => ({ default: mocks.spawn }));
vi.mock('node:fs', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs')>(), existsSync: mocks.existsSync,
}));
vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile, mkdir: mocks.mkdir, writeFile: mocks.writeFile }));
vi.mock('@/configuration', () => ({ configuration: { serverUrl: 'http://127.0.0.1:3005' } }));
vi.mock('@/projectPath', () => ({ projectPath: () => '/synthetic/package' }));
vi.mock('@/resume/localHappyHerdAgentAuth', () => ({ readLocalHappyHerdAgentCredentials: mocks.readCredentials }));
vi.mock('./machine', () => ({ createDefaultClient: mocks.createDefaultClient }));
vi.mock('@/google/gwscli', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/google/gwscli')>(),
  signedInProfile: mocks.signedInProfile,
}));

import { handleSetupCommand } from './setup';

describe('explicit setup integrations', () => {
  const initialExitCode = process.exitCode;
  const fetch = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetch);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    process.exitCode = undefined;
    mocks.spawn.mockImplementation(() => {
      const stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn().mockReturnThis() });
      const child = Object.assign(new EventEmitter(), {
        stdout, stderr: { resume() {} }, kill: vi.fn(),
      });
      queueMicrotask(() => {
        stdout.emit('data', 'Signed in');
        child.emit('close', 0);
      });
      return child;
    });
  });
  afterEach(() => {
    process.exitCode = initialExitCode;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([{ args: [] }, { args: ['--json'] }])('lists choices without subprocesses, credentials, files, network or questions for $args', async ({ args }) => {
    const ask = vi.fn();
    await handleSetupCommand(args, { interactive: true, ask });
    expect(process.exitCode).toBe(2);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('bellox setup --all'));
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.signedInProfile).not.toHaveBeenCalled();
    expect(mocks.readCredentials).not.toHaveBeenCalled();
    expect(mocks.existsSync).not.toHaveBeenCalled();
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.createDefaultClient).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });

  it.each([
    ['github', ['gh'], 0],
    ['ticktick', ['ticktick'], 0],
    ['google-workspace', [], 1],
  ] as const)('checks only explicitly chosen %s', async (name, commands, googleChecks) => {
    await handleSetupCommand([name, '--json'], { interactive: false });
    expect(mocks.spawn.mock.calls.map(([command]) => command)).toEqual(commands);
    expect(mocks.signedInProfile).toHaveBeenCalledTimes(googleChecks);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('checks all integrations only when --all is chosen', async () => {
    await handleSetupCommand(['--all', '--json'], { interactive: false });
    expect(mocks.spawn.mock.calls.map(([command]) => command)).toEqual(['gh', 'ticktick']);
    expect(mocks.signedInProfile).toHaveBeenCalledOnce();
  });

  it('does not infer integration probes from tracker settings', async () => {
    await handleSetupCommand(['--tracker', 'github', '--json'], { interactive: false });
    expect(mocks.existsSync).toHaveBeenCalledWith(expect.stringMatching(/agent\.key$/));
    expect(mocks.readCredentials).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.signedInProfile).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects mixed selection before any tool check', async () => {
    await expect(handleSetupCommand(['github', '--all'])).rejects.toThrow('Choose NAME or --all');
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.signedInProfile).not.toHaveBeenCalled();
    expect(mocks.readCredentials).not.toHaveBeenCalled();
  });

  it.each([{ selection: [] }, { selection: ['github'] }])('requires an explicit Google selection for credentials with $selection', async ({ selection }) => {
    await expect(handleSetupCommand([...selection, '--credentials', 'fixture-client.json']))
      .rejects.toThrow('--credentials requires google-workspace or --all.');
    expect(mocks.signedInProfile).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.readCredentials).not.toHaveBeenCalled();
  });
});
