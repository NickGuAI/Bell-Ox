import { describe, expect, it, vi } from 'vitest';
import { nativeSessionRunner } from './provider.js';
import { runCodexAppServerTurn } from './providerCodex.js';
import { nativeRunnerForProvider } from './claudeProvider.js';

vi.mock('./providerCodex.js', () => ({ runCodexAppServerTurn: vi.fn() }));
vi.mock('./claudeProvider.js', () => ({ nativeRunnerForProvider: vi.fn(), selectNativeProvider: vi.fn() }));

describe('persistent role transport selection', () => {
  it('selects app-server rather than exec for Codex role threads', () => {
    expect(nativeSessionRunner('codex')).toBe(runCodexAppServerTurn);
    expect(nativeRunnerForProvider).not.toHaveBeenCalled();
  });
  it('preserves the incoming Claude adapter for Claude role threads', () => {
    const run = vi.fn();
    vi.mocked(nativeRunnerForProvider).mockReturnValueOnce(run);
    expect(nativeSessionRunner('claude')).toBe(run);
    expect(nativeRunnerForProvider).toHaveBeenCalledWith('claude');
  });
});
