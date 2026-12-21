import { spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { OLDBLUE_USAGE } from './commands/oldblue';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
let root: string;

beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'bellox-oldblue-route-'));
    await mkdir(path.join(root, 'empty-bin'));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

/**
 * Runs `bellox oldblue ...` as an installed bellox does: the public launcher
 * starts the built router, which global setup builds. No daemon runs.
 */
function oldblue(...args: string[]) {
    return spawnSync(process.execPath, [path.join(packageRoot, 'bin/bellox.mjs'), 'oldblue', ...args], {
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

describe('bellox oldblue', () => {
    it('reaches the oldblue command through the launcher and the router', async () => {
        const help = oldblue('--help');
        expect(help.error).toBeUndefined();
        expect(help.status, help.stderr).toBe(0);
        expect(help.stdout.trim()).toBe(OLDBLUE_USAGE);

        // With no daemon, ensure preserves the failure and only suggests native commands.
        const ensure = oldblue('ensure', '--json');
        expect(ensure.status, ensure.stderr).toBe(1);
        const failure = JSON.parse(ensure.stdout);
        expect(failure).toMatchObject({ code: 'failed' });
        expect(failure.error).toMatch(/no daemon running|daemon is not running/i);
        expect(failure.error).toContain('explicit HappyHerd runtime integration');
        expect(failure.error).toContain('bellox setup');
        expect(failure.error).toContain('bellox oldblue status --json');
        expect(failure.error).not.toContain('bellox daemon start');
        await expect(access(path.join(root, '.bellox', 'commanders'))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(access(path.join(root, '.bellox', 'native'))).rejects.toMatchObject({ code: 'ENOENT' });

        expect(oldblue('nothing').status).toBe(2);
    }, 90_000);
});
