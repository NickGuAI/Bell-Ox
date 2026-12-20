import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    findSession: vi.fn(),
    findUsage: vi.fn(),
    upsertUsage: vi.fn(),
    emitEphemeral: vi.fn(),
    buildUsageEphemeral: vi.fn(() => ({ type: 'usage' })),
    createLock: vi.fn(),
    inLock: vi.fn(),
    log: vi.fn(),
}));

vi.mock('@/utils/lock', () => ({
    AsyncLock: class {
        constructor() { mocks.createLock(); }
        async inLock(run: () => Promise<void>) {
            mocks.inLock();
            await run();
        }
    },
}));

vi.mock('@/storage/db', () => ({
    db: {
        session: { findFirst: mocks.findSession },
        usageReport: {
            findUnique: mocks.findUsage,
            upsert: mocks.upsertUsage,
        },
    },
}));

vi.mock('@/app/events/eventRouter', () => ({
    buildUsageEphemeral: mocks.buildUsageEphemeral,
    eventRouter: { emitEphemeral: mocks.emitEphemeral },
}));

vi.mock('@/utils/log', () => ({ log: mocks.log }));

import { usageHandler } from './usageHandler';

describe('usageHandler socket persistence', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('BELLOX_USAGE_REPORTING', undefined);
    });
    afterEach(() => vi.unstubAllEnvs());

    it.each([undefined, '', '0', 'false', 'true', 'yes', ' 1 '])('discards usage without inspecting or collecting it for %s', async (setting) => {
        vi.stubEnv('BELLOX_USAGE_REPORTING', setting);
        type UsageHandler = (data: unknown, callback?: (response: unknown) => void) => void;
        const handlers = new Map<string, UsageHandler>();
        const socket = { on: vi.fn((event: string, handler: UsageHandler) => handlers.set(event, handler)) };
        usageHandler('synthetic-account', socket as never);
        const callback = vi.fn();
        const read = vi.fn(() => { throw new Error('Disabled reports must not be inspected'); });
        const payload = new Proxy({}, { get: read });

        // The discard policy is fixed at registration, including late retries.
        vi.stubEnv('BELLOX_USAGE_REPORTING', '1');
        await handlers.get('usage-report')!(payload, callback);
        await handlers.get('usage-report')!(null, callback);
        await handlers.get('usage-report')!(payload);

        expect(callback.mock.calls).toEqual([
            [{ success: true, discarded: true }],
            [{ success: true, discarded: true }],
        ]);
        expect(read).not.toHaveBeenCalled();
        expect(mocks.createLock).not.toHaveBeenCalled();
        expect(mocks.inLock).not.toHaveBeenCalled();
        expect(mocks.findSession).not.toHaveBeenCalled();
        expect(mocks.findUsage).not.toHaveBeenCalled();
        expect(mocks.upsertUsage).not.toHaveBeenCalled();
        expect(mocks.buildUsageEphemeral).not.toHaveBeenCalled();
        expect(mocks.emitEphemeral).not.toHaveBeenCalled();
        expect(mocks.log).not.toHaveBeenCalled();
    });

    it('retains validation after an explicit server opt-in', async () => {
        vi.stubEnv('BELLOX_USAGE_REPORTING', '1');
        let receive!: (data: unknown, callback: ReturnType<typeof vi.fn>) => Promise<void>;
        usageHandler('synthetic-account', { on: (_event: string, handler: typeof receive) => { receive = handler; } } as never);
        const callback = vi.fn();
        await receive(null, callback);
        expect(callback).toHaveBeenCalledWith({ success: false, error: 'Invalid payload' });
        expect(mocks.createLock).toHaveBeenCalledOnce();
        expect(mocks.inLock).toHaveBeenCalledOnce();
        expect(mocks.findSession).not.toHaveBeenCalled();
        expect(mocks.upsertUsage).not.toHaveBeenCalled();
        expect(mocks.emitEphemeral).not.toHaveBeenCalled();
    });

    it('acknowledges an idempotent retry under the session key without moving its occurrence time', async () => {
        vi.stubEnv('BELLOX_USAGE_REPORTING', '1');
        const handlers = new Map<string, (...args: any[]) => Promise<void>>();
        const socket = {
            data: { sessionId: 'session-1' },
            on: vi.fn((event: string, handler: (...args: any[]) => Promise<void>) => handlers.set(event, handler)),
        };
        const originalOccurrence = 1_788_436_800_000;
        mocks.findSession.mockResolvedValue({ id: 'session-1' });
        mocks.findUsage.mockResolvedValue({
            id: 'report-1',
            createdAt: new Date(originalOccurrence + 1_000),
            data: { occurredAt: originalOccurrence },
        });
        mocks.upsertUsage.mockImplementation(async ({ update }: any) => ({
            id: 'report-1',
            createdAt: new Date(originalOccurrence + 1_000),
            updatedAt: update.updatedAt,
        }));
        usageHandler('account-1', socket as never);
        const callback = vi.fn();

        await handlers.get('usage-report')?.({
            key: 'usage-v2:codex:thread:turn:snapshot',
            sessionId: 'session-1',
            provider: 'codex',
            model: 'gpt-5.6-sol',
            source: 'codex-thread-token-usage',
            occurredAt: originalOccurrence + 60_000,
            tokens: { total: 50, input: 40, output: 10 },
            cost: { total: 0 },
            costBasis: 'unavailable',
            tokensAvailable: true,
            costAvailable: false,
            limitations: ['cost-not-reported-by-provider'],
        }, callback);

        expect(mocks.upsertUsage).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                accountId_sessionId_key: {
                    accountId: 'account-1',
                    sessionId: 'session-1',
                    key: 'usage-v2:codex:thread:turn:snapshot',
                },
            },
            update: expect.objectContaining({
                data: expect.objectContaining({ occurredAt: originalOccurrence }),
            }),
        }));
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ success: true, reportId: 'report-1' }));
        expect(callback.mock.calls[0][0]).not.toHaveProperty('discarded');
        expect(mocks.createLock).toHaveBeenCalledOnce();
        expect(mocks.inLock).toHaveBeenCalledOnce();
        expect(mocks.emitEphemeral).toHaveBeenCalledOnce();
    });
});
