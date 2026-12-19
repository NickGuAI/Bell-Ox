import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    active: vi.fn(async () => false),
    findTokens: vi.fn(async () => [{ id: 'token-example', token: 'ExponentPushToken[synthetic]' }]),
    send: vi.fn(async () => [{ status: 'ok' }]),
}));
vi.mock('@/storage/db', () => ({ db: { accountPushToken: { findMany: mocks.findTokens } } }));
vi.mock('@/app/push/focusTracker', () => ({ isUserActive: mocks.active }));
vi.mock('@/app/push/pushSend', () => ({ sendPushNotifications: mocks.send }));
vi.mock('@/utils/log', () => ({ log: vi.fn() }));

import { dispatchSessionEventPush } from './pushDispatch';

const event = { userId: 'user-example', sessionId: 'session-example', title: 'Ready', body: 'Example task' };

describe('push dispatch policy', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', undefined);
    });
    afterEach(() => vi.unstubAllEnvs());

    it.each([undefined, '', '0', 'false', 'true'])('does not query presence or stale tokens with setting %s', async (setting) => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', setting);
        expect(await dispatchSessionEventPush(event)).toEqual({ result: 'suppressed', reason: 'push-disabled' });
        expect(mocks.active).not.toHaveBeenCalled();
        expect(mocks.findTokens).not.toHaveBeenCalled();
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it('retains delivery when explicitly enabled', async () => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', '1');
        expect(await dispatchSessionEventPush(event)).toEqual({ result: 'sent', tokens: 1 });
        expect(mocks.active).toHaveBeenCalledWith('user-example');
        expect(mocks.findTokens).toHaveBeenCalledTimes(1);
        expect(mocks.send).toHaveBeenCalledWith([expect.objectContaining({
            to: 'ExponentPushToken[synthetic]', title: 'Ready', body: 'Example task',
            data: { sessionId: 'session-example' },
        })]);
    });
});
