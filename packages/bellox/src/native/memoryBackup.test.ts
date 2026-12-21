import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupQueue } from '../backup/queue.js';
import { flushNativeMemoryBackup, queueNativeMemoryBackup } from './memoryBackup.js';
import { ensureNativeRoleMemory } from './roleMemory.js';
import { verifySnapshot } from '../backup/snapshot.js';
import { writeSession } from './store.js';

const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('../google/gwscli.js', async (original) => ({
  ...await original<typeof import('../google/gwscli.js')>(),
  createGwscli: ({ account }: { account: string }) => ({ account, call: mocks.call }),
}));

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bellox-native-backup-'));
  mocks.call.mockReset();
  mocks.call.mockRejectedValue(new Error('Unexpected network call'));
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe('native memory queue capture (owner deferred execution)', () => {
  it('does not queue duplicate snapshots when only the session timestamp changes', async () => {
    const at = '2026-01-01T00:00:00.000Z';
    await mkdir(join(home, 'google'));
    await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'BellOx' }));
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
    await writeFile(target, JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'BellOx' }));
    await symlink(target, join(home, 'google', 'drive-folder.json'));
    expect(await queueNativeMemoryBackup(home)).toEqual({ state: 'failed' });
    await expect(flushNativeMemoryBackup(home)).rejects.toMatchObject({ code: 'unsafe-path' });
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it('flushes already queued work through the existing worker without creating another snapshot', async () => {
    await ensureNativeRoleMemory(home, { role: 'oldblue', projectId: null, path: home });
    await mkdir(join(home, 'google'));
    await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'BellOx' }));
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
    await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'BellOx' }));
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
    await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'BellOx' }));
    expect(await queueNativeMemoryBackup(home)).toEqual({ state: 'failed' });
    expect(mocks.call).not.toHaveBeenCalled();
  });
});
