import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllEnvs());

const { mockConfiguration, mockSpawn } = vi.hoisted(() => ({
  mockConfiguration: { bootHappyHerdAgent: false, happyHomeDir: '/fixture/home/.bellox' },
  mockSpawn: vi.fn(),
}));

vi.mock('node:child_process', () => ({ spawn: mockSpawn }));
vi.mock('node:module', () => ({
  createRequire: () => ({ resolve: () => '/installed/happy-terminal/dist/main.js' }),
}));
vi.mock('@/configuration', () => ({ configuration: mockConfiguration }));
// The logger opens real log files off the configuration this test replaces.
vi.mock('@/ui/logger', () => ({ logger: { debug: () => undefined } }));

import {
  buildHappyHerdTerminalBootCommand,
  HAPPYHERD_TERMINAL_BOOT_TIMEOUT_MS,
  startHappyHerdTerminalDaemon,
} from './happyherdTerminalBoot';

describe('HappyHerd Terminal daemon boot', () => {
  it('starts nothing for somebody who never asked for HappyHerd Agent', () => {
    const child = startHappyHerdTerminalDaemon();

    // A second daemon on the machine is opted into. Returning null here is what keeps an
    // ordinary CLI upgrade from registering a second machine on the person's account.
    expect(child).toBeNull();
  });

  it('builds a node command for the exported daemon entrypoint', () => {
    expect(buildHappyHerdTerminalBootCommand('/installed/happy-terminal/dist/main.js', '/usr/bin/node'))
      .toEqual({
        command: '/usr/bin/node',
        args: ['/installed/happy-terminal/dist/main.js', 'daemon', 'start'],
      });
  });

  it('uses a bounded best-effort startup timeout', () => {
    expect(HAPPYHERD_TERMINAL_BOOT_TIMEOUT_MS).toBe(120_000);
  });

  it('hides the daemon child window on Windows', () => {
    const child = {
      stdout: null,
      stderr: null,
      once: vi.fn(),
    };
    mockConfiguration.bootHappyHerdAgent = true;
    mockSpawn.mockReturnValue(child);
    vi.stubEnv('HAPPYHERD_HOME_DIR', '/fixture/other/.happyherd');
    vi.stubEnv('HAPPY_HOME_DIR', '/fixture/other/.happy');
    vi.stubEnv('HAPPY_TERMINAL_HOME', '/fixture/other/terminal');
    vi.stubEnv('HAPPY_TERMINAL_CONFIGURATION_DIRECTORY', '/fixture/other/config');

    expect(startHappyHerdTerminalDaemon()).toBe(child);
    expect(mockSpawn).toHaveBeenCalledWith(
      process.execPath,
      ['/installed/happy-terminal/dist/main.js', 'daemon', 'start'],
      expect.objectContaining({
        windowsHide: true,
        env: expect.objectContaining({
          BELLOX_HOME_DIR: resolve('/fixture/home/.bellox'),
          HAPPYHERD_HOME_DIR: resolve('/fixture/home/.bellox'),
          HAPPY_HOME_DIR: resolve('/fixture/home/.bellox'),
          HAPPY_TERMINAL_HOME: resolve('/fixture/home/.bellox/terminal'),
          HAPPY_TERMINAL_CONFIGURATION_DIRECTORY: resolve('/fixture/home/.bellox/terminal/config'),
        }),
      }),
    );
  });
});
