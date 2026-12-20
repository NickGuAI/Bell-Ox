import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { handleTerminalSetupCommand } from './command';
import { runFirstRun } from './firstRun';
vi.mock('@/commands/server', () => ({ handleServerCommand: vi.fn() }));
// The steps after the account have their own tests (firstRun.test.ts); here they only report.
vi.mock('./firstRun', () => ({ runFirstRun: vi.fn(async () => 0) }));
const homes: string[] = [];
async function home() { const dir = await mkdtemp(join(tmpdir(), 'terminal-setup-')); homes.push(dir); return dir; }
beforeEach(() => { vi.stubEnv('HAPPYHERD_SERVER_URL', undefined); vi.mocked(runFirstRun).mockClear(); });
afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(homes.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});
describe('terminal first-run command', () => {
    it('does not expose malformed home settings through an error cause', async () => {
        const homeDir = await home();
        await writeFile(join(homeDir, 'settings.json'), 'private-fixture-not-json');
        const identity = vi.fn(); const server = vi.fn();
        const error = await handleTerminalSetupCommand([], { homeDir, identity, server }).catch(error => error);
        expect(error).toBeInstanceOf(Error);
        expect(error).toMatchObject({ message: 'Cannot read home settings.' });
        expect(error).not.toHaveProperty('cause');
        expect(identity).not.toHaveBeenCalled(); expect(server).not.toHaveBeenCalled();
    });
    it('starts the bundled local server by default, then creates identity only after readiness', async () => {
        const homeDir = await home(); const order: string[] = [];
        const identity = vi.fn(async (opts) => { order.push('identity'); return { serverUrl: opts.serverUrl, recoveryFile: 'recovery.json' }; });
        const server = vi.fn(async (_args, started) => { order.push('server'); await started!('http://127.0.0.1:3005', new AbortController().signal); });
        await handleTerminalSetupCommand([], { homeDir, identity, server, ready: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true), output: vi.fn() });
        expect(order).toEqual(['server', 'identity']);
        expect(server.mock.calls[0][0]).toEqual(['--host', '127.0.0.1', '--port', '3005', '--no-persist']);
        expect(identity.mock.calls[0][0].serverUrl).toBe('http://127.0.0.1:3005');
    });
    it('uses saved endpoint and recovery path without starting a second server', async () => {
        const homeDir = await home(); await writeFile(join(homeDir, 'settings.json'), JSON.stringify({ serverUrl: 'https://server.example' }));
        const identity = vi.fn(async (opts) => ({ serverUrl: opts.serverUrl, recoveryFile: 'recovery.json' }));
        const server = vi.fn();
        await handleTerminalSetupCommand(['--recovery-file', 'backup.json'], { homeDir, identity, server, ready: async () => true, output: vi.fn() });
        expect(identity).toHaveBeenCalledWith({ homeDir, serverUrl: 'https://server.example', recoveryFile: 'backup.json' });
        expect(server).not.toHaveBeenCalled();
    });
    it.each([
        { args: [], expected: 'https://environment.example' },
        { args: ['--server', 'https://selected.example'], expected: 'https://selected.example' },
    ])('selects $expected from the environment or explicit option', async ({ args, expected }) => {
        vi.stubEnv('HAPPYHERD_SERVER_URL', 'https://environment.example');
        const homeDir = await home();
        const identity = vi.fn(async (opts) => ({ serverUrl: opts.serverUrl, recoveryFile: 'recovery.json' }));
        const ready = vi.fn(async () => true); const server = vi.fn();
        await handleTerminalSetupCommand(args, { homeDir, identity, ready, server, output: vi.fn() });
        expect(ready).toHaveBeenCalledWith(expected);
        expect(identity).toHaveBeenCalledWith({ homeDir, serverUrl: expected, recoveryFile: undefined });
        expect(server).not.toHaveBeenCalled();
    });
    it('refuses changing a saved server before probing or enrolling', async () => {
        const homeDir = await home();
        await writeFile(join(homeDir, 'settings.json'), JSON.stringify({ serverUrl: 'https://saved.example' }));
        const identity = vi.fn(); const ready = vi.fn(); const server = vi.fn();
        await expect(handleTerminalSetupCommand(['--server', 'https://other.example'], { homeDir, identity, ready, server })).rejects.toThrow('another server');
        expect(ready).not.toHaveBeenCalled(); expect(identity).not.toHaveBeenCalled(); expect(server).not.toHaveBeenCalled();
    });
    it('refuses unavailable remote server without creating identity or starting a local server', async () => {
        const identity = vi.fn(); const server = vi.fn();
        await expect(handleTerminalSetupCommand(['--server', 'https://server.example'], { homeDir: await home(), identity, server, ready: async () => false })).rejects.toThrow('Selected server is unavailable');
        expect(identity).not.toHaveBeenCalled(); expect(server).not.toHaveBeenCalled();
    });
    it('requests terminal approval on the selected server before installing machine credentials', async () => {
        const homeDir = await home(); const calls: string[] = [];
        const login = vi.fn(async () => { calls.push('approval'); });
        const identity = vi.fn(async (opts) => { calls.push('identity'); return { serverUrl: opts.serverUrl, recoveryFile: 'recovery.json' }; });
        await handleTerminalSetupCommand(['--server', 'https://server.example', '--link-account'], { homeDir, login, identity, ready: async () => true, output: vi.fn() });
        expect(calls).toEqual(['approval', 'identity']);
        expect(login).toHaveBeenCalledWith({ homeDir, serverUrl: 'https://server.example', credentialPath: join(homeDir, 'agent.key') }, { approveCommand: 'bellox machine auth approve' });
        await writeFile(join(homeDir, 'agent.key'), '{}');
        await expect(handleTerminalSetupCommand(['--link-account'], { homeDir, login })).rejects.toThrow('fresh home');
        expect(login).toHaveBeenCalledTimes(1);
    });
    it('finishes the first run in the same home once the account is ready, and exits with its status', async () => {
        const homeDir = await home(); const order: string[] = [];
        const identity = vi.fn(async (opts) => { order.push('identity'); return { serverUrl: opts.serverUrl, recoveryFile: 'recovery.json' }; });
        const output = vi.fn((line: string) => { order.push(line); });
        vi.mocked(runFirstRun).mockImplementationOnce(async (options) => { order.push('first run'); options.output('report'); return 2; });
        const ask = vi.fn(); const setExitCode = vi.fn();
        await handleTerminalSetupCommand([], { homeDir, identity, ready: async () => true, server: vi.fn(), output, interactive: true, ask, setExitCode });
        expect(order).toEqual(['identity', 'Account ready on http://127.0.0.1:3005',
            'Recovery file: recovery.json. Copy it to a safe private location; it grants full account access.', 'first run', 'report']);
        expect(runFirstRun).toHaveBeenCalledExactlyOnceWith({ homeDir, output, interactive: true, ask });
        expect(setExitCode).toHaveBeenCalledExactlyOnceWith(2);
    });
    it('starts no first run when the account step fails', async () => {
        const identity = vi.fn(async () => { throw new Error('Account authentication failed. Check the selected server and retry setup.'); });
        const setExitCode = vi.fn();
        await expect(handleTerminalSetupCommand([], { homeDir: await home(), identity, ready: async () => true, output: vi.fn(), setExitCode })).rejects.toThrow('Account authentication failed');
        expect(runFirstRun).not.toHaveBeenCalled();
        expect(setExitCode).not.toHaveBeenCalled();
    });
    it('help and invalid arguments have no server or identity side effects', async () => {
        const identity = vi.fn(); const server = vi.fn(); const output = vi.fn();
        await handleTerminalSetupCommand(['--help'], { identity, server, output });
        expect(output.mock.calls[0][0]).toContain('the Hub copied into that folder (bellox hub ensure)');
        await expect(handleTerminalSetupCommand(['--unknown'], { identity, server })).rejects.toThrow();
        await expect(handleTerminalSetupCommand(['--link-account', '--recovery-file', 'backup.json'], { identity, server })).rejects.toThrow('Choose --link-account or --recovery-file');
        expect(identity).not.toHaveBeenCalled(); expect(server).not.toHaveBeenCalled(); expect(runFirstRun).not.toHaveBeenCalled();
    });
});
