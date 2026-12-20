import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { projectPath } from '@/projectPath';

describe('built terminal command routing', () => {
    it.each([
        { args: ['setup', '--help'], expected: ['--server URL', '--recovery-file FILE', '--link-account', 'setup google-workspace', 'setup --all', '--tracker'] },
        { args: ['setup', 'google-workspace', '--help'], expected: ['--credentials FILE', 'gwscli'] },
        { args: ['drive', '--help'], expected: ['bellox drive show', 'bellox drive ensure'] },
        { args: ['machine', 'auth', '--help'], expected: ['machine auth approve PUBLIC_KEY', 'terminal holding this account'] },
        { args: ['machine', 'pair', '--help'], expected: ['pair check CODE', 'pair confirm CODE', '--request-id'] },
    ])('routes $args without accounts or a running server', ({ args, expected }) => {
        const home = mkdtempSync(join(tmpdir(), 'terminal-router-'));
        try {
            const output = execFileSync(process.execPath, [join(projectPath(), 'dist', 'index.mjs'), ...args], {
                encoding: 'utf8', timeout: 30_000,
                env: { ...process.env, BELLOX_HOME_DIR: home, HAPPYHERD_SERVER_URL: 'http://127.0.0.1:1' },
            });
            for (const text of expected) expect(output).toContain(text);
        } finally { rmSync(home, { recursive: true, force: true }); }
    }, 45_000);

    it('lists every guide command in top-level help without launching a real provider', () => {
        const home = mkdtempSync(join(tmpdir(), 'terminal-guide-'));
        try {
            const provider = join(home, 'fixture-provider.cjs');
            writeFileSync(provider, 'console.log("fixture provider help");\n');
            const output = execFileSync(process.execPath, [join(projectPath(), 'dist', 'index.mjs'), '--help'], {
                encoding: 'utf8', timeout: 30_000,
                env: { ...process.env, BELLOX_HOME_DIR: home, HAPPYHERD_SERVER_URL: 'http://127.0.0.1:1', HAPPYHERD_CLAUDE_PATH: provider },
            });
            const guide = readFileSync(resolve(projectPath(), '../../docs/terminal-first-run.md'), 'utf8');
            const commands = [...guide.matchAll(/\bbellox ([a-z][a-z-]*)/g)].map(match => match[1]);
            expect(commands.length).toBeGreaterThan(0);
            for (const command of new Set(commands)) expect(output).toContain(`bellox ${command} `);
            expect(output).toContain('Create or restore an account');
            expect(output).toContain('machine auth approve PUBLIC_KEY');
            expect(output).toContain('machine pair confirm CODE');
            expect(output).toContain('fixture provider help');
            expect(output).not.toContain('Link account-wide machine control in the HappyHerd app');
        } finally { rmSync(home, { recursive: true, force: true }); }
    }, 45_000);
});
