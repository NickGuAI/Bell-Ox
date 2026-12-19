import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { homedir, tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig } from './config';

describe('BellOx account-control config', () => {
    const originalEnv = { ...process.env };
    beforeEach(() => {
        for (const key of ['BELLOX_HOME_DIR', 'HAPPYHERD_SERVER_URL', 'HAPPYHERD_HOME_DIR', 'HAPPY_SERVER_URL', 'HAPPY_HOME_DIR']) delete process.env[key];
    });
    afterEach(() => { process.env = { ...originalEnv }; });

    it('retains the default server URL', () => {
        expect(loadConfig().serverUrl).toBe('https://api.cluster-fluster.com');
    });
    it('uses its own default home and credential path', () => {
        expect(loadConfig()).toMatchObject({ homeDir: join(homedir(), '.bellox'), credentialPath: join(homedir(), '.bellox', 'agent.key') });
    });
    it.each([false, true])('keeps a child process on an explicit local server and BellOx home (legacy inputs: %s)', withLegacyInputs => {
        const root = mkdtempSync(join(tmpdir(), 'control-environment-'));
        try {
            const configModule = new URL('./config.ts', import.meta.url).href;
            const env = { ...process.env, BELLOX_HOME_DIR: join(root, 'context'), HAPPYHERD_SERVER_URL: 'http://127.0.0.1:32123' };
            if (withLegacyInputs) Object.assign(env, { HAPPY_HOME_DIR: join(root, 'old'), HAPPY_SERVER_URL: 'https://legacy.example' });
            const actual = JSON.parse(execFileSync(process.execPath, [
                '--import', 'tsx', '--input-type=module', '--eval',
                `const { loadConfig } = await import(${JSON.stringify(configModule)}); process.stdout.write(JSON.stringify(loadConfig()));`,
            ], { encoding: 'utf8', env }));
            expect(actual).toEqual({ serverUrl: 'http://127.0.0.1:32123', homeDir: join(root, 'context'), credentialPath: join(root, 'context', 'agent.key') });
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
    it('ignores other home overrides and leaves an existing credential fixture untouched', () => {
        const otherHome = mkdtempSync(join(tmpdir(), 'other-control-home-'));
        const keyBytes = Buffer.from('other-account-fixture\n');
        try {
            writeFileSync(join(otherHome, 'agent.key'), keyBytes);
            process.env.HAPPY_HOME_DIR = otherHome;
            process.env.HAPPYHERD_HOME_DIR = otherHome;
            process.env.HAPPY_SERVER_URL = 'https://legacy.example/';
            expect(loadConfig()).toEqual({ serverUrl: 'https://legacy.example', homeDir: join(homedir(), '.bellox'), credentialPath: join(homedir(), '.bellox', 'agent.key') });
            expect(readFileSync(join(otherHome, 'agent.key'))).toEqual(keyBytes);
        } finally { rmSync(otherHome, { recursive: true, force: true }); }
    });
    it('retains canonical server environment precedence', () => {
        process.env.HAPPYHERD_SERVER_URL = 'https://selected.example/';
        process.env.HAPPY_SERVER_URL = 'https://legacy.example/';
        expect(loadConfig().serverUrl).toBe('https://selected.example');
    });
    it('accepts the BellOx home override and expands a home-relative path', () => {
        process.env.BELLOX_HOME_DIR = '~/custom-context';
        expect(loadConfig().homeDir).toBe(join(homedir(), 'custom-context'));
        expect(loadConfig().credentialPath).toBe(join(homedir(), 'custom-context', 'agent.key'));
    });
    it('allows explicit home and server overrides together', () => {
        process.env.BELLOX_HOME_DIR = '/fixture/context';
        process.env.HAPPYHERD_SERVER_URL = 'https://selected.example';
        expect(loadConfig()).toEqual({ serverUrl: 'https://selected.example', homeDir: '/fixture/context', credentialPath: join('/fixture/context', 'agent.key') });
    });
});
