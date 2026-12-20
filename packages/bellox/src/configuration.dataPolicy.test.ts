import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('local default endpoints', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'local-endpoint-test-'));
    vi.stubEnv('BELLOX_HOME_DIR', home);
    for (const key of ['HAPPYHERD_SERVER_URL', 'HAPPY_SERVER_URL', 'HAPPYHERD_WEBAPP_URL', 'HAPPY_WEBAPP_URL']) {
      vi.stubEnv(key, undefined);
    }
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('uses only the bundled local server for a fresh home', async () => {
    const { configuration } = await import('./configuration');
    expect(configuration.serverUrl).toBe('http://127.0.0.1:3005');
    expect(configuration.webappUrl).toBe(configuration.serverUrl);
    expect(configuration.happyHomeDir).toBe(home);
  });

  it('follows an explicitly selected server for auth instead of falling back to a hosted app', async () => {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ serverUrl: 'https://chosen.example' }));
    const { configuration } = await import('./configuration');
    expect(configuration.serverUrl).toBe('https://chosen.example');
    expect(configuration.webappUrl).toBe('https://chosen.example');
  });

  it('retains explicit environment precedence and a separately chosen web client', async () => {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ serverUrl: 'https://saved.example', webappUrl: 'https://saved-ui.example' }));
    vi.stubEnv('HAPPYHERD_SERVER_URL', 'https://chosen.example');
    vi.stubEnv('HAPPYHERD_WEBAPP_URL', 'https://chosen-ui.example');
    const { configuration } = await import('./configuration');
    expect(configuration.serverUrl).toBe('https://chosen.example');
    expect(configuration.webappUrl).toBe('https://chosen-ui.example');
  });

  it('uses local defaults for unreadable or malformed settings', async () => {
    writeFileSync(join(home, 'settings.json'), 'invalid json');
    const { configuration } = await import('./configuration');
    expect(configuration.serverUrl).toBe('http://127.0.0.1:3005');
    expect(configuration.webappUrl).toBe(configuration.serverUrl);
  });
});
