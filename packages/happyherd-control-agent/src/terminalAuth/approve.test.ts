import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import axios from 'axios';
import { authApprove } from './approve';
import { readCredentials } from '../credentials';
import { decodeBase64, decryptBoxBundle, deriveContentKeyPair, encodeBase64 } from '../encryption';
import type { Config } from '../config';

vi.mock('axios', () => ({ default: { post: vi.fn(), get: vi.fn() } }));
vi.mock('../credentials', () => ({ readCredentials: vi.fn() }));

const config: Config = { serverUrl: 'http://server.example', homeDir: '/synthetic', credentialPath: '/synthetic/agent.key' };
const accountSecret = new Uint8Array(32).fill(7);
const requester = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(11));
const publicKey = encodeBase64(requester.publicKey);
const post = vi.mocked(axios.post);
const get = vi.mocked(axios.get);

describe('terminal account approval', () => {
    let log: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.resetAllMocks();
        log = vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.mocked(readCredentials).mockReturnValue({
            token: 'existing-account-token', secret: accountSecret,
            contentKeyPair: deriveContentKeyPair(accountSecret),
        });
        get.mockResolvedValue({ data: { id: 'account-a' } });
        post.mockImplementation(async (url, body) => {
            if (url === `${config.serverUrl}/v1/auth`) {
                const { challenge, signature, publicKey: signer } = body as { challenge: string; signature: string; publicKey: string };
                expect(tweetnacl.sign.detached.verify(
                    decodeBase64(challenge), decodeBase64(signature), decodeBase64(signer),
                )).toBe(true);
                return { data: { token: 'verified-account-token' } };
            }
            return { data: { success: true } };
        });
    });

    afterEach(() => log.mockRestore());

    it('transfers the account secret with the existing encrypted response contract', async () => {
        await authApprove(config, publicKey);
        const approval = post.mock.calls.find(([url]) => url.endsWith('/account/response'))!;
        const body = approval[1] as { publicKey: string; response: string };
        expect(body.publicKey).toBe(publicKey);
        expect(decryptBoxBundle(decodeBase64(body.response), requester.secretKey)).toEqual(accountSecret);
        expect(approval[2]).toEqual({
            headers: { 'X-Happy-Client': 'cli-control-plane/0.1.0', Authorization: 'Bearer existing-account-token' },
            timeout: 15_000,
        });
        expect(get.mock.calls.map(([, options]) => options?.headers?.Authorization)).toEqual([
            'Bearer existing-account-token', 'Bearer verified-account-token',
        ]);
        expect(log.mock.calls.flat().join('\n')).not.toContain(encodeBase64(accountSecret));
    });

    it('refuses a stored secret for a different authenticated account', async () => {
        get.mockResolvedValueOnce({ data: { id: 'account-a' } }).mockResolvedValueOnce({ data: { id: 'account-b' } });
        await expect(authApprove(config, publicKey)).rejects.toThrow('Account approval failed');
        expect(post.mock.calls.some(([url]) => url.endsWith('/account/response'))).toBe(false);
    });

    it.each([null, { token: 'machine-token', secret: new Uint8Array(31), contentKeyPair: requester }])(
        'requires valid account-control credentials, never ordinary machine credentials (%j)', async (credentials) => {
            vi.mocked(readCredentials).mockReturnValue(credentials);
            await expect(authApprove(config, publicKey)).rejects.toThrow('Account control is not linked');
            expect(post).not.toHaveBeenCalled();
        },
    );

    it.each(['', publicKey.slice(0, -1), ` ${publicKey}`, `${publicKey}!`, 'happyherd:///account?request', encodeBase64(new Uint8Array(31))])(
        'refuses malformed public key %s', async (value) => {
            await expect(authApprove(config, value)).rejects.toThrow('complete base64 public key');
            expect(post).not.toHaveBeenCalled();
        },
    );

    it('refuses unavailable or invalid authenticated profiles', async () => {
        get.mockResolvedValue({ data: { id: null } });
        await expect(authApprove(config, publicKey)).rejects.toThrow('Account approval failed');
        expect(post.mock.calls.some(([url]) => url.endsWith('/account/response'))).toBe(false);
    });

    it('preserves server refusal of a missing request without leaking transport details', async () => {
        post.mockResolvedValueOnce({ data: { token: 'verified-account-token' } })
            .mockRejectedValueOnce(new Error('404: private bearer token and request body'));
        await expect(authApprove(config, publicKey)).rejects.toThrow(
            'Account approval failed. Check the server, account identity, and pending public key.',
        );
        expect(log).not.toHaveBeenCalled();
    });

    it('does not claim success without a server acknowledgement', async () => {
        post.mockResolvedValueOnce({ data: { token: 'verified-account-token' } })
            .mockResolvedValueOnce({ data: { success: false } });
        await expect(authApprove(config, publicKey)).rejects.toThrow('Account approval failed');
        expect(log).not.toHaveBeenCalled();
    });
});
