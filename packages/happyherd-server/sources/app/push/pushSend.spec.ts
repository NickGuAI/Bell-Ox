import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendPushNotifications } from './pushSend';

const messages = [{ to: 'ExponentPushToken[synthetic]', title: 'Ready', body: 'Example task' }];

describe('direct push sender policy', () => {
    const fetchMock = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', undefined);
        vi.stubGlobal('fetch', fetchMock);
        fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: [{ status: 'ok', id: 'ticket-example' }] })));
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    it.each([undefined, '', '0', 'false', 'true'])('never contacts Expo with setting %s, even when called directly', async (setting) => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', setting);
        expect(await sendPushNotifications(messages)).toEqual([{ status: 'error', message: 'Push notifications disabled' }]);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends the expected payload to Expo only after explicit opt-in', async () => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', '1');
        expect(await sendPushNotifications(messages)).toEqual([{ status: 'ok', id: 'ticket-example' }]);
        expect(fetchMock).toHaveBeenCalledWith('https://exp.host/--/api/v2/push/send', expect.objectContaining({
            method: 'POST', body: JSON.stringify(messages),
        }));
    });

    it('does not contact Expo for an empty enabled send', async () => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', '1');
        expect(await sendPushNotifications([])).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
