import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import tweetnacl from 'tweetnacl';
import { encodeBase64, getRandomBytes, libsodiumEncryptForPublicKey } from './encryption';
import { readCredentials, writeCredentials } from './credentials';
import type { Config } from './config';

// Mock axios
vi.mock('axios', () => {
    const fn = vi.fn();
    return {
        default: { post: fn },
        AxiosError: class AxiosError extends Error {
            constructor(message: string) {
                super(message);
                this.name = 'AxiosError';
            }
        },
    };
});

// Mock qrcode-terminal
vi.mock('qrcode-terminal', () => ({
    default: {
        generate: vi.fn((_data: string, _opts: unknown, cb: (code: string) => void) => {
            cb('[QR CODE]');
        }),
    },
}));

// Mock chalk to pass-through
vi.mock('chalk', () => ({
    default: {
        bold: (s: string) => s,
        dim: (s: string) => s,
        green: (s: string) => s,
        yellow: (s: string) => s,
    },
}));

import axios from 'axios';
import qrcode from 'qrcode-terminal';
import { authLogin, authLogout, authStatus } from './auth';

const mockedAxiosPost = vi.mocked(axios.post);

function makeTestConfig(): Config {
    const homeDir = mkdtempSync(join(tmpdir(), 'happyherd-control-agent-auth-test-'));
    return {
        serverUrl: 'https://test-server.example.com',
        homeDir,
        credentialPath: join(homeDir, 'agent.key'),
    };
}

