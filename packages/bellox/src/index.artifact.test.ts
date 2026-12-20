import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ARTIFACT_HELP } from './artifacts/index.js';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
let root: string;

beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'bellox-artifact-route-'));
    await mkdir(path.join(root, 'empty-bin'));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

/**
 * Runs `bellox artifact ...` as an installed bellox does: the public launcher
 * starts the built router, which global setup builds. No source loader, and
 * no vercel on PATH.
 */
function artifact(...args: string[]) {
    return spawnSync(process.execPath, [path.join(packageRoot, 'bin/bellox.mjs'), 'artifact', ...args], {
        cwd: packageRoot,
        encoding: 'utf8',
        env: {
            ...process.env,
            CI: '1',
            BELLOX_HOME_DIR: path.join(root, '.bellox'),
            HAPPYHERD_SERVER_URL: 'http://127.0.0.1:9',
            HAPPYHERD_VARIANT: 'stable',
            HOME: path.join(root, 'home'),
            USERPROFILE: path.join(root, 'home'),
            PATH: path.join(root, 'empty-bin'),
        },
        timeout: 20_000,
    });
}

describe('bellox artifact', () => {
    it('reaches the artifact commands through the launcher and the router', async () => {
        const help = artifact('--help');
        expect(help.error).toBeUndefined();
        expect(help.status, help.stderr).toBe(0);
        expect(help.stdout.trim()).toBe(ARTIFACT_HELP);

        const list = artifact('list', '--json');
        expect(list.status, list.stderr).toBe(0);
        expect(JSON.parse(list.stdout)).toEqual({ artifacts: [] });

        await writeFile(path.join(root, 'page.html'), '<h1>Page</h1>');
        const publish = artifact('publish', path.join(root, 'page.html'), '--json');
        expect(publish.status, publish.stderr).toBe(1);
        expect(JSON.parse(publish.stdout)).toMatchObject({ code: 'missing' });

        expect(artifact('nothing').status).toBe(2);
    }, 90_000);
});
