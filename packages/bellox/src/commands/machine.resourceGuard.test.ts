import { describe, expect, it, vi } from 'vitest';
import { ResourceGuardError } from '@happyherd/wire';
import { decideResourceGuard } from '@/resourceGuard/index';
import { handleSessionCommand, parseSessionCreateOptions } from './machine';

describe('session create resource-guard output', () => {
  it.each([false, true])('returns actionable figures and a failing exit status, JSON=%s', async (json) => {
    const refusal = decideResourceGuard({ status: 'partial', sampledAt: '2026-01-01T00:00:00Z',
      cpu: { busyPercent: 99, sampleWindowMs: 250 }, memory: { usedBytes: 40, totalBytes: 100 },
    }, { platform: 'linux' });
    if (refusal.allowed) throw new Error('Fixture must refuse');
    const output = vi.fn(); const setExitCode = vi.fn();
    const args = ['create', '--local', '--path', '/synthetic/project', '--provider', 'claude', ...(json ? ['--json'] : [])];
    await handleSessionCommand(args, { output, setExitCode, createLocalSession: async () => { throw new ResourceGuardError(refusal); } });
    expect(setExitCode).toHaveBeenCalledWith(1);
    expect(output).toHaveBeenCalledOnce();
    if (json) expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({ type: 'session-refused', success: false, ...refusal });
    else expect(output).toHaveBeenCalledWith(refusal.message);
    expect(parseSessionCreateOptions(args.slice(1)).overrideResourceGuard).toBeUndefined();
    expect(parseSessionCreateOptions([...args.slice(1), '--override-resource-guard']).overrideResourceGuard).toBe(true);
  });
});
