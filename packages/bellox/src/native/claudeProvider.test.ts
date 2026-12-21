import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runClaudeTurn } from './claude.js';
import { runCodexTurn } from './codex.js';
import { installedNativeProvider, nativeRunnerForProvider, selectNativeProvider, type NativeProvider } from './claudeProvider.js';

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

describe('the engine of a new OldBlue when setup names none', () => {
    let root: string;
    // One folder per installed tool, as separate install locations on PATH.
    async function installed(...tools: string[]): Promise<NodeJS.ProcessEnv> {
        const folders = [];
        for (const tool of tools) {
            const folder = await mkdtemp(join(root, 'bin-'));
            const file = join(folder, process.platform === 'win32' ? `${tool}.exe` : tool);
            await writeFile(file, '#!/bin/sh\nexit 0\n');
            await chmod(file, 0o755);
            folders.push(folder);
        }
        return { PATH: [join(root, 'empty'), ...folders].join(delimiter) };
    }
    beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'bellox-engine-')); await mkdir(join(root, 'empty')); });
    afterEach(async () => { await rm(root, { recursive: true, force: true }); });

    it('keeps Codex when Codex is installed, with or without Claude Code', async () => {
        expect(installedNativeProvider(await installed('codex'))).toBe('codex');
        expect(installedNativeProvider(await installed('claude', 'codex'))).toBe('codex');
    });

    it('uses Claude Code when it is the only engine installed', async () => {
        expect(installedNativeProvider(await installed('claude'))).toBe('claude');
    });

    it('stops with both --provider values when neither engine is installed', async () => {
        for (const env of [{ PATH: join(root, 'empty') }, {}]) {
            let error: unknown;
            try { installedNativeProvider(env); } catch (cause) { error = cause; }
            expect(error).toMatchObject({ code: 'provider-unavailable' });
            expect((error as Error).message).toContain('--provider claude');
            expect((error as Error).message).toContain('--provider codex');
        }
    });

    it.skipIf(process.platform === 'win32')('ignores a codex entry that cannot run', async () => {
        const env = await installed('claude');
        await writeFile(join(root, 'empty', 'codex'), 'not a program', { mode: 0o644 });
        await mkdir(join(env.PATH!.split(delimiter)[1], 'codex'));
        expect(installedNativeProvider(env)).toBe('claude');
    });
});
