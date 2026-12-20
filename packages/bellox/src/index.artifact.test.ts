import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ARTIFACT_HELP } from './artifacts/index.js';

const require = createRequire(import.meta.url);
let root: string;

beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'bellox-artifact-route-'));
    await mkdir(path.join(root, 'empty-bin'));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

/** Runs `bellox artifact ...` from the source router, with no vercel on PATH. */
function artifact(...args: string[]) {
    return spawnSync(
        process.execPath,
        ['--import', pathToFileURL(require.resolve('tsx')).href, fileURLToPath(new URL('./index.ts', import.meta.url)), 'artifact', ...args],
        {
            // tsx reads the package's tsconfig paths from the working folder.
            cwd: fileURLToPath(new URL('..', import.meta.url)),
            encoding: 'utf8',
            env: {
                ...process.env,
                CI: '1',
                BELLOX_HOME_DIR: path.join(root, '.bellox'),
                HAPPYHERD_SERVER_URL: 'http://127.0.0.1:9',
                HOME: path.join(root, 'home'),
                PATH: path.join(root, 'empty-bin'),
            },
            timeout: 20_000,
        },
    );
}

describe('bellox artifact', () => {
    it('reaches the artifact commands through the router', async () => {
        const help = artifact('--help');
        expect(help.status, help.stderr).toBe(0);
        expect(help.stdout.trim()).toBe(ARTIFACT_HELP);

        const list = artifact('list', '--json');
        expect(list.status).toBe(0);
        expect(JSON.parse(list.stdout)).toEqual({ artifacts: [] });

        await writeFile(path.join(root, 'page.html'), '<h1>Page</h1>');
        const publish = artifact('publish', path.join(root, 'page.html'), '--json');
        expect(publish.status).toBe(1);
        expect(JSON.parse(publish.stdout)).toMatchObject({ code: 'missing' });

        expect(artifact('nothing').status).toBe(2);
    }, 60_000);
});
