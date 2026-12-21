import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { projectPath } from '@/projectPath';

// Exercise both actual entries once builds are authorized by the owner.
describe('setup routing without service onboarding', () => {
  for (const entry of ['bin/bellox.mjs', 'dist/index.mjs']) {
    it.each([
      ['--legacy'], ['--legacy=true'], ['--legacy', '--independent'],
      ['--server', 'https://server.invalid'], ['--server=https://server.invalid'], ['--server'],
      ['--link-account'], ['--link-account=true'],
      ['--recovery-file', 'recovery.json'], ['--recovery-file=recovery.json'],
      ['google-workspace', '--server', 'https://server.invalid', '--help'],
    ])(`${entry} rejects retired setup %j and preserves private state`, (...flags) => {
      const root = mkdtempSync(join(tmpdir(), 'setup-retired-'));
      const home = join(root, 'fresh-home');
      try {
        const saved = '{existing-private-state';
        writeFileSync(join(root, 'settings.json'), saved);
        for (const selectedHome of [root, home]) {
          const result = spawnSync(process.execPath, [join(projectPath(), entry), 'setup', ...flags], {
            encoding: 'utf8', timeout: 10_000,
            env: { ...process.env, BELLOX_HOME_DIR: selectedHome, HAPPYHERD_SERVER_URL: 'http://127.0.0.1:1' },
          });
          expect(result.error).toBeUndefined();
          expect(result.status, result.stderr).toBe(2);
          expect(result.stderr).toContain('have been retired');
          expect(result.stdout).toBe('');
          expect(result.stderr).not.toContain(saved);
        }
        expect(existsSync(home)).toBe(false);
        expect(readFileSync(join(root, 'settings.json'), 'utf8')).toBe(saved);
        expect(readdirSync(root)).toEqual(['settings.json']);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it.each([
      { args: ['setup', '--help'], expected: ['Google', 'OldBlue', 'cron'] },
      { args: ['setup', 'google-workspace', '--help'], expected: ['--credentials FILE', 'gwscli'] },
      { args: ['setup', 'github', '--help'], expected: ['github', 'gh'] },
      { args: ['setup', 'ticktick', '--help'], expected: ['ticktick'] },
    ])(`${entry} retains $args`, ({ args, expected }) => {
      const home = mkdtempSync(join(tmpdir(), 'setup-help-'));
      try {
        const result = spawnSync(process.execPath, [join(projectPath(), entry), ...args], {
          encoding: 'utf8', timeout: 10_000,
          env: { ...process.env, BELLOX_HOME_DIR: home, HAPPYHERD_SERVER_URL: 'http://127.0.0.1:1' },
        });
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
        for (const text of expected) expect(result.stdout).toContain(text);
        for (const text of ['setup --legacy', '--server URL', '--recovery-file', '--link-account', '3005']) {
          expect(result.stdout).not.toContain(text);
        }
      } finally { rmSync(home, { recursive: true, force: true }); }
    });
  }
});
