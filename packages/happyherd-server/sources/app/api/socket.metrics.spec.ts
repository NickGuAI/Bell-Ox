import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    enabled: false,
    io: { use: vi.fn(), on: vi.fn(), adapter: vi.fn(), of: vi.fn() },
    xinfo: vi.fn(), setLag: vi.fn(), shutdown: vi.fn(),
}));
vi.mock('socket.io', () => ({ Server: vi.fn(function () { return mocks.io; }) }));
vi.mock('ioredis', () => ({ Redis: vi.fn(function () { return { xinfo: mocks.xinfo }; }) }));
vi.mock('@socket.io/redis-streams-adapter', () => ({ createAdapter: vi.fn() }));
vi.mock('@/app/monitoring/metrics2', () => ({
    get metricsEnabled() { return mocks.enabled; },
    getMetricsLabelsFromSocket: vi.fn(),
    redisStreamLagMsGauge: { set: mocks.setLag },
    websocketConnectionsGauge: {}, websocketEventsCounter: {},
}));
vi.mock('@/utils/shutdown', () => ({ onShutdown: mocks.shutdown }));
vi.mock('@/utils/log', () => ({ log: vi.fn() }));
vi.mock('@/app/auth/auth', () => ({ auth: {} }));
vi.mock('@/app/events/eventRouter', () => ({ eventRouter: { init: vi.fn() } }));
vi.mock('./socket/usageHandler', () => ({ usageHandler: vi.fn() }));
vi.mock('./socket/rpcHandler', () => ({ rpcHandler: vi.fn() }));
vi.mock('./socket/pingHandler', () => ({ pingHandler: vi.fn() }));
vi.mock('./socket/sessionUpdateHandler', () => ({ sessionUpdateHandler: vi.fn() }));
vi.mock('./socket/sessionSubscribeHandler', () => ({ sessionSubscribeHandler: vi.fn() }));
vi.mock('./socket/machineUpdateHandler', () => ({ machineUpdateHandler: vi.fn() }));
vi.mock('./socket/artifactUpdateHandler', () => ({ artifactUpdateHandler: vi.fn() }));
vi.mock('./socket/accessKeyHandler', () => ({ accessKeyHandler: vi.fn() }));

import { startSocket } from './socket';
import { Redis } from 'ioredis';

describe('Redis metrics polling', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.enabled = false;
        vi.stubEnv('REDIS_URL', 'redis://chosen.example:6379');
        mocks.io.of.mockReturnValue({ adapter: { onRawMessage: vi.fn() } });
        mocks.xinfo.mockResolvedValue(['last-generated-id', '100-0']);
    });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it('does not construct Redis or attach its adapter without an explicit destination', () => {
        vi.stubEnv('REDIS_URL', undefined);
        const timer = vi.spyOn(globalThis, 'setInterval');
        startSocket({ server: {} } as never);
        expect(Redis).not.toHaveBeenCalled();
        expect(mocks.io.adapter).not.toHaveBeenCalled();
        expect(timer).not.toHaveBeenCalled();
    });

    it('does not create a lag timer or inspect the stream when metrics are disabled', () => {
        const timer = vi.spyOn(globalThis, 'setInterval');
        startSocket({ server: {} } as never);
        expect(Redis).toHaveBeenCalledExactlyOnceWith('redis://chosen.example:6379');
        expect(mocks.io.adapter).toHaveBeenCalledTimes(1);
        expect(mocks.io.of).not.toHaveBeenCalled();
        expect(timer).not.toHaveBeenCalled();
        expect(mocks.xinfo).not.toHaveBeenCalled();
    });

    it('polls only when enabled and registers timer cleanup', async () => {
        mocks.enabled = true;
        const timer = vi.spyOn(globalThis, 'setInterval').mockReturnValue(42 as unknown as ReturnType<typeof setInterval>);
        const clear = vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => {});
        startSocket({ server: {} } as never);
        expect(timer).toHaveBeenCalledWith(expect.any(Function), 5000);
        const poll = timer.mock.calls[0][0] as () => Promise<void>;
        await poll();
        expect(mocks.xinfo).toHaveBeenCalledWith('STREAM', 'socket.io');
        expect(mocks.setLag).toHaveBeenCalledWith(100);
        const cleanup = mocks.shutdown.mock.calls.find(([name]) => name === 'redis-metrics')?.[1];
        await cleanup();
        expect(clear).toHaveBeenCalledWith(42);
    });
});
