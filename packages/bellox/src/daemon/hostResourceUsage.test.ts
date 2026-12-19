import { describe, expect, it, vi } from 'vitest';
import { platform } from 'node:os';

import { SIDE_CHAT_RESOURCE_CPU_SAMPLE_WINDOW_MS } from '@/commands/sideChat';
import { decideResourceGuard, type ResourceGuardPlatform } from '@/resourceGuard';
import { readMemory, sampleHostResourceUsage } from './hostResourceUsage';

const vmStat = (pageSize = 16384) => `Mach Virtual Memory Statistics: (page size of ${pageSize} bytes)
Pages free:                                  55.
Pages inactive:                             400.
Pages speculative:                           25.
Pages purgeable:                            100.
File-backed pages:                          400.
`;
const idleCpu = () => vi.fn()
  .mockReturnValueOnce({ idle: 0, total: 0 })
  .mockReturnValueOnce({ idle: 100, total: 100 });
const macDependencies = (source: string, pageSize = 16384) => ({
  platform: () => 'darwin' as const,
  totalmem: () => 1000 * pageSize,
  freemem: vi.fn(() => 55 * pageSize),
  runCommand: vi.fn(async () => source),
});

describe('sampleHostResourceUsage', () => {
  it.each([4096, 16384])('allows an idle cached Mac with %i-byte pages that free-only accounting would refuse', async (pageSize) => {
    const dependencies = macDependencies(vmStat(pageSize), pageSize);
    const sample = await sampleHostResourceUsage({
      readCpuSnapshot: idleCpu(), sleep: async () => undefined, readLoadAverage: () => [],
      readMemory: () => readMemory(dependencies),
    });
    expect(sample.memory).toEqual({
      totalBytes: 1000 * pageSize, availableBytes: 480 * pageSize,
      usedBytes: 520 * pageSize, swapUsedBytes: null,
    });
    expect((1000 - 55) / 1000).toBeGreaterThan(0.9);
    expect(decideResourceGuard(sample, { platform: 'darwin' })).toMatchObject({ allowed: true, memoryCheck: 'enforced' });
    expect(dependencies.runCommand).toHaveBeenCalledExactlyOnceWith('/usr/bin/vm_stat');
    expect(dependencies.freemem).not.toHaveBeenCalled();
  });

  it.each([
    ['missing page size', vmStat().split('\n').slice(1).join('\n')],
    ['zero page size', vmStat(0)],
    ['missing inactive', vmStat().replace(/^Pages inactive:.*\n/m, '')],
    ['negative count', vmStat().replace('55.', '-1.')],
    ['fractional count', vmStat().replace('55.', '1.5.')],
    ['duplicate count', `${vmStat()}Pages free: 1.\n`],
    ['unsafe count', vmStat().replace('55.', '9007199254740992.')],
    ['more pages than RAM', vmStat().replace('55.', '1001.')],
  ])('keeps macOS memory unavailable with %s', async (_name, source) => {
    const dependencies = macDependencies(source);
    expect(await readMemory(dependencies)).toEqual({
      totalBytes: 1000 * 16384, availableBytes: null, usedBytes: null, swapUsedBytes: null,
    });
    expect(dependencies.freemem).not.toHaveBeenCalled();
  });

  it('refuses a Mac with little available memory after accounting for cache', async () => {
    const source = vmStat().replace('55.', '5.').replace('400.', '10.').replace('25.', '5.');
    const sample = await sampleHostResourceUsage({
      readCpuSnapshot: idleCpu(), sleep: async () => undefined, readLoadAverage: () => [],
      readMemory: () => readMemory(macDependencies(source)),
    });
    expect(decideResourceGuard(sample, { platform: 'darwin' })).toMatchObject({
      allowed: false, memoryCheck: 'enforced',
      violations: [{ metric: 'memoryUsedPercent', observedPercent: 98, limitPercent: 90 }],
    });
  });

  it('does not fall back to free-only memory when vm_stat fails', async () => {
    const dependencies = macDependencies(vmStat());
    dependencies.runCommand.mockRejectedValue(new Error('vm_stat failed or timed out'));
    expect(await readMemory(dependencies)).toMatchObject({ availableBytes: null, usedBytes: null });
    expect(dependencies.freemem).not.toHaveBeenCalled();
  });

  it('keeps Windows portable memory accounting without invoking vm_stat', async () => {
    const dependencies = { ...macDependencies(vmStat()), platform: () => 'win32' as const };
    expect(await readMemory(dependencies)).toMatchObject({ availableBytes: 55 * 16384, usedBytes: 945 * 16384 });
    expect(dependencies.runCommand).not.toHaveBeenCalled();
  });

  it.runIf(process.env.CI === 'true' && ['darwin', 'linux', 'win32'].includes(platform()))(
    'CI host memory from the existing sampler passes the default guard', async () => {
      // Only memory is live; injected idle CPU prevents parallel CI load from
      // obscuring the memory regression. Local offline runs skip this probe.
      const sample = await sampleHostResourceUsage({ readCpuSnapshot: idleCpu(), sleep: async () => undefined });
      expect(sample.memory.totalBytes).toBeGreaterThan(0);
      expect(sample.memory.usedBytes).not.toBeNull();
      expect(decideResourceGuard(sample, { platform: platform() as ResourceGuardPlatform }))
        .toMatchObject({ allowed: true, memoryCheck: 'enforced' });
    },
  );

  it('samples CPU over the documented window and reports load, RAM, and swap', async () => {
    const sleep = vi.fn(async () => undefined);
    const readCpuSnapshot = vi.fn()
      .mockReturnValueOnce({ idle: 100, total: 500 })
      .mockReturnValueOnce({ idle: 120, total: 600 });

    await expect(sampleHostResourceUsage({
      readCpuSnapshot,
      sleep,
      readLoadAverage: () => [0.25, 0.5, 0.75],
      readMemory: async () => ({
        usedBytes: 8 * 1024 ** 3,
        totalBytes: 16 * 1024 ** 3,
        availableBytes: 8 * 1024 ** 3,
        swapUsedBytes: 2 * 1024 ** 3,
      }),
      now: () => new Date('2026-09-03T10:00:00.000Z'),
    })).resolves.toEqual({
      status: 'ok',
      sampledAt: '2026-09-03T10:00:00.000Z',
      cpu: {
        busyPercent: 80,
        sampleWindowMs: SIDE_CHAT_RESOURCE_CPU_SAMPLE_WINDOW_MS,
      },
      loadAverage: {
        oneMinute: 0.25,
        fiveMinutes: 0.5,
        fifteenMinutes: 0.75,
      },
      memory: {
        usedBytes: 8 * 1024 ** 3,
        totalBytes: 16 * 1024 ** 3,
        availableBytes: 8 * 1024 ** 3,
        swapUsedBytes: 2 * 1024 ** 3,
      },
    });
    expect(sleep).toHaveBeenCalledWith(SIDE_CHAT_RESOURCE_CPU_SAMPLE_WINDOW_MS);
    expect(readCpuSnapshot).toHaveBeenCalledTimes(2);
  });

  it('marks a partially available host sample without substituting zeroes', async () => {
    await expect(sampleHostResourceUsage({
      readCpuSnapshot: () => null,
      sleep: async () => undefined,
      readLoadAverage: () => [1, 2, 3],
      readMemory: async () => ({
        usedBytes: 4,
        totalBytes: 10,
        availableBytes: 6,
        swapUsedBytes: null,
      }),
      now: () => new Date('2026-09-03T10:01:00.000Z'),
    })).resolves.toMatchObject({
      status: 'partial',
      cpu: { busyPercent: null },
      loadAverage: { oneMinute: 1, fiveMinutes: 2, fifteenMinutes: 3 },
      memory: { usedBytes: 4, totalBytes: 10, availableBytes: 6, swapUsedBytes: null },
    });
  });

  it('keeps unavailable load averages null instead of inventing zeroes', async () => {
    await expect(sampleHostResourceUsage({
      readCpuSnapshot: vi.fn()
        .mockReturnValueOnce({ idle: 100, total: 500 })
        .mockReturnValueOnce({ idle: 120, total: 600 }),
      sleep: async () => undefined,
      readLoadAverage: () => [],
      readMemory: async () => ({
        usedBytes: 4,
        totalBytes: 10,
        availableBytes: 6,
        swapUsedBytes: 1,
      }),
      now: () => new Date('2026-09-03T10:01:30.000Z'),
    })).resolves.toMatchObject({
      status: 'partial',
      loadAverage: { oneMinute: null, fiveMinutes: null, fifteenMinutes: null },
    });
  });

  it('returns an explicit failed sample when no metric source is available', async () => {
    await expect(sampleHostResourceUsage({
      readCpuSnapshot: () => { throw new Error('cpu unavailable'); },
      sleep: async () => undefined,
      readLoadAverage: () => { throw new Error('load unavailable'); },
      readMemory: async () => { throw new Error('memory unavailable'); },
      now: () => new Date('2026-09-03T10:02:00.000Z'),
    })).resolves.toEqual({
      status: 'failed',
      sampledAt: '2026-09-03T10:02:00.000Z',
      cpu: {
        busyPercent: null,
        sampleWindowMs: SIDE_CHAT_RESOURCE_CPU_SAMPLE_WINDOW_MS,
      },
      loadAverage: {
        oneMinute: null,
        fiveMinutes: null,
        fifteenMinutes: null,
      },
      memory: {
        usedBytes: null,
        totalBytes: null,
        availableBytes: null,
        swapUsedBytes: null,
      },
    });
  });
});
