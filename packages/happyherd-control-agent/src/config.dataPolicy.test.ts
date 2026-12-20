import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config';

afterEach(() => vi.unstubAllEnvs());

describe('control client endpoint choice', () => {
  it('defaults to the bundled local server', () => {
    vi.stubEnv('HAPPYHERD_SERVER_URL', undefined);
    vi.stubEnv('HAPPY_SERVER_URL', undefined);
    expect(loadConfig().serverUrl).toBe('http://127.0.0.1:3005');
  });
  it('honors an explicitly chosen server', () => {
    vi.stubEnv('HAPPYHERD_SERVER_URL', 'https://chosen.example/');
    expect(loadConfig().serverUrl).toBe('https://chosen.example');
  });
});
