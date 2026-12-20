import { describe, expect, it, vi } from 'vitest';
import { join, sep, win32 } from 'node:path';
import { distribution, resolveDistributionHome } from './distribution';
import { resolveCliHome } from './legacyCompatibility';

describe('BellOx distribution home', () => {
  it('selects its own default independently of old environment values', () => {
    const home = '/fixture/home';
    const oldEnvironment = {
      HAPPYHERD_HOME_DIR: join(home, '.happyherd'),
      HAPPY_HOME_DIR: join(home, '.happy'),
    };
    expect(resolveDistributionHome(oldEnvironment, home)).toBe(join(home, '.bellox'));
    expect(resolveCliHome(oldEnvironment, home)).toBe(join(home, '.bellox'));
    expect(oldEnvironment).not.toHaveProperty('BELLOX_HOME_DIR');
  });

  it('accepts only the explicit BellOx override, including a home-relative path', () => {
    expect(resolveDistributionHome({ BELLOX_HOME_DIR: '~/separate context' }, '/fixture/home'))
      .toBe(join('/fixture/home', 'separate context'));
    expect(resolveDistributionHome({ BELLOX_HOME_DIR: '/fixture/custom' }, '/fixture/home'))
      .toBe('/fixture/custom');
    expect(resolveDistributionHome({ BELLOX_HOME_DIR: '' }, '/fixture/home'))
      .toBe(join('/fixture/home', '.bellox'));
  });

  it('expands a bare tilde and normalizes a home-relative override', () => {
    const home = join('/fixture', 'home');
    expect(resolveDistributionHome({ BELLOX_HOME_DIR: '~' }, home)).toBe(home);
    expect(resolveDistributionHome({ BELLOX_HOME_DIR: '~/child/../context' }, home))
      .toBe(join(home, 'context'));
  });

  it('preserves an explicit override exactly as given', () => {
    const home = join('/fixture', 'home');
    const explicitHome = `${home}${sep}child${sep}..${sep}context`;
    expect(resolveDistributionHome({ BELLOX_HOME_DIR: explicitHome }, home)).toBe(explicitHome);
  });

  it('expands and normalizes Windows paths on every test host', async () => {
    vi.resetModules();
    vi.doMock('node:path', () => ({ join: win32.join }));
    try {
      const { resolveDistributionHome: resolveWindowsHome } = await import('./distribution');
      expect(resolveWindowsHome({ BELLOX_HOME_DIR: '~/child/../context' }, 'C:\\Users\\you'))
        .toBe('C:\\Users\\you\\context');
      expect(resolveWindowsHome({ BELLOX_HOME_DIR: '~' }, 'C:\\Users\\you'))
        .toBe('C:\\Users\\you');
    } finally {
      vi.doUnmock('node:path');
      vi.resetModules();
    }
  });

  it('uses a consistent public command and guide identity', () => {
    expect(distribution).toMatchObject({ command: 'bellox', guideFilename: 'bellox-cli.md' });
  });
});
