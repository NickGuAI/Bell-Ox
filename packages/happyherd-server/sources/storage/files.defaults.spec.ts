import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    client: vi.fn(), bucketExists: vi.fn(), mkdir: vi.fn(),
}));
vi.mock('minio', () => ({
    Client: vi.fn(function (config) {
        mocks.client(config);
        return { bucketExists: mocks.bucketExists };
    }),
}));
// No files or network are touched. DATA_DIR is a synthetic temporary location.
vi.mock('fs', () => ({ mkdirSync: mocks.mkdir }));

describe('file storage destination', () => {
    const dataDir = path.join('synthetic-tmp', 'server-data');

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        vi.stubEnv('DATA_DIR', dataDir);
        for (const name of ['S3_HOST', 'S3_PORT', 'S3_USE_SSL', 'S3_REGION', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_BUCKET', 'S3_PUBLIC_URL']) {
            vi.stubEnv(name, undefined);
        }
        mocks.bucketExists.mockResolvedValue(true);
    });
    afterEach(() => vi.unstubAllEnvs());

    it('uses local files without constructing or probing MinIO by default', async () => {
        const files = await import('./files');
        await files.loadFiles();
        expect(files.isLocalStorage()).toBe(true);
        expect(files.getLocalFilesDir()).toBe(path.join(dataDir, 'files'));
        expect(mocks.mkdir).toHaveBeenCalledWith(path.join(dataDir, 'files'), { recursive: true });
        expect(mocks.client).not.toHaveBeenCalled();
        expect(mocks.bucketExists).not.toHaveBeenCalled();
    });

    it('probes only the explicitly configured S3 destination and bucket', async () => {
        vi.stubEnv('S3_HOST', 'storage.example');
        vi.stubEnv('S3_ACCESS_KEY', 'synthetic-access');
        vi.stubEnv('S3_SECRET_KEY', 'synthetic-secret');
        vi.stubEnv('S3_BUCKET', 'chosen-bucket');
        vi.stubEnv('S3_PUBLIC_URL', 'https://storage.example/chosen-bucket');
        const files = await import('./files');
        await files.loadFiles();
        expect(files.isLocalStorage()).toBe(false);
        expect(mocks.client).toHaveBeenCalledWith(expect.objectContaining({
            endPoint: 'storage.example', accessKey: 'synthetic-access', secretKey: 'synthetic-secret', useSSL: true,
        }));
        expect(mocks.bucketExists).toHaveBeenCalledTimes(1);
        expect(mocks.bucketExists).toHaveBeenCalledWith('chosen-bucket');
        expect(mocks.mkdir).not.toHaveBeenCalled();
    });
});