describe('auth', () => {
    let config: Config;
    let consoleSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        config = makeTestConfig();
        consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        mockedAxiosPost.mockReset();
        vi.mocked(qrcode.generate).mockClear();
    });

    afterEach(() => {
        rmSync(config.homeDir, { recursive: true, force: true });
        consoleSpy.mockRestore();
    });

    describe('authLogin', () => {
        it('completes the auth flow on first poll response', async () => {
            // The auth flow makes two POST calls:
            // 1. Initial request to register the public key
            // 2. Poll that returns authorized state

            const accountSecret = getRandomBytes(32);

            // We need to intercept the publicKey from the first call
            // to encrypt the secret with it for the response
            let capturedPublicKey: Uint8Array | null = null;

            mockedAxiosPost.mockImplementation(async (_url: string, data?: unknown) => {
                const body = data as { publicKey: string };
                if (!capturedPublicKey) {
                    // First call - initial request
                    capturedPublicKey = new Uint8Array(Buffer.from(body.publicKey, 'base64'));
                    return { data: { state: 'pending' } };
                }

                // Second call - poll returns authorized
                // Encrypt the account secret using the ephemeral public key
                const encryptedSecret = libsodiumEncryptForPublicKey(accountSecret, capturedPublicKey);

                return {
                    data: {
                        state: 'authorized',
                        token: 'test-jwt-token',
                        response: encodeBase64(encryptedSecret),
                    },
                };
            });

            await authLogin(config);

            // Verify credentials were saved
            const creds = readCredentials(config);
            expect(creds).not.toBeNull();
            expect(creds!.token).toBe('test-jwt-token');
            expect(creds!.secret).toEqual(accountSecret);

            // Verify axios was called with correct URL
            expect(mockedAxiosPost).toHaveBeenCalledWith(
                'https://test-server.example.com/v1/auth/account/request',
                expect.objectContaining({ publicKey: expect.any(String) }),
                { headers: { 'X-Happy-Client': 'cli-control-plane/0.1.0' }, timeout: 15_000 },
            );
        });

        it('polls multiple times before success', async () => {
            const accountSecret = getRandomBytes(32);
            let capturedPublicKey: Uint8Array | null = null;
            let callCount = 0;

            mockedAxiosPost.mockImplementation(async (_url: string, data?: unknown) => {
                callCount++;
                const body = data as { publicKey: string };

                if (callCount === 1) {
                    // Initial request
                    capturedPublicKey = new Uint8Array(Buffer.from(body.publicKey, 'base64'));
                    return { data: { state: 'pending' } };
                }

                if (callCount <= 3) {
                    // Polls 2 and 3 return pending
                    return { data: { state: 'pending' } };
                }

                // Poll 4 returns authorized
                const encryptedSecret = libsodiumEncryptForPublicKey(accountSecret, capturedPublicKey!);
                return {
                    data: {
                        state: 'authorized',
                        token: 'multi-poll-token',
                        response: encodeBase64(encryptedSecret),
                    },
                };
            });

            await authLogin(config);

            const creds = readCredentials(config);
            expect(creds).not.toBeNull();
            expect(creds!.token).toBe('multi-poll-token');
            expect(creds!.secret).toEqual(accountSecret);
            expect(callCount).toBe(4); // 1 initial + 3 polls
        });

        it('throws when initial request fails', async () => {
            const { AxiosError } = await import('axios');
            mockedAxiosPost.mockRejectedValueOnce(new AxiosError('Network Error'));

            await expect(authLogin(config)).rejects.toThrow('Failed to initiate authentication. Check the server and try again.');
        });

        it('throws when polling fails', async () => {
            const { AxiosError } = await import('axios');

            let callCount = 0;
            mockedAxiosPost.mockImplementation(async () => {
                callCount++;
                if (callCount === 1) {
                    return { data: { state: 'pending' } };
                }
                throw new AxiosError('Connection refused');
            });

            await expect(authLogin(config)).rejects.toThrow('Authentication polling failed. Check the server and try again.');
        });

        it('throws when decryption fails (wrong key)', async () => {
            // Encrypt with a different public key so decryption fails
            const wrongKeyPair = tweetnacl.box.keyPair();
            const accountSecret = getRandomBytes(32);
            const encryptedWithWrongKey = libsodiumEncryptForPublicKey(accountSecret, wrongKeyPair.publicKey);

            let callCount = 0;
            mockedAxiosPost.mockImplementation(async () => {
                callCount++;
                if (callCount === 1) {
                    return { data: { state: 'pending' } };
                }
                return {
                    data: {
                        state: 'authorized',
                        token: 'bad-token',
                        response: encodeBase64(encryptedWithWrongKey),
                    },
                };
            });

            await expect(authLogin(config)).rejects.toThrow('Failed to decrypt auth response');
        });

        it('sends publicKey as base64 in request body', async () => {
            const accountSecret = getRandomBytes(32);

            mockedAxiosPost.mockImplementation(async (_url: string, data?: unknown) => {
                const body = data as { publicKey: string };

                // Verify publicKey is valid base64
                const decoded = Buffer.from(body.publicKey, 'base64');
                expect(decoded.length).toBe(32); // NaCl public key is 32 bytes

                // Return authorized immediately
                const pubKey = new Uint8Array(decoded);
                const encryptedSecret = libsodiumEncryptForPublicKey(accountSecret, pubKey);
                return {
                    data: {
                        state: 'authorized',
                        token: 'token',
                        response: encodeBase64(encryptedSecret),
                    },
                };
            });

            // First call is initial, which returns pending above... but our mock
            // always returns authorized. Let me fix the mock.
            let callCount = 0;
            mockedAxiosPost.mockImplementation(async (_url: string, data?: unknown) => {
                callCount++;
                const body = data as { publicKey: string };

                // Verify publicKey is valid base64 and 32 bytes
                const decoded = Buffer.from(body.publicKey, 'base64');
                expect(decoded.length).toBe(32);

                if (callCount === 1) {
                    return { data: { state: 'pending' } };
                }

                const pubKey = new Uint8Array(decoded);
                const encryptedSecret = libsodiumEncryptForPublicKey(accountSecret, pubKey);
                return {
                    data: {
                        state: 'authorized',
                        token: 'token',
                        response: encodeBase64(encryptedSecret),
                    },
                };
            });

            await authLogin(config);
        });
    });

    describe('terminal login presentation and validation', () => {
        it.each([undefined, 'custom-cli machine auth approve'])('prints a terminal approval command with override %s', async (approveCommand) => {
            mockedAxiosPost.mockImplementation(async (_url, body) => ({ data: {
                state: 'authorized', token: 'synthetic-token',
                response: encodeBase64(libsodiumEncryptForPublicKey(
                    new Uint8Array(32).fill(7), new Uint8Array(Buffer.from((body as { publicKey: string }).publicKey, 'base64')),
                )),
            } }));
            await authLogin(config, { approveCommand });
            const lines = consoleSpy.mock.calls.flat().map(String);
            const { publicKey } = mockedAxiosPost.mock.calls[0][1] as { publicKey: string };
            const approvalLine = `  ${approveCommand ?? 'bellox machine auth approve'} '${publicKey}'`;
            expect(lines).toContain(approvalLine);
            // The request key is random Base64 and can legitimately contain QR.
            // Check instructions separately while preserving the exact command/key.
            const instructions = lines.filter((line) => line !== approvalLine).join('\n');
            expect(instructions).toContain(config.serverUrl);
            expect(instructions).toContain('account-wide control');
            expect(instructions).not.toContain('HappyHerd app');
            expect(instructions).not.toContain('QR');
            expect(qrcode.generate).not.toHaveBeenCalled();
        });

        it.each([31, 33])('rejects a decrypted secret of %i bytes', async (length) => {
            mockedAxiosPost.mockImplementation(async (_url, body) => ({ data: {
                state: 'authorized', token: 'synthetic-token',
                response: encodeBase64(libsodiumEncryptForPublicKey(
                    new Uint8Array(length), new Uint8Array(Buffer.from((body as { publicKey: string }).publicKey, 'base64')),
                )),
            } }));
            await expect(authLogin(config)).rejects.toThrow('Failed to decrypt auth response');
            expect(readCredentials(config)).toBeNull();
        });

        it('expires local waiting after two minutes without writing credentials', async () => {
            vi.useFakeTimers();
            try {
                mockedAxiosPost.mockResolvedValue({ data: { state: 'requested' } });
                const rejected = expect(authLogin(config)).rejects.toThrow('Authentication timed out');
                await vi.advanceTimersByTimeAsync(121_000);
                await rejected;
                expect(readCredentials(config)).toBeNull();
                expect(mockedAxiosPost.mock.calls.every(([, , options]) =>
                    options?.timeout && options.timeout <= 15_000,
                )).toBe(true);
            } finally {
                vi.useRealTimers();
            }
        });
    });

    describe('authLogout', () => {
        it('clears stored credentials', async () => {
            // First write some credentials
            writeCredentials(config, 'some-token', getRandomBytes(32));
            expect(existsSync(config.credentialPath)).toBe(true);

            await authLogout(config);

            expect(existsSync(config.credentialPath)).toBe(false);
        });

        it('does not throw when no credentials exist', async () => {
            await expect(authLogout(config)).resolves.toBeUndefined();
        });

        it('prints logout message', async () => {
            await authLogout(config);
            const calls = consoleSpy.mock.calls.map(c => String(c[0]));
            expect(calls).toContain('## Authentication');
            expect(calls).toContain('- Status: Logged out');
            expect(calls).toContain('- Credentials: Cleared');
        });
    });

    describe('authStatus', () => {
        it('shows authenticated status when credentials exist', async () => {
            writeCredentials(config, 'test-token', getRandomBytes(32));

            await authStatus(config);

            const calls = consoleSpy.mock.calls.map(c => String(c[0]));
            expect(calls).toContain('## Authentication');
            expect(calls).toContain('- Status: Authenticated');
        });

        it('shows not authenticated when no credentials', async () => {
            await authStatus(config);

            const calls = consoleSpy.mock.calls.map(c => String(c[0]));
            expect(calls).toContain('## Authentication');
            expect(calls).toContain('- Status: Not authenticated');
            expect(calls).toContain('- Action: Run `happyherd-control-agent auth login` to authenticate.');
        });

        it('allows a supported caller to name its public login command', async () => {
            await authStatus(config, { loginCommand: 'happyherd machine auth login' });

            const calls = consoleSpy.mock.calls.map(c => String(c[0]));
            expect(calls).toContain('- Action: Run `happyherd machine auth login` to authenticate.');
            expect(calls.join('\n')).not.toContain('happyherd-control-agent auth login');
        });

        it('shows public key when authenticated', async () => {
            const secret = getRandomBytes(32);
            writeCredentials(config, 'test-token', secret);

            await authStatus(config);

            // Should include a call with the public key
            const calls = consoleSpy.mock.calls.map(c => String(c[0]));
            const pubKeyCall = calls.find(c => c.includes('- Public Key: `'));
            expect(pubKeyCall).toBeDefined();
        });
    });
});
