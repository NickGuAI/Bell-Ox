import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const record = vi.fn();
    const makeCollector = () => ({ inc: record, dec: record, set: record, observe: record });
    return {
        counter: vi.fn(function () { return makeCollector(); }),
        gauge: vi.fn(function () { return makeCollector(); }),
        histogram: vi.fn(function () { return makeCollector(); }),
        labels: vi.fn(), record, query: vi.fn(), forever: vi.fn(), delay: vi.fn(),
    };
});
vi.mock('prom-client', () => ({
    Counter: mocks.counter, Gauge: mocks.gauge, Histogram: mocks.histogram,
    register: { setDefaultLabels: mocks.labels },
}));
vi.mock('@/storage/db', () => ({ db: { $queryRaw: mocks.query } }));
vi.mock('@/utils/forever', () => ({ forever: mocks.forever }));
vi.mock('@/utils/delay', () => ({ delay: mocks.delay }));
vi.mock('@/utils/shutdown', () => ({ shutdownSignal: undefined }));
vi.mock('@/utils/log', () => ({ log: vi.fn() }));
vi.mock('@/app/monitoring/productionLogSummary', () => ({ recordProductionRpc: vi.fn() }));

describe('metrics startup opt-in', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        vi.stubEnv('BELLOX_METRICS', undefined);
        vi.stubEnv('METRICS_ENABLED', 'true');
        mocks.query.mockResolvedValue([{ estimated_count: 2n }]);
    });
    afterEach(() => vi.unstubAllEnvs());

    it.each([undefined, '', '0', 'false', 'true'])('does not register or collect with setting %s', async (setting) => {
        vi.stubEnv('BELLOX_METRICS', setting);
        const metrics = await import('./metrics2');
        await import('../api/socket/rpcHandler');
        expect(metrics.metricsEnabled).toBe(false);
        // Disabled helpers do not even inspect socket/header label sources.
        expect(metrics.getMetricsLabelsFromSocket({} as never).client).toBe('disabled');
        expect(metrics.getMetricsLabelsFromRequest({} as never).client).toBe('disabled');
        metrics.httpRequestsCounter.inc({ method: 'GET', route: '/', status: '200', client: 'web', client_type: 'web' });
        metrics.redisStreamLagMsGauge.set(10);
        metrics.httpRequestDurationHistogram.observe({}, 1);
        await metrics.updateDatabaseMetrics();
        metrics.startDatabaseMetricsUpdater();
        for (const spy of Object.values(mocks)) expect(spy).not.toHaveBeenCalled();
    });

    it('registers and updates real metric owners only with explicit opt-in', async () => {
        vi.stubEnv('BELLOX_METRICS', '1');
        const metrics = await import('./metrics2');
        await import('../api/socket/rpcHandler');
        expect(metrics.metricsEnabled).toBe(true);
        expect(mocks.counter).toHaveBeenCalled();
        expect(mocks.gauge).toHaveBeenCalled();
        expect(mocks.histogram).toHaveBeenCalled();
        expect(mocks.labels).toHaveBeenCalledWith({ app: 'happyherd-server' });
        await metrics.updateDatabaseMetrics();
        expect(mocks.query).toHaveBeenCalledTimes(4);
        expect(mocks.record).toHaveBeenCalledWith({ table: 'accounts' }, 2);
        metrics.startDatabaseMetricsUpdater();
        expect(mocks.forever).toHaveBeenCalledWith('database-metrics-updater', expect.any(Function));
    });
});
