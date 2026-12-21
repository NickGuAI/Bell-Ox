import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { flushNativeMemoryBackup } from './memoryBackup.js';

const worker = vi.hoisted(() => ({ runOnce: vi.fn(), stop: vi.fn(), enqueue: vi.fn(), start: vi.fn() }));
vi.mock('../backup/queue.js', () => ({ createBackupQueue: () => worker }));
vi.mock('../google/gwscli.js', async original => ({
  ...await original<typeof import('../google/gwscli.js')>(),
  createGwscli: ({ account }: { account: string }) => ({ account, call: vi.fn() }),
}));
let home: string;
afterEach(async () => { vi.resetAllMocks(); if (home) await rm(home, { recursive: true, force: true }); });

describe('scheduled native backup flush lifecycle (owner deferred execution)', () => {
  it.each([false, true])('always stops the existing worker, including on upload failure (%s)', async fail => {
    home = await mkdtemp(join(tmpdir(), 'bellox-memory-flush-'));
    await mkdir(join(home, 'google'));
    await writeFile(join(home, 'google', 'drive-folder.json'), JSON.stringify({ account: 'fixture@example.test', id: 'fixture-folder', name: 'BellOx' }));
    if (fail) worker.runOnce.mockRejectedValueOnce(new Error('synthetic upload failure'));
    else worker.runOnce.mockResolvedValueOnce(undefined);
    const result = flushNativeMemoryBackup(home);
    if (fail) await expect(result).rejects.toThrow('synthetic upload failure');
    else await expect(result).resolves.toBeUndefined();
    expect(worker.runOnce).toHaveBeenCalledTimes(1);
    expect(worker.stop).toHaveBeenCalledTimes(1);
    expect(worker.enqueue).not.toHaveBeenCalled();
    expect(worker.start).not.toHaveBeenCalled();
  });
});
