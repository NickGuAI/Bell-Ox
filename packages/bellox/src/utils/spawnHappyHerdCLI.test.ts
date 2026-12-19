import { beforeEach, describe, expect, it, vi } from 'vitest';
import { join, resolve } from 'node:path';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(() => ({ pid: 700001 })),
  exists: vi.fn(() => true),
  configuration: { happyHomeDir: '/fixture/home/.bellox' },
}));
vi.mock('cross-spawn', () => ({ spawn: mocks.spawn }));
vi.mock('node:fs', () => ({ existsSync: mocks.exists }));
vi.mock('@/projectPath', () => ({ projectPath: () => '/runtime/bellox' }));
vi.mock('@/configuration', () => ({ configuration: mocks.configuration }));
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn() } }));
vi.mock('./runtime', () => ({ isBun: () => false }));

import { spawnHappyHerdCLI } from './spawnHappyHerdCLI';

beforeEach(() => {
  mocks.spawn.mockClear();
  mocks.configuration.happyHomeDir = '/fixture/home/.bellox';
});

describe('BellOx child launch', () => {
  it('uses the installed entry and pins the resolved home without restoring removed environment fields', () => {
    const sanitized = { PATH: '/fixture/bin', BELLOX_HOME_DIR: '/different/home' };
    spawnHappyHerdCLI(['daemon', 'start-sync'], { env: sanitized, detached: true });
    expect(mocks.spawn).toHaveBeenCalledWith('node', [
      '--no-warnings', '--no-deprecation', join('/runtime/bellox', 'dist', 'index.mjs'), 'daemon', 'start-sync',
    ], expect.objectContaining({
      detached: true,
      env: { PATH: '/fixture/bin', BELLOX_HOME_DIR: resolve('/fixture/home/.bellox') },
    }));
    expect(sanitized.BELLOX_HOME_DIR).toBe('/different/home');
  });

  it('resolves a relative parent home before launching from another directory', () => {
    mocks.configuration.happyHomeDir = 'relative-context';
    spawnHappyHerdCLI(['daemon', 'start-sync'], { cwd: '/fixture/workspace' });
    expect(mocks.spawn).toHaveBeenCalledWith(expect.any(String), expect.any(Array), expect.objectContaining({
      cwd: '/fixture/workspace',
      env: expect.objectContaining({ BELLOX_HOME_DIR: resolve('relative-context') }),
    }));
  });
});
