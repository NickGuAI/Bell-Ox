import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadOptionalIntegration } from './optionalIntegration';
import { PushNotificationClient } from './pushNotifications';
import packageJson from '../../package.json';

const directories: string[] = [];
afterEach(() => {
    vi.unstubAllEnvs();
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function moduleFile(source: string): string {
    const directory = mkdtempSync(join(tmpdir(), 'bellox-integration-'));
    directories.push(directory);
    const file = join(directory, 'integration.cjs');
    writeFileSync(file, source);
    return file;
}

describe('separately supplied integrations', () => {
    it('does not install Expo in the public CLI runtime dependency set', () => {
        expect(packageJson.dependencies).not.toHaveProperty('expo-server-sdk');
        expect(packageJson).not.toHaveProperty('optionalDependencies.expo-server-sdk');
        expect(packageJson).not.toHaveProperty('peerDependencies.expo-server-sdk');
    });

    it.each([undefined, '', './relative.cjs', 'package-name'])('rejects unselected or relative module %s', (path) => {
        vi.stubEnv('BELLOX_LEGACY_PUSH_MODULE', path);
        expect(() => loadOptionalIntegration('BELLOX_LEGACY_PUSH_MODULE', 'PushNotificationClient'))
            .toThrow('must name an absolute path');
    });

    it('reports an absent export instead of silently dropping an opted-in integration', () => {
        vi.stubEnv('BELLOX_LEGACY_PUSH_MODULE', moduleFile('module.exports = {};'));
        expect(() => loadOptionalIntegration('BELLOX_LEGACY_PUSH_MODULE', 'PushNotificationClient'))
            .toThrow('must export PushNotificationClient');
    });

    it('never evaluates a selected push module without the exact push opt-in', async () => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', undefined);
        vi.stubEnv('BELLOX_LEGACY_PUSH_MODULE', moduleFile('throw new Error("must not load");'));
        const client = new PushNotificationClient('fixture-token');
        expect(await client.fetchPushTokens()).toEqual([]);
        await client.sendPushNotifications([{ to: 'synthetic' }]);
        client.sendToAllDevices('Ready');
        client.sendSessionNotification({ kind: 'done', metadata: null });
    });

    it('fails explicitly when push is requested without its separately supplied module', async () => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', '1');
        vi.stubEnv('BELLOX_LEGACY_PUSH_MODULE', undefined);
        await expect(new PushNotificationClient('fixture-token').fetchPushTokens())
            .rejects.toThrow('BELLOX_LEGACY_PUSH_MODULE');
    });

    it('loads an explicit CommonJS module lazily and forwards the existing push API', async () => {
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', '1');
        const path = moduleFile(`
            exports.calls = [];
            exports.PushNotificationClient = class {
                constructor(...args) { exports.calls.push(['construct', ...args]); }
                async fetchPushTokens() { return [{ id: 'synthetic', token: 'synthetic', createdAt: 0, updatedAt: 0 }]; }
                async sendPushNotifications(messages) { exports.calls.push(['send', messages]); }
                sendToAllDevices(...args) { exports.calls.push(['devices', ...args]); }
                sendSessionNotification(params) { exports.calls.push(['session', params]); }
            };
        `);
        vi.stubEnv('BELLOX_LEGACY_PUSH_MODULE', path);
        const client = new PushNotificationClient('fixture-token', 'https://chosen.example');
        expect(await client.fetchPushTokens()).toHaveLength(1);
        const messages = [{ to: 'synthetic', title: 'Ready' }];
        const session = { kind: 'done' as const, metadata: null };
        await client.sendPushNotifications(messages);
        client.sendToAllDevices('Ready', 'Task');
        client.sendSessionNotification(session);
        const { createRequire } = await import('node:module');
        const loaded = createRequire(import.meta.url)(path);
        expect(loaded.calls).toEqual([
            ['construct', 'fixture-token', 'https://chosen.example'],
            ['send', messages], ['devices', 'Ready', 'Task', undefined], ['session', session],
        ]);
        vi.stubEnv('BELLOX_PUSH_NOTIFICATIONS', '0');
        expect(await client.fetchPushTokens()).toEqual([]);
        client.sendToAllDevices('Disabled');
        expect(loaded.calls).toHaveLength(4);
    });
});
