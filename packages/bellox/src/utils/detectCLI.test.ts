import { execSync } from 'child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import os from 'os';
import which from 'which';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { findAgyBin } from '@/agy/constants';
import { detectCLIAvailability } from './detectCLI';

vi.mock('child_process', () => ({ execSync: vi.fn() }));
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return {
    ...actual,
    default: {
      ...actual,
      homedir: vi.fn(() => '/home/example-user'),
      platform: vi.fn(() => 'darwin'),
    },
  };
});
vi.mock('@/agy/constants', () => ({ findAgyBin: vi.fn() }));

const mockedExecSync = vi.mocked(execSync);
const mockedFindAgyBin = vi.mocked(findAgyBin);
const mockedPlatform = vi.mocked(os.platform);

describe('CLI availability detection', () => {
  beforeEach(() => {
    mockedExecSync.mockReset();
    mockedExecSync.mockImplementation(() => {
      throw new Error('not installed');
    });
    mockedFindAgyBin.mockReset();
    mockedFindAgyBin.mockReturnValue(undefined);
    mockedPlatform.mockReturnValue('darwin');
  });

  it('reports Antigravity only when its executable resolver finds an installation', () => {
    expect(detectCLIAvailability().agy).toBe(false);

    mockedFindAgyBin.mockReturnValue('/home/example-user/.local/bin/agy');

    expect(detectCLIAvailability().agy).toBe(true);
  });

  it('detects the Grok CLI by its executable name', () => {
    mockedExecSync.mockImplementation((command) => {
      if (String(command).includes('command -v grok')) return Buffer.from('');
      throw new Error('not installed');
    });

    const availability = detectCLIAvailability();

    expect(availability.grok).toBe(true);
    expect(mockedExecSync).toHaveBeenCalledWith(
      'command -v grok >/dev/null 2>&1',
      { stdio: 'ignore' },
    );
  });

  it('detects dsh only by its exact executable name', () => {
    mockedExecSync.mockImplementation((command) => {
      if (String(command).includes('command -v dsh')) return Buffer.from('');
      throw new Error('not installed');
    });

    const availability = detectCLIAvailability();

    expect(availability.dsh).toBe(true);
    expect(mockedExecSync).toHaveBeenCalledWith(
      'command -v dsh >/dev/null 2>&1',
      { stdio: 'ignore' },
    );
  });

  describe('file lookup used by the Windows branch', () => {
    const nativeWindows = process.platform === 'win32';
    let root: string;
    let bin: string;
    let marker: string;

    beforeEach(() => {
      mockedPlatform.mockReturnValue('win32');
      root = mkdtempSync(join(tmpdir(), 'bellox-cli-lookup-'));
      bin = join(root, 'bin with spaces');
      marker = join(root, 'provider-was-executed');
      mkdirSync(bin);
      vi.stubEnv('PATH', bin);
      vi.stubEnv('PATHEXT', '.COM;.EXE;.BAT;.CMD');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    });

    function commandFile(name: string, windowsExtension = '.CMD'): string {
      return join(bin, `${name}${nativeWindows ? windowsExtension : ''}`);
    }

    function writeShim(name: string, windowsExtension = '.CMD'): void {
      const file = commandFile(name, windowsExtension);
      writeFileSync(file, nativeWindows
        ? `@echo off\r\necho executed > "${marker}"\r\n`
        : `#!/bin/sh\nprintf executed > '${marker}'\n`);
      chmodSync(file, 0o755);
    }

    it('finds a real native executable without starting PowerShell or the provider', () => {
      const executable = commandFile('claude', '.EXE');
      copyFileSync(process.execPath, executable);
      chmodSync(executable, 0o755);
      mockedFindAgyBin.mockReturnValue(join(root, 'agy-override'));

      expect(detectCLIAvailability()).toMatchObject({
        claude: true, codex: false, gemini: false, grok: false, dsh: false, agy: true,
      });
      expect(mockedExecSync).not.toHaveBeenCalled();
      expect(mockedFindAgyBin).toHaveBeenCalledOnce();
    });

    it('finds npm command shims in quoted PATH entries without running them', () => {
      for (const name of ['codex', 'gemini', 'grok', 'dsh']) writeShim(name);
      vi.stubEnv('PATH', [join(root, 'missing'), `"${bin}"`].join(delimiter));

      expect(detectCLIAvailability()).toMatchObject({
        claude: false, codex: true, gemini: true, grok: true, dsh: true, agy: false,
      });
      expect(mockedExecSync).not.toHaveBeenCalled();
      expect(existsSync(marker)).toBe(false);
    });

    it('rejects directories, missing commands and different executable names', () => {
      mkdirSync(commandFile('claude', '.EXE'));
      writeShim('grok-other');

      expect(detectCLIAvailability()).toMatchObject({
        claude: false, codex: false, gemini: false, grok: false, dsh: false, agy: false,
      });
      expect(mockedExecSync).not.toHaveBeenCalled();
      expect(existsSync(marker)).toBe(false);
    });

    it('honors native PATHEXT lookup for a configured command extension', () => {
      vi.stubEnv('PATHEXT', '.BELLOX');
      writeShim('codex', '.BELLOX');

      expect(detectCLIAvailability().codex).toBe(true);
      expect(mockedExecSync).not.toHaveBeenCalled();
      expect(existsSync(marker)).toBe(false);
    });

    it('keeps optional providers unavailable when executable lookup throws', () => {
      const lookup = vi.spyOn(which, 'sync').mockImplementation(() => {
        throw Object.assign(new Error('working directory unavailable'), { code: 'ENOENT' });
      });
      try {
        expect(detectCLIAvailability()).toMatchObject({
          claude: false, codex: false, gemini: false, grok: false, dsh: false, agy: false,
        });
        expect(mockedExecSync).not.toHaveBeenCalled();
      } finally {
        lookup.mockRestore();
      }
    });
  });
});
