import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const send = vi.fn(async () => [{ status: 'ok' }]);
    const chunk = vi.fn((messages) => [messages]);
    const expo = Object.assign(vi.fn(function () {
        return { chunkPushNotifications: chunk, sendPushNotificationsAsync: send };
    }), { isExpoPushToken: vi.fn(() => true) });
    return { send, chunk, expo, get: vi.fn(), post: vi.fn(), loadIntegration: vi.fn() };
});

vi.mock('axios', () => ({ default: { get: mocks.get, post: mocks.post } }));
vi.mock('expo-server-sdk', () => ({ Expo: mocks.expo }));
vi.mock('@/api/optionalIntegration', () => ({ loadOptionalIntegration: mocks.loadIntegration }));
vi.mock('@/configuration', () => ({
    configuration: { serverUrl: 'http://127.0.0.1:3005', currentCliVersion: '0.0.0-test' },
}));
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn() } }));

import { PushNotificationClient } from '@/api/pushNotifications';
import { PushNotificationClient as LegacyPushNotificationClient } from '@/api/legacyPushNotifications';

const messages = [{ to: 'ExponentPushToken[synthetic]', title: 'Ready', body: 'Example task' }];

describe('push notification opt-in', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.loadIntegration.mockReturnValue(LegacyPushNotificationClient);
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', undefined);
        mocks.get.mockResolvedValue({ data: { tokens: [{
            id: 'token-example', token: messages[0].to, createdAt: 0, updatedAt: 0,
        }] } });
        mocks.post.mockResolvedValue({ data: { result: 'sent', tokens: 1 } });
    });

    afterEach(() => vi.unstubAllEnvs());

    it.each([undefined, '', '0', 'false', 'true'])('does no push work with setting %s', async (setting) => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', setting);
        const client = new PushNotificationClient('synthetic-auth');
        expect(await client.fetchPushTokens()).toEqual([]);
        await client.sendPushNotifications(messages);
        client.sendToAllDevices('Ready', 'Example task');
        client.sendSessionNotification({ kind: 'done', metadata: null, data: { sessionId: 'session-example' } });
        client.sendSessionNotification({ kind: 'question', metadata: null });
        expect(mocks.expo).not.toHaveBeenCalled();
        expect(mocks.loadIntegration).not.toHaveBeenCalled();
        expect(mocks.expo.isExpoPushToken).not.toHaveBeenCalled();
        expect(mocks.get).not.toHaveBeenCalled();
        expect(mocks.post).not.toHaveBeenCalled();
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it('sends a requested session event to the chosen server without constructing Expo', async () => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', '1');
        const client = new PushNotificationClient('synthetic-auth', 'http://127.0.0.1:3005');
        client.sendSessionNotification({ kind: 'done', metadata: null, data: { sessionId: 'session-example' } });
        await Promise.resolve();
        expect(mocks.post).toHaveBeenCalledWith(
            'http://127.0.0.1:3005/v1/sessions/session-example/push-event',
            expect.objectContaining({ kind: 'done', title: "It's ready!", body: 'Session' }),
            expect.objectContaining({ timeout: 15000 }),
        );
        expect(mocks.get).not.toHaveBeenCalled();
        expect(mocks.expo).not.toHaveBeenCalled();
    });

    it('fetches tokens and sends directly only when opted in', async () => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', '1');
        const client = new PushNotificationClient('synthetic-auth', 'https://chosen.example');
        const tokens = await client.fetchPushTokens();
        expect(tokens).toHaveLength(1);
        expect(mocks.get).toHaveBeenCalledWith('https://chosen.example/v1/push-tokens', expect.any(Object));
        expect(mocks.expo).not.toHaveBeenCalled();
        await client.sendPushNotifications(messages);
        expect(mocks.expo).toHaveBeenCalledTimes(1);
        expect(mocks.send).toHaveBeenCalledWith(messages);
        expect(mocks.loadIntegration).toHaveBeenCalledExactlyOnceWith(
            'BELLOX_LEGACY_PUSH_MODULE', 'PushNotificationClient',
        );
    });

    it('keeps the opted-in all-devices fallback for notifications without a session', async () => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', '1');
        const client = new PushNotificationClient('synthetic-auth');
        client.sendSessionNotification({ kind: 'question', metadata: null });
        await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
        expect(mocks.get).toHaveBeenCalledTimes(1);
        expect(mocks.post).not.toHaveBeenCalled();
    });
});
