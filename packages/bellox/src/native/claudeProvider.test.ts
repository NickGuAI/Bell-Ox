import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runClaudeTurn } from './claude.js';
import { runCodexTurn } from './codex.js';
import { nativeRunnerForProvider, selectNativeProvider, type NativeProvider } from './claudeProvider.js';

vi.mock('./claude.js', () => ({ runClaudeTurn: vi.fn() }));
vi.mock('./codex.js', () => ({ runCodexTurn: vi.fn() }));

beforeEach(() => { vi.resetAllMocks(); });

describe('saved native provider selection', () => {
    it('keeps the previous Codex default for fresh and legacy records', () => {
        expect(selectNativeProvider()).toBe('codex');
        expect(selectNativeProvider(undefined, {})).toBe('codex');
        expect(selectNativeProvider('codex', {})).toBe('codex');
    });

    it.each(['codex', 'claude'] as const)('pins %s across serialized records and later selection', provider => {
        const chosen = selectNativeProvider(provider);
        const saved = JSON.parse(JSON.stringify({ provider: chosen, threadId: 'synthetic-id' }));
        expect(selectNativeProvider(undefined, saved)).toBe(provider);
        expect(selectNativeProvider(provider, saved)).toBe(provider);
        expect(saved).toEqual({ provider, threadId: 'synthetic-id' });
    });

    it.each([
        ['claude', {}], ['claude', { provider: 'codex' }], ['codex', { provider: 'claude' }],
    ])('refuses switching a saved session (%#)', (requested, saved) => {
        expect(() => selectNativeProvider(requested, saved as { provider?: unknown })).toThrow(/different provider/);
    });

    it.each(['cowork', 'happyherd', '', null, 12])('rejects unsupported request %s', provider => {
        expect(() => selectNativeProvider(provider)).toThrow(/must be codex or claude/);
    });

    it.each(['cowork', '', null, 12])('rejects corrupted provider metadata %s', provider => {
        expect(() => selectNativeProvider(undefined, { provider })).toThrow(/unsupported provider/);
    });

    it.each(['codex', 'claude'] as const)('routes %s with the exact saved native ID', async provider => {
        const result = { threadId: 'synthetic-id', text: 'answer' };
        const input = { cwd: '/synthetic/workspace', prompt: 'message', threadId: result.threadId };
        const selected = provider === 'claude' ? runClaudeTurn : runCodexTurn;
        const other = provider === 'claude' ? runCodexTurn : runClaudeTurn;
        vi.mocked(selected).mockResolvedValue(result);
        await expect(nativeRunnerForProvider(provider)(input)).resolves.toEqual(result);
        expect(selected).toHaveBeenCalledExactlyOnceWith(input);
        expect(other).not.toHaveBeenCalled();
    });

    it('propagates the chosen provider failure without fallback', async () => {
        const error = new Error('synthetic provider failure');
        vi.mocked(runClaudeTurn).mockRejectedValue(error);
        await expect(nativeRunnerForProvider('claude')({ cwd: '/synthetic/workspace', prompt: 'message' })).rejects.toBe(error);
        expect(runCodexTurn).not.toHaveBeenCalled();
    });

    it('refuses invalid runtime routes instead of defaulting', () => {
        expect(() => nativeRunnerForProvider('cowork' as NativeProvider)).toThrow(/must be codex or claude/);
    });
});
