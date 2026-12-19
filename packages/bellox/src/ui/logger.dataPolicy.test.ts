import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  appendFileSync: vi.fn(),
  configuration: { serverUrl: 'https://chosen.example/', logsDir: '/synthetic/logs', isDaemonProcess: false },
}));
vi.mock('@/configuration', () => ({ configuration: mocks.configuration }));
vi.mock('fs', async (importOriginal) => ({
  ...await importOriginal<typeof import('fs')>(),
  appendFileSync: mocks.appendFileSync,
}));

describe('remote logging choice', () => {
  const fetch = vi.fn(async () => ({ ok: true }));
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('BELLOX_REMOTE_LOGGING', undefined);
    vi.stubEnv('DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING', '1');
    vi.stubEnv('HAPPYHERD_SERVER_URL', 'https://legacy.example');
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([undefined, '', '0', 'false', 'true', 'yes', ' 1 '])('keeps logs local for %s, even with legacy switches', async (choice) => {
    vi.stubEnv('BELLOX_REMOTE_LOGGING', choice);
    const { logger } = await import('./logger');
    logger.debug('synthetic log', { count: 1 });
    expect(mocks.appendFileSync).toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends plaintext logs to the chosen server only with exact opt-in', async () => {
    vi.stubEnv('BELLOX_REMOTE_LOGGING', '1');
    const { logger } = await import('./logger');
    logger.debug('synthetic log', { count: 1 });
    expect(fetch).toHaveBeenCalledOnce();
    const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://chosen.example/logs-combined-from-cli-and-mobile-for-simple-ai-debugging');
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body as string)).toMatchObject({ source: 'cli', platform: process.platform, message: expect.stringContaining('synthetic log') });
    expect(mocks.appendFileSync).toHaveBeenCalled();
  });

  it('keeps archive diagnostics local and stdout quiet even with exact opt-in', async () => {
    vi.stubEnv('BELLOX_REMOTE_LOGGING', '1');
    const originalArgv = process.argv;
    try {
      process.argv = [process.execPath, 'fixture-cli', 'archive', 'search', 'synthetic-query', '--json'];
      const { logger } = await import('./logger');
      logger.debug('synthetic archive diagnostic');
      expect(mocks.appendFileSync).toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(console.log).not.toHaveBeenCalled();
    } finally {
      process.argv = originalArgv;
    }
  });
});
