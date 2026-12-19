import { afterEach, describe, expect, it, vi } from 'vitest';
import { homedir } from 'node:os';
import { join, sep, win32 } from 'node:path';
import { loadConfig } from './config';

describe('BellOx home path expansion', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('expands a bare tilde to the home directory', () => {
        vi.stubEnv('BELLOX_HOME_DIR', '~');
        expect(loadConfig().homeDir).toBe(homedir());
        expect(loadConfig().credentialPath).toBe(join(homedir(), 'agent.key'));
    });

    it('normalizes the rest of a home-relative override', () => {
        vi.stubEnv('BELLOX_HOME_DIR', '~/child/../context');
        expect(loadConfig().homeDir).toBe(join(homedir(), 'context'));
        expect(loadConfig().credentialPath).toBe(join(homedir(), 'context', 'agent.key'));
    });

    it('preserves an explicit absolute home exactly as given', () => {
        const explicitHome = `${homedir()}${sep}child${sep}..${sep}context`;
        vi.stubEnv('BELLOX_HOME_DIR', explicitHome);
        expect(loadConfig().homeDir).toBe(explicitHome);
        expect(loadConfig().credentialPath).toBe(join(homedir(), 'context', 'agent.key'));
    });

    it('expands and normalizes using Windows paths on every test host', async () => {
        vi.resetModules();
        vi.doMock('node:os', () => ({ homedir: () => 'C:\\Users\\you' }));
        vi.doMock('node:path', () => ({ join: win32.join }));
        try {
            vi.stubEnv('BELLOX_HOME_DIR', '~/child/../context');
            const { loadConfig: loadWindowsConfig } = await import('./config');
            expect(loadWindowsConfig()).toMatchObject({
                homeDir: 'C:\\Users\\you\\context',
                credentialPath: 'C:\\Users\\you\\context\\agent.key',
            });
        } finally {
            vi.doUnmock('node:os');
            vi.doUnmock('node:path');
            vi.resetModules();
        }
    });
});
