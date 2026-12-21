import { spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BACKUP_HELP } from './backup/command.js';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
let root: string;

beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'bellox-backup-route-'));
    await mkdir(path.join(root, 'empty-bin'));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

/**
 * Runs `bellox backup ...` as an installed bellox does: the public launcher
 * starts the built router, which global setup builds. No source loader, and
 * no gwscli on PATH.
 */
function backup(...args: string[]) {
    return spawnSync(process.execPath, [path.join(packageRoot, 'bin/bellox.mjs'), 'backup', ...args], {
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

describe('bellox backup', () => {
    it('reaches the backup commands through the launcher and the router', async () => {
        const help = backup('--help');
        expect(help.error).toBeUndefined();
        expect(help.status, help.stderr).toBe(0);
        expect(help.stdout.trim()).toBe(BACKUP_HELP);
        expect(help.stdout).toContain('bellox backup archive <path>... [--project PROJECT_ID] [--json]');
        expect(help.stdout).toContain('bellox backup store github --repository OWNER/REPO --credential NAME [--json]');

        const status = backup('status', '--json');
        expect(status.status, status.stderr).toBe(0);
        expect(JSON.parse(status.stdout)).toEqual({ pending: 0 });

        // No Google account is saved yet: nothing is captured, and the message says what to run.
        const now = backup('now', '--json');
        expect(now.status, now.stderr).toBe(1);
        expect(JSON.parse(now.stdout)).toMatchObject({ code: 'setup-required' });
        expect(JSON.parse(now.stdout).error).toContain('bellox drive ensure --account EMAIL');
        const archiveFile = path.join(root, 'finished.txt');
        await writeFile(archiveFile, 'Finished work.');
        const archive = backup('archive', archiveFile, '--project', 'project-one', '--json');
        expect(archive.status, archive.stderr).toBe(1);
        expect(JSON.parse(archive.stdout)).toMatchObject({ code: 'setup-required' });
        expect(backup('archive', '--json').status).toBe(2);
        await expect(access(path.join(root, '.bellox', 'backup'))).rejects.toMatchObject({ code: 'ENOENT' });

        // A damaged saved selection is named, with its fix; status stays offline.
        await mkdir(path.join(root, '.bellox', 'google'), { recursive: true });
        await writeFile(path.join(root, '.bellox', 'google', 'drive-folder.json'), '{');
        const damaged = backup('list', '--json');
        expect(damaged.status, damaged.stderr).toBe(1);
        expect(JSON.parse(damaged.stdout)).toMatchObject({ code: 'selection-damaged' });
        expect(JSON.parse(damaged.stdout).error).toContain('drive-folder.json');
        expect(backup('status', '--json').status).toBe(0);

        expect(backup('nothing').status).toBe(2);
        await expect(access(path.join(root, 'home', '.claude.json'))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(access(path.join(root, '.bellox', 'logs'))).rejects.toMatchObject({ code: 'ENOENT' });
    }, 90_000);
});
