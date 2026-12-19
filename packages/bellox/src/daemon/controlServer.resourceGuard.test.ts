import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResourceGuardError } from '@happyherd/wire';
import { decideResourceGuard } from '@/resourceGuard/index';
import { startDaemonControlServer } from './controlServer';
import { spawnLocalDaemonSession } from './controlClient';

const state = vi.hoisted(() => ({ port: 0 }));
vi.mock('@/persistence', () => ({ readDaemonState: async () => ({ pid: process.pid, httpPort: state.port }), clearDaemonState: vi.fn() }));
let server: Awaited<ReturnType<typeof startDaemonControlServer>> | undefined;
afterEach(async () => { await server?.stop(); server = undefined; });

describe('resource refusals over local HTTP', () => {
  it('preserves the typed receipt through the server/client and honors the explicit override', async () => {
    const refusal = decideResourceGuard({ status: 'partial', sampledAt: '2026-01-01T00:00:00Z',
      cpu: { busyPercent: 99, sampleWindowMs: 250 }, memory: { usedBytes: 40, totalBytes: 100 },
    }, { platform: 'linux' });
    if (refusal.allowed) throw new Error('Fixture must refuse');
    const createLocalSession = vi.fn(async (request: { overrideResourceGuard?: boolean }) => {
      if (!request.overrideResourceGuard) throw new ResourceGuardError(refusal);
      return { success: true as const, sessionId: 'synthetic-session', machine: { id: 'synthetic-machine', host: 'example', platform: 'linux' },
        path: '/synthetic/project', settings: { provider: 'claude' as const, model: null, effort: null, permission: null }, commander: null };
    });
    server = await startDaemonControlServer({ getChildren: () => [], stopSession: () => false,
      spawnSession: async () => ({ type: 'error', errorMessage: refusal.message, resourceGuard: refusal }),
      sideChat: vi.fn(), onProviderLimited: vi.fn(), requestShutdown: vi.fn(), onHappyHerdSessionWebhook: vi.fn(),
      automations: {} as never, createLocalSession });
    state.port = server.port;
    const request = { directory: '/synthetic/project', agent: 'claude' as const, approvedNewDirectoryCreation: false };
    await expect(spawnLocalDaemonSession(request)).rejects.toMatchObject({ code: 'RESOURCE_LIMIT_EXCEEDED', retryable: true, resourceGuard: refusal });
    await expect(spawnLocalDaemonSession({ ...request, overrideResourceGuard: true })).resolves.toMatchObject({ sessionId: 'synthetic-session' });
    expect(createLocalSession.mock.calls[1][0].overrideResourceGuard).toBe(true);
    const legacy = await fetch(`http://127.0.0.1:${server.port}/spawn-session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ directory: request.directory }) });
    expect(legacy.status).toBe(429);
    expect(await legacy.json()).toMatchObject({ success: false, resourceGuard: refusal });
  });
});
