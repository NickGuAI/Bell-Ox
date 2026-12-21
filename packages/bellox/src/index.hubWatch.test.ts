import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { packageRoot } from './memory/jobs';
import { NATIVE_WATCH_HELP } from './native/watch.js';

let home: string | undefined;
afterEach(async () => { if (home) await rm(home, { recursive: true, force: true }); });

describe('bellox hub watch router', () => {
  it('shows watch help before authentication, Google, Python or provider startup', async () => {
    home = await mkdtemp(join(tmpdir(), 'bellox-hub-route-'));
    const result = spawnSync(process.execPath, [join(packageRoot(), 'bin', 'bellox.mjs'), 'hub', 'watch', '--help'], {
      encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, BELLOX_HOME_DIR: home, HOME: home, USERPROFILE: home, PATH: '', BELLOX_PYTHON: 'not-installed', HAPPYHERD_SERVER_URL: 'http://127.0.0.1:9' },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(NATIVE_WATCH_HELP.trim());
    expect(result.stderr).toBe('');
    expect(await readdir(home)).toEqual([]);
  }, 15_000); // Executes the built CLI entry point.
});
