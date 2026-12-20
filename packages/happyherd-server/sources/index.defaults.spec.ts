import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    initializeDb: vi.fn(), connect: vi.fn(), startApi: vi.fn(),
    shutdown: vi.fn(), stopCheckpoints: vi.fn(),
}));
vi.mock('./standalone', () => ({ runMigrations: vi.fn() }));
vi.mock('./storage/pgliteCheckpoints', () => ({ startPGliteCheckpoints: () => mocks.stopCheckpoints }));
vi.mock('./modules/encrypt', () => ({ initEncrypt: vi.fn() }));
vi.mock('./modules/github', () => ({ initGithub: vi.fn() }));
vi.mock('./storage/files', () => ({ loadFiles: vi.fn() }));
vi.mock('./app/auth/auth', () => ({ auth: { init: vi.fn() } }));
vi.mock('./app/presence/sessionCache', () => ({ activityCache: { shutdown: vi.fn() } }));
vi.mock('./app/api/api', () => ({ startApi: mocks.startApi }));
vi.mock('./app/monitoring/metrics2', () => ({ startDatabaseMetricsUpdater: vi.fn() }));
vi.mock('./app/monitoring/metrics', () => ({ startMetricsServer: vi.fn() }));
vi.mock('./app/presence/timeout', () => ({ startTimeout: vi.fn() }));
vi.mock('./utils/shutdown', () => ({ onShutdown: mocks.shutdown }));

describe('local server initialization', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        vi.stubEnv('DB_PROVIDER', undefined);
        vi.stubEnv('PGLITE_DIR', undefined);
        vi.stubEnv('HANDY_MASTER_SECRET', undefined);
        // Re-register the factory: resetModules alone retains a hoisted mock's
        // cached result, which would skip the next startup's environment read.
        vi.doMock('./storage/db', () => {
            mocks.initializeDb({ provider: process.env.DB_PROVIDER, directory: process.env.PGLITE_DIR });
            return { db: { $connect: mocks.connect, $disconnect: vi.fn() }, getPGlite: () => null };
        });
        mocks.startApi.mockResolvedValue({ port: 3005, host: '127.0.0.1' });
    });
    afterEach(() => vi.unstubAllEnvs());

    it('does not initialize storage merely by importing the library', async () => {
        await import('./index');
        expect(mocks.initializeDb).not.toHaveBeenCalled();
        expect(mocks.connect).not.toHaveBeenCalled();
    });

    it('chooses PGlite before loading storage and its consumers', async () => {
        const { startServer } = await import('./index');
        await expect(startServer({ pgliteDir: '/synthetic/data/pglite', masterSecret: 'synthetic-secret', host: '127.0.0.1' }))
            .resolves.toEqual({ port: 3005, host: '127.0.0.1' });
        expect(mocks.initializeDb).toHaveBeenCalledWith({ provider: 'pglite', directory: '/synthetic/data/pglite' });
        expect(mocks.connect).toHaveBeenCalledTimes(1);
        expect(mocks.startApi).toHaveBeenCalledWith(expect.objectContaining({ host: '127.0.0.1' }));
    });

    it('preserves an explicitly chosen external database provider', async () => {
        vi.stubEnv('DB_PROVIDER', 'postgres');
        const { startServer } = await import('./index');
        await startServer({ pgliteDir: '/synthetic/data/pglite', masterSecret: 'synthetic-secret' });
        expect(mocks.initializeDb).toHaveBeenCalledWith({ provider: 'postgres', directory: '/synthetic/data/pglite' });
    });
});
