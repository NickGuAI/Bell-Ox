import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    app: vi.fn(), webhooks: vi.fn(), on: vi.fn(), onAny: vi.fn(), onError: vi.fn(),
}));
vi.mock('octokit', () => ({ App: vi.fn(function (options) { mocks.app(options); }) }));
vi.mock('@octokit/webhooks', () => ({ Webhooks: vi.fn(function (options) {
    mocks.webhooks(options);
    return { on: mocks.on, onAny: mocks.onAny, onError: mocks.onError };
}) }));
vi.mock('@/utils/log', () => ({ log: vi.fn() }));

const settings = {
    GITHUB_APP_ID: '12345', GITHUB_PRIVATE_KEY: 'synthetic-private-key',
    GITHUB_CLIENT_ID: 'synthetic-client', GITHUB_CLIENT_SECRET: 'synthetic-secret',
    GITHUB_REDIRECT_URI: 'http://127.0.0.1:3005/v1/connect/github/callback',
    GITHUB_WEBHOOK_SECRET: 'synthetic-webhook-secret',
};

describe('GitHub service selection', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        for (const key of Object.keys(settings)) vi.stubEnv(key, undefined);
    });
    afterEach(() => vi.unstubAllEnvs());

    it('does not construct a GitHub client or webhook service by default', async () => {
        const github = await import('./github');
        await github.initGithub();
        expect(github.getApp()).toBeNull();
        expect(github.getWebhooks()).toBeNull();
        expect(mocks.app).not.toHaveBeenCalled();
        expect(mocks.webhooks).not.toHaveBeenCalled();
    });

    it.each(Object.keys(settings))('does not start with incomplete configuration missing %s', async (missing) => {
        for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value);
        vi.stubEnv(missing, undefined);
        const github = await import('./github');
        await github.initGithub();
        expect(mocks.app).not.toHaveBeenCalled();
        expect(mocks.webhooks).not.toHaveBeenCalled();
    });

    it('initializes the explicitly configured GitHub app and webhook service', async () => {
        for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value);
        const github = await import('./github');
        await github.initGithub();
        expect(mocks.app).toHaveBeenCalledExactlyOnceWith({
            appId: settings.GITHUB_APP_ID, privateKey: settings.GITHUB_PRIVATE_KEY,
            webhooks: { secret: settings.GITHUB_WEBHOOK_SECRET },
        });
        expect(mocks.webhooks).toHaveBeenCalledExactlyOnceWith({ secret: settings.GITHUB_WEBHOOK_SECRET });
        expect(github.getApp()).not.toBeNull();
        expect(github.getWebhooks()).not.toBeNull();
    });
});
