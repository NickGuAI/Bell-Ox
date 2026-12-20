import fastify from 'fastify';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Fastify } from '../types';

const mocks = vi.hoisted(() => ({ verifyState: vi.fn(), connect: vi.fn() }));
vi.mock('@/storage/db', () => ({ db: {} }));
vi.mock('@/modules/encrypt', () => ({ encryptString: vi.fn(), decryptString: vi.fn() }));
vi.mock('@/app/auth/auth', () => ({ auth: { verifyGithubToken: mocks.verifyState } }));
vi.mock('@/utils/log', () => ({ log: vi.fn(), debug: vi.fn() }));
vi.mock('@/app/events/eventRouter', () => ({ eventRouter: {} }));
vi.mock('@/app/github/githubConnect', () => ({ githubConnect: mocks.connect }));
vi.mock('@/app/github/githubDisconnect', () => ({ githubDisconnect: vi.fn() }));
vi.mock('@/context', () => ({ Context: { create: vi.fn() } }));

import { connectRoutes } from './connectRoutes';

describe('GitHub completion destination', () => {
    let app: Fastify;
    const fetchMock = vi.fn<typeof fetch>();

    beforeEach(async () => {
        vi.clearAllMocks();
        mocks.verifyState.mockResolvedValue({ userId: 'user-example' });
        vi.stubEnv('PUBLIC_URL', undefined);
        vi.stubEnv('PORT', undefined);
        vi.stubEnv('GITHUB_CLIENT_ID', 'synthetic-client');
        vi.stubEnv('GITHUB_CLIENT_SECRET', 'synthetic-secret');
        vi.stubGlobal('fetch', fetchMock);
        fetchMock.mockReset().mockRejectedValue(new Error('Unexpected fetch'));
        app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async () => {});
        connectRoutes(app);
        await app.ready();
    });
    afterEach(async () => {
        await app.close();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    function callback() {
        return app.inject({ method: 'GET', url: '/v1/connect/github/callback?code=synthetic-code&state=synthetic-state' });
    }
    function successfulProvider() {
        fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'synthetic-token' }));
        fetchMock.mockResolvedValueOnce(Response.json({ login: 'developer-example' }));
    }

    it.each(['invalid_state', 'server_config', 'provider_error', 'github_user_fetch_failed', 'server_error'])('keeps %s completion on loopback', async (error) => {
            if (error === 'invalid_state') mocks.verifyState.mockResolvedValue(null);
            if (error === 'server_config') vi.stubEnv('GITHUB_CLIENT_SECRET', undefined);
            if (error === 'provider_error') fetchMock.mockResolvedValueOnce(Response.json({ error }));
            if (error === 'github_user_fetch_failed') {
                fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'synthetic-token' }));
                fetchMock.mockResolvedValueOnce(Response.json({}, { status: 503 }));
            }
            const response = await callback();
            expect(response.statusCode).toBe(302);
            const location = new URL(response.headers.location!);
            expect(location.origin).toBe('http://127.0.0.1:3005');
            expect(location.searchParams.get('error')).toBe(error);
            if (error === 'invalid_state' || error === 'server_config') expect(fetchMock).not.toHaveBeenCalled();
        });

    it('keeps a successful explicit OAuth exchange on the local completion page', async () => {
        successfulProvider();
        const response = await callback();
        const location = new URL(response.headers.location!);
        expect(location.origin).toBe('http://127.0.0.1:3005');
        expect(location.searchParams.get('github')).toBe('connected');
        expect(location.searchParams.get('user')).toBe('developer-example');
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
            'https://github.com/login/oauth/access_token', 'https://api.github.com/user',
        ]);
        expect(mocks.connect).toHaveBeenCalledTimes(1);
    });

    it.each([true, false])('uses explicitly chosen PUBLIC_URL for success=%s', async (success) => {
        vi.stubEnv('PUBLIC_URL', 'https://chosen.example/completion');
        if (success) successfulProvider();
        else mocks.verifyState.mockResolvedValue(null);
        const response = await callback();
        const location = new URL(response.headers.location!);
        expect(location.origin).toBe('https://chosen.example');
        expect(location.pathname).toBe('/completion');
    });

    it('uses the selected local port without a public URL', async () => {
        vi.stubEnv('PORT', '43005');
        mocks.verifyState.mockResolvedValue(null);
        const response = await callback();
        expect(new URL(response.headers.location!).origin).toBe('http://127.0.0.1:43005');
    });
});
