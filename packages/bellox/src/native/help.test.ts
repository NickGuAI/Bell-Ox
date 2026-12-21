import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSetupRoute, handleIndependentCommand, handleNativeSetup } from './command.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'bellox-native-help-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('native help limits', () => {
  it.each([false, true])('describes actual setup and consent without invoking dependencies (JSON: %s)', async json => {
    const lines: string[] = [];
    const unused = vi.fn(async () => { throw new Error('Help must not execute setup'); });
    const home = join(root, 'home');
    const result = await handleNativeSetup(['setup', '--help', ...(json ? ['--json'] : [])], {
      home, print: line => lines.push(line), error: line => lines.push(line),
      dependencies: { authorize: unused, run: unused, prepareCoworkPlugin: unused, ensureWatch: unused, ensureMemory: unused },
    });
    expect(result).toBe(0);
    expect(lines).toHaveLength(1);
    const help = json ? JSON.parse(lines[0]).help : lines[0];
    for (const text of ['cowork/bellox.plugin.zip', 'manual import', 'explicit consent',
      'never creates sessions', 'Claude Code is not', 'read-only', 'cron', 'bellox memory observe daily',
      'desktop visibility is unverified', 'bellox setup google-workspace|github|ticktick']) {
      expect(help).toContain(text);
    }
    for (const retired of ['--legacy', '--server', '--recovery-file', '--link-account', '3005']) {
      expect(help).not.toContain(retired);
    }
    expect(help).not.toContain('detected Cowork');
    expect(help).not.toContain('bellox pm send --legacy');
    expect(unused).not.toHaveBeenCalled();
    await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([['setup', '--independent'], ['pm', 'send']])('keeps %j help independent of providers and stdin', async (...args) => {
    const lines: string[] = [];
    const unused = vi.fn(async () => { throw new Error('Help must not execute a turn'); });
    const home = join(root, 'home');
    expect(await handleIndependentCommand([...args, '--help', '--json'], {
      home, print: line => lines.push(line), error: line => lines.push(line), run: unused, readStdin: unused,
    })).toBe(0);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).help).toContain('read-only');
    expect(JSON.parse(lines[0]).help).toContain('stdin');
    expect(unused).not.toHaveBeenCalled();
    await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});


describe('retired service setup', () => {
  it.each([
    ['--legacy'], ['--legacy=true'], ['--server'], ['--server', 'https://server.invalid'],
    ['--server=https://server.invalid'], ['--recovery-file', 'recovery.json'],
    ['--recovery-file=recovery.json'], ['--link-account'], ['--link-account=true'],
    ['google-workspace', '--legacy'], ['--all', '--server', 'https://server.invalid'],
  ])('rejects %j even with help and JSON before setup touches state', async (...flags) => {
    const lines: string[] = [];
    const unused = vi.fn(async () => { throw new Error('Retired setup must not run'); });
    const home = join(root, 'home');
    expect(await handleNativeSetup(['setup', ...flags, '--help', '--json'], {
      home, print: line => lines.push(line), error: line => lines.push(line),
      dependencies: { authorize: unused, run: unused, ensureWatch: unused },
    })).toBe(2);
    expect(JSON.parse(lines[0])).toMatchObject({ code: 'usage', error: expect.stringContaining('have been retired') });
    expect(unused).not.toHaveBeenCalled();
    await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects retired options mixed into independent setup before a provider runs', async () => {
    const run = vi.fn();
    const print = vi.fn();
    expect(await handleIndependentCommand(['setup', '--independent', '--legacy', '--json'], { run, print })).toBe(2);
    expect(JSON.parse(print.mock.calls[0][0]).error).toContain('have been retired');
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ['--account', '--legacy'], ['--account', 'google-workspace'], ['--credentials', '--server'],
    ['--', '--legacy'], ['--', 'github'], ['--', '--independent'],
  ])('does not interpret values or literal arguments as routes: %j', (...flags) => {
    expect(getSetupRoute(['setup', ...flags])).toBe('native');
  });
});
