import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardNativeLaunch } from './resource.js';
import { macAvailableMemory } from './resourceSampler.js';
import type { ResourceReading } from '../resourceGuard/index.js';

let home: string;
const reading = (cpu: number | null, used: number | null): ResourceReading => ({ status: 'partial',
  sampledAt: '2026-01-01T00:00:00.000Z', cpu: { busyPercent: cpu, sampleWindowMs: 250 }, memory: { usedBytes: used, totalBytes: 100 } });
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'bellox-resource-')); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });
describe('native admission, offline samples only', () => {
  it.each([[86, 20], [20, 91], [null, 91], [86, null]])('refuses overload (%s, %s)', async (cpu, used) => {
    await expect(guardNativeLaunch(home, { sample: async () => reading(cpu, used) })).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_EXCEEDED', retryable: true });
  });
  it('allows equality and retains the missing-metric warning policy', async () => {
    await expect(guardNativeLaunch(home, { sample: async () => reading(85, 90) })).resolves.toMatchObject({ allowed: true });
    const report = vi.fn();
    await expect(guardNativeLaunch(home, { sample: async () => reading(null, 50), report })).resolves.toMatchObject({ reason: 'reading-unavailable' });
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ unavailableMetrics: ['cpuBusyPercent'] }));
  });
  it('reads current settings for each launch without editing unrelated fields', async () => {
    const path = join(home, 'settings.json');
    await writeFile(path, JSON.stringify({ unrelated: true, resourceGuard: { maxCpuBusyPercent: 30 } }), { mode: 0o600 });
    await expect(guardNativeLaunch(home, { sample: async () => reading(40, 20) })).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_EXCEEDED' });
    await writeFile(path, JSON.stringify({ resourceGuard: { maxCpuBusyPercent: 50 } }));
    await expect(guardNativeLaunch(home, { sample: async () => reading(40, 20) })).resolves.toMatchObject({ allowed: true });
  });
  it.each([null, [], { maxCpuBusyPercent: 0 }, { maxMemoryUsedPercent: 101 }, { override: true }])('fails closed on invalid configuration (%j)', async resourceGuard => {
    await writeFile(join(home, 'settings.json'), JSON.stringify({ resourceGuard }), { mode: 0o600 });
    await expect(guardNativeLaunch(home, { sample: async () => reading(1, 1) })).rejects.toMatchObject({ code: 'resource-config' });
  });
  it('rejects settings symlinks', async () => {
    await writeFile(join(home, 'target'), '{}');
    await symlink(join(home, 'target'), join(home, 'settings.json'));
    await expect(guardNativeLaunch(home)).rejects.toMatchObject({ code: 'resource-config' });
  });
  it('uses cache-aware Mac memory without double-counting file-backed pages', () => {
    const text = 'Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages free: 10.\nPages inactive: 20.\nPages speculative: 5.\nFile-backed pages: 100.\n';
    expect(macAvailableMemory(text)).toBe(35 * 4096);
    expect(macAvailableMemory(text + 'Pages free: 2.\n')).toBeNull();
    expect(macAvailableMemory('malformed')).toBeNull();
  });
});
