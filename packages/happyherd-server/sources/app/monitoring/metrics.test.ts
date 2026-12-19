import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    enabled: true,
    factory: vi.fn(),
    close: vi.fn(),
    get: vi.fn(),
    listen: vi.fn(),
}));

vi.mock('fastify', () => ({
    default: () => {
        mocks.factory();
        return {
        close: mocks.close,
        get: mocks.get,
        listen: mocks.listen,
        };
    },
}));
vi.mock('@/storage/db', () => ({
    db: { $metrics: { prometheus: vi.fn(async () => '') } },
}));
vi.mock('@/app/monitoring/metrics2', () => ({
    get metricsEnabled() { return mocks.enabled; },
    register: { metrics: vi.fn(async () => '') },
}));
vi.mock('@/utils/log', () => ({ log: vi.fn() }));

import { createMetricsServer, startMetricsServer } from './metrics';

describe('startMetricsServer', () => {
    beforeEach(() => {
        mocks.enabled = true;
        mocks.factory.mockClear();
        mocks.close.mockReset();
        mocks.get.mockReset();
        mocks.listen.mockReset().mockResolvedValue(undefined);
        vi.stubEnv('BELLOX_METRICS', '1');
        vi.stubEnv('METRICS_PORT', '19090');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('binds to the explicit private host used by the self-host runtime', async () => {
        await startMetricsServer({ host: '127.0.0.1' });

        expect(mocks.listen).toHaveBeenCalledWith({
            host: '127.0.0.1',
            port: 19090,
        });
    });

    it('does not construct routes or listen when the policy is disabled', async () => {
        mocks.enabled = false;
        vi.stubEnv('BELLOX_METRICS', undefined);
        vi.stubEnv('METRICS_ENABLED', 'true');
        await startMetricsServer();
        expect(await createMetricsServer()).toBeNull();
        expect(mocks.factory).not.toHaveBeenCalled();
        expect(mocks.get).not.toHaveBeenCalled();
        expect(mocks.listen).not.toHaveBeenCalled();
    });
});
