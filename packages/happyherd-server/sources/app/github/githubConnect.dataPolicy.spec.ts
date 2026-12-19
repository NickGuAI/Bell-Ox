import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    currentAccount: vi.fn(), otherAccount: vi.fn(), upsert: vi.fn(), update: vi.fn(),
    upload: vi.fn(), emit: vi.fn(), fetch: vi.fn<typeof fetch>(),
}));
vi.mock('@/storage/db', () => ({ db: {
    account: { findFirstOrThrow: mocks.currentAccount, findFirst: mocks.otherAccount },
    $transaction: async (run: (tx: unknown) => Promise<void>) => run({
        githubUser: { upsert: mocks.upsert }, account: { update: mocks.update },
    }),
} }));
vi.mock('@/modules/encrypt', () => ({ encryptString: () => 'encrypted-synthetic-token' }));
vi.mock('@/storage/uploadImage', () => ({ uploadImage: mocks.upload }));
vi.mock('@/storage/seq', () => ({ allocateUserSeq: async () => 1 }));
vi.mock('@/app/events/eventRouter', () => ({
    buildUpdateAccountUpdate: vi.fn(), eventRouter: { emitUpdate: mocks.emit },
}));
vi.mock('@/utils/randomKeyNaked', () => ({ randomKeyNaked: () => 'synthetic-key' }));
vi.mock('./githubDisconnect', () => ({ githubDisconnect: vi.fn() }));

describe('explicit GitHub avatar download', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        vi.stubGlobal('fetch', mocks.fetch);
        mocks.fetch.mockRejectedValue(new Error('Unexpected outbound request'));
        mocks.currentAccount.mockResolvedValue({ githubUserId: null });
        mocks.otherAccount.mockResolvedValue(null);
        mocks.upload.mockResolvedValue({ path: 'synthetic-avatar' });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('does not fetch or upload an avatar when the connection owner is imported', async () => {
        await import('./githubConnect');
        expect(mocks.fetch).not.toHaveBeenCalled();
        expect(mocks.upload).not.toHaveBeenCalled();
    });

    it('downloads the selected profile avatar only during the requested account connection', async () => {
        const { githubConnect } = await import('./githubConnect');
        const profile = { id: 12345, login: 'synthetic-developer', name: 'Example Developer',
            avatar_url: 'https://avatars.example/synthetic-avatar' };
        mocks.fetch.mockResolvedValue(new Response('synthetic-image'));
        await githubConnect({ uid: 'synthetic-user' } as never, profile as never, 'synthetic-token');
        expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith(profile.avatar_url);
        expect(mocks.upload).toHaveBeenCalledExactlyOnceWith(
            'synthetic-user', 'avatars', 'github', profile.avatar_url, Buffer.from('synthetic-image'),
        );
        expect(mocks.upsert).toHaveBeenCalledOnce();
    });
});
