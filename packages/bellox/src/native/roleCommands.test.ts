import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureRoleFolder } from '../memory/roles.js';
import { nativeMemoryRoleId } from './roleMemory.js';
import { handleNativeRoleCommand, isNativeRoleCommand } from './roleCommands.js';
import { handleStandaloneCommand } from './roleCommandsRouter.js';

// Independent commands must not initialize either the legacy configuration or
// either provider, including when invoked through the standalone dispatcher.
vi.mock('../configuration', () => { throw new Error('Legacy configuration imported'); });
vi.mock('./codex.js', () => { throw new Error('Codex imported'); });
vi.mock('./claude.js', () => { throw new Error('Claude imported'); });

let root: string;
let home: string;
let previousExitCode: typeof process.exitCode;
beforeEach(async () => {
  previousExitCode = process.exitCode;
  process.exitCode = undefined;
  root = await mkdtemp(join(tmpdir(), 'bellox-native-roles-'));
  home = join(root, 'selected');
  vi.stubEnv('BELLOX_HOME_DIR', home);
  vi.stubEnv('HAPPYHERD_HOME_DIR', join(root, 'other-account'));
});
afterEach(async () => {
  process.exitCode = previousExitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function saved(projectId?: string, extra: Record<string, unknown> = {}, target = home) {
  await mkdir(join(target, 'native'), { recursive: true });
  const record = { schemaVersion: 1, role: projectId === undefined ? 'oldblue' : 'pm',
    projectId: projectId ?? null, path: join(root, 'workspace-not-opened'), threadId: `thread-${projectId ?? 'oldblue'}`,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...extra };
  await writeFile(join(target, 'native', `${projectId === undefined ? 'oldblue' : `pm-${projectId}`}.json`), JSON.stringify(record));
  return record;
}

async function query(...args: string[]) {
  const print = vi.fn();
  const error = vi.fn();
  const code = await handleNativeRoleCommand([...args, '--json'], { home, print, error });
  expect(error).not.toHaveBeenCalled();
  expect(print).toHaveBeenCalledTimes(1);
  return { code, result: JSON.parse(print.mock.calls[0]![0]) };
}

describe('saved native role queries (no runtime)', () => {
  it('returns a missing status without initializing the selected home', async () => {
    expect(await query('oldblue', 'status')).toMatchObject({ code: 1, result: { code: 'not-found' } });
    expect(await readdir(root)).toEqual([]);
  });

  it('shows the saved OldBlue without reading its workspace or memory', async () => {
    await saved(undefined, { provider: 'claude' });
    const { code, result } = await query('oldblue', 'show');
    expect(code).toBe(0);
    expect(result.oldblue).toMatchObject({ provider: 'claude', status: 'saved', threadId: 'thread-oldblue', memoryRoleId: 'oldblue' });
    expect(await readdir(home)).toEqual(['native']);
  });

  it('rejects unknown private fields without echoing them or rewriting the record', async () => {
    await saved(undefined, { provider: 'claude', prompt: 'PRIVATE PROMPT' });
    const file = join(home, 'native', 'oldblue.json');
    const before = await readFile(file, 'utf8');
    const { code, result } = await query('oldblue', 'show');
    expect(code).toBe(1);
    expect(result).toMatchObject({ code: 'invalid-record' });
    expect(JSON.stringify(result)).not.toContain('PRIVATE PROMPT');
    expect(await readFile(file, 'utf8')).toBe(before);
    expect(await readdir(home)).toEqual(['native']);
  });

  it('lists only the selected home and reads no unrelated native subdirectories', async () => {
    await saved('zulu');
    await saved('alpha');
    await saved('foreign', {}, join(root, 'other-account'));
    await mkdir(join(home, 'native', 'unrelated'));
    await writeFile(join(home, 'native', 'unrelated', 'pm-hidden.json'), 'invalid');
    await writeFile(join(home, 'native', 'pm-zulu.json.lock'), 'busy');
    const { code, result } = await query('pm', 'list');
    expect(code).toBe(0);
    expect(result.projectManagers.map((pm: { id: string }) => pm.id)).toEqual(['alpha', 'zulu']);
    expect(result.projectManagers[0]).toMatchObject({ provider: 'codex', memoryRoleId: nativeMemoryRoleId('alpha') });
    expect(await readdir(home)).toEqual(['native']);
  });

  it('does not silently replace damaged state or use another role', async () => {
    await saved('alpha', { role: 'oldblue' });
    expect(await query('pm', 'show', 'alpha')).toMatchObject({ code: 1, result: { code: 'invalid-record' } });
    await saved('alpha', { provider: 'unsupported' });
    expect(await query('pm', 'show', 'alpha')).toMatchObject({ code: 1, result: { code: 'invalid-record' } });
    expect(await query('pm', 'show', '../outside')).toMatchObject({ code: 2, result: { code: 'usage' } });
  });

  it('refuses a role link instead of following it into another account', async () => {
    const other = join(root, 'other-account');
    await saved('alpha', {}, other);
    await mkdir(join(home, 'native'), { recursive: true });
    await symlink(join(other, 'native', 'pm-alpha.json'), join(home, 'native', 'pm-alpha.json'));
    expect(await query('pm', 'show', 'alpha')).toMatchObject({ code: 1, result: { code: 'unsafe-path' } });
    expect(await query('pm', 'list')).toMatchObject({ code: 1, result: { code: 'unsafe-path' } });
  });

  it('leaves explicit legacy capabilities with their owning handler', () => {
    expect(isNativeRoleCommand(['oldblue', 'ensure'])).toBe(false);
    expect(isNativeRoleCommand(['pm', 'create'])).toBe(false);
    expect(isNativeRoleCommand(['pm', 'remove', 'alpha'])).toBe(false);
    expect(isNativeRoleCommand(['pm', 'show', 'alpha', '--legacy'])).toBe(false);
    expect(isNativeRoleCommand(['pm', 'show', '--', '--legacy'])).toBe(true);
  });
});

describe('standalone routing', () => {
  it.each(['credentials', 'archive', 'backup', 'memory', 'access', 'drive', 'hub', 'artifact', 'integration', 'tracker'])('serves %s help without initializing legacy state', async command => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await handleStandaloneCommand([command, '--help'])).toBe(0);
    expect(await readdir(root)).toEqual([]);
  });

  it.each([
    { args: ['access', 'list'], code: 2, result: { kind: 'no-hub' } },
    { args: ['access', 'sync', '--once'], code: 2, result: { kind: 'no-hub' } },
    { args: ['backup', 'status'], code: 0, result: { pending: 0 } },
    { args: ['backup', 'now'], code: 1, result: { code: 'setup-required' } },
    { args: ['drive', 'show'], code: 0, result: { name: 'BellOx', id: null, account: null } },
    { args: ['hub', 'show'], code: 2, result: { error: 'No BellOx Hub is recorded yet.' } },
    { args: ['tracker', 'show'], code: 1, result: { error: expect.stringContaining('Account-level machine control is not linked.') } },
  ])('runs $args without legacy initialization and keeps its receipt', async ({ args, code, result }) => {
    const print = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await handleStandaloneCommand([...args, '--json'])).toBe(code);
    expect(print).toHaveBeenCalledTimes(1);
    expect(JSON.parse(print.mock.calls[0]![0])).toMatchObject(result);
    expect(await readdir(root)).toEqual([]);
  });

  it('resolves project memory to its native role, with an explicit legacy escape', async () => {
    await saved('alpha');
    const nativeId = nativeMemoryRoleId('alpha');
    for (const id of [nativeId, 'alpha']) {
      const paths = await ensureRoleFolder(home, { id, name: id, workspace: root, role: 'Project PM' });
      await writeFile(paths.working, id === nativeId ? 'native notes' : 'legacy notes');
    }
    const print = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await handleStandaloneCommand(['memory', 'show', 'alpha', '--json'])).toBe(0);
    expect(JSON.parse(print.mock.calls.at(-1)![0])).toMatchObject({ id: nativeId, working: { text: 'native notes' } });
    expect(await handleStandaloneCommand(['memory', 'show', 'alpha', '--legacy', '--json'])).toBe(0);
    expect(JSON.parse(print.mock.calls.at(-1)![0])).toMatchObject({ id: 'alpha', working: { text: 'legacy notes' } });
  });

  it('hands unowned commands back without doing work', async () => {
    expect(await handleStandaloneCommand(['pm', 'create', '--project', 'alpha'])).toBeUndefined();
    expect(await readdir(root)).toEqual([]);
  });
});
