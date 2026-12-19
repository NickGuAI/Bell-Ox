import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import tweetnacl from 'tweetnacl';
import axios from 'axios';
import { setupIdentity } from './identity';
vi.mock('axios', () => ({ default: { post: vi.fn() } }));
const homes: string[] = [];
async function home() { const dir = await mkdtemp(join(tmpdir(), 'terminal-identity-')); homes.push(dir); return dir; }
async function json(dir: string, name: string) { return JSON.parse(await readFile(join(dir, name), 'utf8')); }
afterEach(async () => { vi.resetAllMocks(); await Promise.all(homes.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
function server() {
    vi.mocked(axios.post).mockImplementation(async (_url, data) => {
        const body = data as { challenge: string; signature: string; publicKey: string };
        expect(tweetnacl.sign.detached.verify(Buffer.from(body.challenge, 'base64'), Buffer.from(body.signature, 'base64'), Buffer.from(body.publicKey, 'base64'))).toBe(true);
        return { data: { success: true, token: `fixture-${body.publicKey}` } };
    });
}
describe('terminal account identity', () => {
    it('does not expose malformed stored identity content through an error cause', async () => {
        const dir = await home();
        await writeFile(join(dir, 'agent.key'), 'private-fixture-not-json');
        const error = await setupIdentity({ homeDir: dir, serverUrl: 'http://127.0.0.1:3005' }).catch(error => error);
        expect(error).toBeInstanceOf(Error);
        expect(error).toMatchObject({ message: 'Stored identity is unreadable; restore it before continuing.' });
        expect(error).not.toHaveProperty('cause');
        expect(axios.post).not.toHaveBeenCalled();
    });
    it('creates a recoverable account, restores it on a second machine, and preserves machine keys on retry', async () => {
        server(); const first = await home(); const second = await home();
        const result = await setupIdentity({ homeDir: first, serverUrl: 'http://127.0.0.1:3005/' });
        const original = await json(first, 'access.key');
        await setupIdentity({ homeDir: first, serverUrl: result.serverUrl });
        expect(await json(first, 'access.key')).toEqual(original);
        await setupIdentity({ homeDir: second, serverUrl: result.serverUrl, recoveryFile: result.recoveryFile });
        expect(await json(first, 'agent.key')).toEqual(await json(second, 'agent.key'));
        const other = await json(second, 'access.key');
        expect(other.encryption.publicKey).toBe(original.encryption.publicKey);
        expect(other.encryption.machineKey).not.toBe(original.encryption.machineKey);
        expect((await json(first, 'settings.json')).serverUrl).toBe(result.serverUrl);
        if (process.platform !== 'win32') for (const name of ['account-recovery.json', 'agent.key', 'access.key']) {
            expect((await stat(join(first, name))).mode & 0o777).toBe(0o600);
        }
    });
    it('refreshes expired tokens without rotating machine keys', async () => {
        const dir = await home(); server();
        const options = { homeDir: dir, serverUrl: 'http://127.0.0.1:3005' };
        await setupIdentity(options);
        const before = await json(dir, 'access.key');
        vi.mocked(axios.post).mockResolvedValue({ data: { success: true, token: 'renewed-fixture-token' } });
        await setupIdentity(options);
        expect(await json(dir, 'access.key')).toEqual({ ...before, token: 'renewed-fixture-token' });
        expect((await json(dir, 'agent.key')).token).toBe('renewed-fixture-token');
    });
    it('preserves a machine ID written while enrollment was in flight', async () => {
        const dir = await home();
        vi.mocked(axios.post).mockImplementation(async () => {
            await writeFile(join(dir, 'settings.json'), JSON.stringify({ machineId: 'concurrent-machine', otherSetting: true }));
            return { data: { success: true, token: 'fixture-token' } };
        });
        await setupIdentity({ homeDir: dir, serverUrl: 'http://127.0.0.1:3005' });
        expect(await json(dir, 'settings.json')).toMatchObject({ machineId: 'concurrent-machine', otherSetting: true });
    });
    it.each([undefined, '', 'invalid', Buffer.alloc(31).toString('base64')])('refuses a malformed existing machine key before authentication: %s', async machineKey => {
        server(); const dir = await home(); const options = { homeDir: dir, serverUrl: 'http://127.0.0.1:3005' };
        await setupIdentity(options);
        const access = await json(dir, 'access.key'); access.encryption.machineKey = machineKey;
        await writeFile(join(dir, 'access.key'), JSON.stringify(access));
        const before = await readFile(join(dir, 'access.key'), 'utf8');
        vi.mocked(axios.post).mockClear();
        await expect(setupIdentity(options)).rejects.toThrow('Invalid account recovery secret');
        expect(axios.post).not.toHaveBeenCalled();
        expect(await readFile(join(dir, 'access.key'), 'utf8')).toBe(before);
    });
    it('completes interrupted account linking from the retained owner key', async () => {
        server(); const dir = await home(); const secret = Buffer.alloc(32, 7).toString('base64');
        await writeFile(join(dir, 'agent.key'), JSON.stringify({ token: 'fixture-token', secret }));
        await setupIdentity({ homeDir: dir, serverUrl: 'http://127.0.0.1:3005' });
        expect((await json(dir, 'account-recovery.json')).secret).toBe(secret);
        expect((await json(dir, 'access.key')).encryption.machineKey).toHaveLength(44);
    });
    it('retains identity after enrollment failure and retries with the same account', async () => {
        const dir = await home(); vi.mocked(axios.post).mockRejectedValue(new Error('private request payload'));
        await expect(setupIdentity({ homeDir: dir, serverUrl: 'http://127.0.0.1:3005' })).rejects.toThrow('Account authentication failed');
        const recovery = await json(dir, 'account-recovery.json'); server();
        await setupIdentity({ homeDir: dir, serverUrl: recovery.serverUrl });
        expect((await json(dir, 'agent.key')).secret).toBe(recovery.secret);
    });
    it('refuses wrong-server or wrong-account recovery without changing credentials', async () => {
        server(); const first = await home(); const second = await home();
        const opts = { homeDir: first, serverUrl: 'http://127.0.0.1:3005' };
        await setupIdentity(opts); const before = await json(first, 'agent.key');
        const other = await setupIdentity({ ...opts, homeDir: second });
        await expect(setupIdentity({ ...opts, recoveryFile: other.recoveryFile })).rejects.toThrow('another account');
        await expect(setupIdentity({ ...opts, serverUrl: 'http://127.0.0.1:3006' })).rejects.toThrow('another server');
        expect(await json(first, 'agent.key')).toEqual(before);
    });
    it('does not replace an existing ordinary machine login with a new account', async () => {
        const dir = await home(); await writeFile(join(dir, 'access.key'), JSON.stringify({ token: 'fixture', encryption: {} }));
        await expect(setupIdentity({ homeDir: dir, serverUrl: 'http://127.0.0.1:3005' })).rejects.toThrow('Link account control');
        expect(axios.post).not.toHaveBeenCalled();
    });
});
