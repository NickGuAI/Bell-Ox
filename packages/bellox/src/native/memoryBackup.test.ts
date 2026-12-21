import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupQueue } from '../backup/queue.js';
import { queueNativeMemoryBackup } from './memoryBackup.js';
import { ensureNativeRoleMemory } from './roleMemory.js';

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
