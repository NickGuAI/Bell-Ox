import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmod, link, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupQueue } from '../backup/queue.js';
import { flushNativeMemoryBackup, queueNativeMemoryBackup } from './memoryBackup.js';
import { ensureNativeRoleMemory } from './roleMemory.js';
import { verifySnapshot } from '../backup/snapshot.js';
import { writeSession } from './store.js';
import { withNativeLock } from './lock.js';

const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('../google/gwscli.js', async (original) => ({
  ...await original<typeof import('../google/gwscli.js')>(),
  createGwscli: ({ account }: { account: string }) => ({ account, call: mocks.call }),
}));

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'oxbell-native-backup-'));
  mocks.call.mockReset();
  mocks.call.mockRejectedValue(new Error('Unexpected network call'));
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe('native memory queue capture (owner deferred execution)', () => {
  async function prepareBackup() {
    await ensureNativeRoleMemory(home, { role: 'oldblue', projectId: null, path: home });
    await mkdir(join(home, 'google'));
    await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'OxBell' }));
    await mkdir(join(home, 'native'), { recursive: true, mode: 0o700 });
    return join(home, 'native', 'memory-backup.lock');
  }

  it('recovers an abandoned owner and queues only once under contention', async () => {
    const lock = await prepareBackup();
    const record = await withNativeLock(lock, {}, async () => {
      expect((await lstat(lock)).mode & 0o777).toBe(0o600);
      return readFile(lock, 'utf8');
    });
    // Keep the exact owner record after its kernel reservation is gone, as after a kill.
    await writeFile(lock, record, { mode: 0o600 });
    const results = await Promise.all(Array.from({ length: 3 }, () => queueNativeMemoryBackup(home)));
    expect(results.filter(result => result.state === 'queued')).toHaveLength(1);
    for (const result of results.filter(result => result.state !== 'queued')) {
      expect(result).toMatchObject({ state: 'skipped', reason: expect.stringMatching(/^(busy|unchanged)$/) });
    }
    expect(await queueNativeMemoryBackup(home)).toEqual({ state: 'skipped', reason: 'unchanged' });
    expect((await readdir(join(home, 'backup', 'queue'))).filter(name => /^[0-9a-f-]{36}\.json$/.test(name))).toHaveLength(1);
    await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it('keeps a live owner intact without enqueueing during contention', async () => {
    const lock = await prepareBackup();
    await withNativeLock(lock, {}, async () => {
      const before = await readFile(lock, 'utf8');
      expect(await queueNativeMemoryBackup(home)).toEqual({ state: 'skipped', reason: 'busy' });
      expect(await readFile(lock, 'utf8')).toBe(before);
      await expect(lstat(join(home, 'native', 'memory-backup-state.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(lstat(join(home, 'backup', 'queue'))).rejects.toMatchObject({ code: 'ENOENT' });
    });
    expect((await queueNativeMemoryBackup(home)).state).toBe('queued');
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it.each(['empty', 'malformed', 'live legacy', 'foreign host'])('keeps an uncertain %s owner unchanged', async kind => {
    const lock = await prepareBackup();
    const known = await withNativeLock(lock, {}, async () => JSON.parse(await readFile(lock, 'utf8')));
    const contents = kind === 'empty' ? '' : kind === 'malformed' ? '{'
      : JSON.stringify(kind === 'live legacy' ? { pid: process.pid } : { ...known, host: 'foreign-host.invalid' });
    await writeFile(lock, contents, { mode: 0o600 });
    expect(await queueNativeMemoryBackup(home)).toEqual({ state: 'skipped', reason: 'busy' });
    expect(await readFile(lock, 'utf8')).toBe(contents);
    await expect(lstat(join(home, 'backup', 'queue'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it.each(['symlink', 'hardlink', 'public permissions'])('refuses a lock with %s without changing it', async kind => {
    const lock = await prepareBackup();
    const record = await withNativeLock(lock, {}, async () => readFile(lock, 'utf8'));
    const target = kind === 'public permissions' ? lock : join(home, 'owner-fixture');
    await writeFile(target, record, { mode: 0o600 });
    if (kind === 'symlink') await symlink(target, lock);
    else if (kind === 'hardlink') await link(target, lock);
    else await chmod(lock, 0o644);
    const before = await lstat(lock);
    expect(await queueNativeMemoryBackup(home)).toEqual({ state: 'failed' });
    expect(await readFile(target, 'utf8')).toBe(record);
    const after = await lstat(lock);
    expect([after.ino, after.mode, after.nlink]).toEqual([before.ino, before.mode, before.nlink]);
    await expect(lstat(join(home, 'backup', 'queue'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it('does not queue duplicate snapshots when only the session timestamp changes', async () => {
    const at = '2026-01-01T00:00:00.000Z';
    await mkdir(join(home, 'google'));
    await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'OxBell' }));
    const session = { schemaVersion: 1 as const, role: 'pm' as const, projectId: 'example', path: home, threadId: 'private-thread', createdAt: at, updatedAt: at };
    await writeSession(home, session);
    await writeSession(home, { ...session, updatedAt: '2026-01-01T00:01:00.000Z' });
    expect(await queueNativeMemoryBackup(home)).toEqual({ state: 'skipped', reason: 'unchanged' });
    const jobs = (await readdir(join(home, 'backup', 'queue'))).filter(name => /^[0-9a-f-]{36}\.json$/.test(name));
    expect(jobs).toHaveLength(1);
    const job = JSON.parse(await readFile(join(home, 'backup', 'queue', jobs[0]!), 'utf8'));
    const snapshot = await verifySnapshot(Buffer.from(job.archive, 'base64'));
    expect(snapshot.files.some(file => file.path.startsWith('native/'))).toBe(false);
    expect(snapshot.files.map(file => file.data.toString('utf8')).join('')).not.toContain('private-thread');
    const paths = await ensureNativeRoleMemory(home, session);
    await writeFile(paths.working, 'A newly verified decision.');
    expect((await queueNativeMemoryBackup(home)).state).toBe('queued');
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it('refuses linked selection files before invoking a selector or queue', async () => {
    await mkdir(join(home, 'google'));
    const target = join(home, 'selection-fixture');
    await writeFile(target, JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'OxBell' }));
    await symlink(target, join(home, 'google', 'drive-folder.json'));
    expect(await queueNativeMemoryBackup(home)).toEqual({ state: 'failed' });
    await expect(flushNativeMemoryBackup(home)).rejects.toMatchObject({ code: 'unsafe-path' });
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it('flushes already queued work through the existing worker without creating another snapshot', async () => {
    await ensureNativeRoleMemory(home, { role: 'oldblue', projectId: null, path: home });
    await mkdir(join(home, 'google'));
    await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'OxBell' }));
    const queued = await queueNativeMemoryBackup(home);
    if (queued.state !== 'queued') throw new Error('Expected a local job');
    // The synthetic transport fails; runOnce must retain the job with retry metadata.
    await flushNativeMemoryBackup(home);
    expect(mocks.call).toHaveBeenCalled();
    const job = JSON.parse(await readFile(join(home, 'backup', 'queue', `${queued.snapshotId}.json`), 'utf8'));
    expect(job.attempts).toBe(1);
    expect(job.nextAttemptAt).toBeGreaterThan(0);
    expect((await readdir(join(home, 'backup', 'queue'))).filter(name => /^[0-9a-f-]{36}\.json$/.test(name))).toHaveLength(1);
  });

  it('skips flushing when Google is absent or another backup store is selected', async () => {
    await flushNativeMemoryBackup(home);
    await mkdir(join(home, 'backup'));
    await writeFile(join(home, 'backup', 'store.json'), JSON.stringify({ version: 1, store: 'github', repository: 'example/archive', repositoryId: 'R_fixture',
      credentialName: 'fixture', googleAccount: 'fixture@example.test' }));
    await flushNativeMemoryBackup(home);
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it('remains local without Google setup', async () => {
    expect(await queueNativeMemoryBackup(home)).toEqual({ state: 'skipped', reason: 'setup-required' });
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it('persists a normal backup job without invoking Google or starting an upload worker', async () => {
    await ensureNativeRoleMemory(home, { role: 'oldblue', projectId: null, path: home });
    await mkdir(join(home, 'google'));
    await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'OxBell' }));
    const result = await queueNativeMemoryBackup(home);
    expect(result.state).toBe('queued');
    expect(mocks.call).not.toHaveBeenCalled();
    if (result.state !== 'queued') throw new Error('Expected a local snapshot');
    const queue = createBackupQueue({ home, gwscli: { account: 'fixture@example.test', call: mocks.call } });
    try { expect(await queue.snapshot(result.snapshotId)).toMatchObject({ uploaded: false }); }
    finally { await queue.stop(); }
  });

  it('does not convert a credential-bearing memory into a backup or a failed provider turn', async () => {
    const paths = await ensureNativeRoleMemory(home, { role: 'oldblue', projectId: null, path: home });
    await writeFile(paths.working, ['pass', 'word = synthetic-test-value'].join(''));
    await mkdir(join(home, 'google'));
    await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'OxBell' }));
    expect(await queueNativeMemoryBackup(home)).toEqual({ state: 'failed' });
    expect(mocks.call).not.toHaveBeenCalled();
  });
});
