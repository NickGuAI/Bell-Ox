import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalEnvironment, migrateCliSettings, resolveCliHome } from './legacyCompatibility';
import { buildSessionChildEnvironment, sanitizeSessionEnvironment, sessionEnvironmentKeysToUnset } from './daemon/sessionEnvironment';
import { stripHappyHerdSystemBlocks } from './codex/codexPrompt';

const roots: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function home() { const root = mkdtempSync(join(tmpdir(), 'cli-isolation-')); roots.push(root); return root; }

describe('BellOx home and upstream transport compatibility', () => {
    it('retains transport environment compatibility without accepting older home overrides', () => {
        const env = { HAPPY_HOME_DIR: '/original/context', HAPPY_SERVER_URL: 'https://original.example', HAPPYHERD_SERVER_URL: 'https://selected.example' };
        expect(canonicalEnvironment(env)).toMatchObject({ HAPPYHERD_SERVER_URL: 'https://selected.example' });
        expect(env).not.toHaveProperty('HAPPYHERD_HOME_DIR');
        expect(resolveCliHome(env, '/fixture/home')).toBe(join('/fixture/home', '.bellox'));
        expect(resolveCliHome({ BELLOX_HOME_DIR: '~/custom' }, '/fixture/home')).toBe(join('/fixture/home', 'custom'));
    });

    it('leaves other homes untouched and reads settings only from its own selected home', async () => {
        const root = home();
        const oldHomes = ['.happyherd', '.happy', '.handy'].map(name => join(root, name));
        const files = { 'settings.json': '{"schemaVersion":2,"machineId":"other-machine"}', 'access.key': 'other account fixture', 'sessions.json': '[]', 'daemon.state.json.lock': '12345' };
        for (const original of oldHomes) {
            mkdirSync(original);
            for (const [name, content] of Object.entries(files)) writeFileSync(join(original, name), content);
        }
        const selected = join(root, '.bellox');
        expect(resolveCliHome({ HAPPYHERD_HOME_DIR: oldHomes[0], HAPPY_HOME_DIR: oldHomes[1] }, root)).toBe(selected);
        vi.stubEnv('BELLOX_HOME_DIR', selected);
        vi.stubEnv('HAPPYHERD_HOME_DIR', oldHomes[0]);
        vi.stubEnv('HAPPY_HOME_DIR', oldHomes[1]);
        const { configuration } = await import('./configuration');
        const { readSettings } = await import('./persistence');
        expect(configuration.settingsFile).toBe(join(selected, 'settings.json'));
        expect(configuration.sessionsFile).toBe(join(selected, 'sessions.json'));
        expect((await readSettings()).machineId).not.toBe('other-machine');
        for (const original of oldHomes) {
            for (const [name, content] of Object.entries(files)) expect(readFileSync(join(original, name), 'utf8')).toBe(content);
        }
        expect(existsSync(join(selected, 'access.key'))).toBe(false);
        expect(existsSync(join(selected, 'sessions.json'))).toBe(false);
    });

    it('keeps explicit daemon settings and removes both spellings of ambient session secrets', () => {
        expect(migrateCliSettings({ daemonAutoStartWhenRunningHappy: true, daemonAutoStartWhenRunningHappyHerd: false })).toMatchObject({ daemonAutoStartWhenRunningHappyHerd: false });
        const ambient = { HAPPY_RECONNECT_SESSION_ID: 'old', HAPPYHERD_RECONNECT_ENCRYPTION_KEY: 'secret', PATH: '/bin' };
        expect(sanitizeSessionEnvironment(ambient)).toEqual({ PATH: '/bin' });
        expect(buildSessionChildEnvironment(ambient, { HAPPY_RECONNECT_SESSION_ID: 'explicit' })).toMatchObject({ HAPPYHERD_RECONNECT_SESSION_ID: 'explicit' });
        expect(sessionEnvironmentKeysToUnset()).toContain('HAPPY_RECONNECT_SESSION_ID');
    });

    it('strips both historical and current instruction markers without changing Human text', () => {
        expect(stripHappyHerdSystemBlocks('Human happy text\n<happy-system>old</happy-system>\n<happyherd-system>new</happyherd-system>')).toBe('Human happy text');
    });
});
