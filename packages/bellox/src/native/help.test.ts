import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleIndependentCommand, handleNativeSetup } from './command.js';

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
      dependencies: { authorize: unused, run: unused, prepareCoworkPlugin: unused, ensureWatch: unused },
    });
    expect(result).toBe(0);
    expect(lines).toHaveLength(1);
    const help = json ? JSON.parse(lines[0]).help : lines[0];
    for (const text of ['cowork/bellox.plugin.zip', 'manual import', 'explicit consent',
      'never creates sessions', 'Claude Code is not', 'read-only', 'cron',
      'desktop visibility is unverified', 'bellox setup --legacy', 'no legacy equivalent']) {
      expect(help).toContain(text);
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
