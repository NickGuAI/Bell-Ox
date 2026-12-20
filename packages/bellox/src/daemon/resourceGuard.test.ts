import { describe, expect, it, vi } from 'vitest';
import { guardSessionStarts } from './resourceGuard';
import type { ResourceReading } from '@/resourceGuard/index';

const reading = (cpu = 10): ResourceReading => ({ status: 'partial', sampledAt: '2026-01-01T00:00:00Z',
  cpu: { busyPercent: cpu, sampleWindowMs: 250 }, memory: { usedBytes: 50, totalBytes: 100 } });
const options = { directory: '/synthetic/project' };

describe('daemon session admission', () => {
  it('refuses before any launch side effect with numbers and safe retry advice', async () => {
    const start = vi.fn(async () => ({ type: 'success' as const, sessionId: 'synthetic-session' }));
    const spawn = guardSessionStarts(start, { sample: async () => reading(99), limits: async () => undefined, platform: 'linux' });
    expect(await spawn(options)).toMatchObject({ type: 'error', retrySafe: true, resourceGuard: {
      code: 'RESOURCE_LIMIT_EXCEEDED', retryable: true, observed: { cpuBusyPercent: 99 },
      limits: { maxCpuBusyPercent: 85 }, message: expect.stringContaining('use another machine'),
    } });
    expect(start).not.toHaveBeenCalled();
    await spawn({ ...options, overrideResourceGuard: true });
    expect(start).toHaveBeenCalledOnce();
  });

  it('reads configured limits for each admission and fails open on sampling failure', async () => {
    const start = vi.fn(async () => ({ type: 'success' as const, sessionId: 'synthetic-session' }));
    const sample = vi.fn().mockResolvedValueOnce(reading(99)).mockRejectedValueOnce(new Error('sensor failed'));
    const limits = vi.fn(async () => ({ maxCpuBusyPercent: 100 }));
    const report = vi.fn();
    const spawn = guardSessionStarts(start, { sample, limits, report, platform: 'win32' });
    expect((await spawn(options)).type).toBe('success');
    expect((await spawn(options)).type).toBe('success');
    expect(limits).toHaveBeenCalledTimes(2);
    expect(report.mock.calls[1][0]).toMatchObject({ allowed: true, reason: 'reading-unavailable' });
  });

  it('takes a fresh sample after the previous launch completes when callers fan out', async () => {
    let release!: () => void;
    const launched = new Promise<void>((resolve) => { release = resolve; });
    const sample = vi.fn().mockResolvedValueOnce(reading()).mockResolvedValueOnce(reading(99));
    const start = vi.fn(async () => { await launched; return { type: 'success' as const, sessionId: 'synthetic-session' }; });
    const spawn = guardSessionStarts(start, { sample, limits: async () => undefined, platform: 'darwin' });
    const first = spawn(options);
    const second = spawn(options);
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(sample).toHaveBeenCalledOnce();
    release();
    expect((await first).type).toBe('success');
    expect(await second).toMatchObject({ type: 'error', resourceGuard: { code: 'RESOURCE_LIMIT_EXCEEDED' } });
    expect(start).toHaveBeenCalledOnce();
  });

  it('does not silently disable protection for invalid configured limits', async () => {
    const start = vi.fn();
    const spawn = guardSessionStarts(start, { sample: async () => reading(), limits: async () => ({ maxCpuBusyPercent: 0 }), platform: 'linux' });
    expect(await spawn(options)).toMatchObject({ type: 'error', retrySafe: true, errorMessage: expect.stringContaining('Invalid resource guard configuration') });
    expect(start).not.toHaveBeenCalled();
  });
});
