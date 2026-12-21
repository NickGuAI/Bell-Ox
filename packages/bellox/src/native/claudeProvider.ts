import type { TurnRunner } from './sessions.js';
import { NativeError } from './store.js';

export type NativeProvider = 'codex' | 'claude';

function supported(value: unknown): value is NativeProvider {
    return value === 'codex' || value === 'claude';
}

/** Select under the session lock and persist with its ID, never in a sidecar. */
export function selectNativeProvider(requested?: unknown, saved?: { provider?: unknown }): NativeProvider {
    if (requested !== undefined && !supported(requested)) {
        throw new NativeError('usage', 'Native provider must be codex or claude (Claude Code).');
    }
    if (saved !== undefined) {
        if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) {
            throw new NativeError('invalid-record', 'The saved native session is invalid.');
        }
        // Before provider selection existed, every native session used Codex.
        const provider = saved.provider === undefined ? 'codex' : saved.provider;
        if (!supported(provider)) {
            throw new NativeError('invalid-record', 'The saved native session has an unsupported provider. It has been kept unchanged.');
        }
        if (requested !== undefined && requested !== provider) {
            throw new NativeError('provider-mismatch', 'This native session belongs to a different provider. Use its saved provider; no replacement was created.');
        }
        return provider;
    }
    return requested === undefined ? 'codex' : requested;
}

/** Lazy imports keep either route independent of the other provider's runtime. */
export function nativeRunnerForProvider(provider: NativeProvider): TurnRunner {
    if (!supported(provider)) throw new NativeError('usage', 'Native provider must be codex or claude (Claude Code).');
    return async input => {
        if (provider === 'claude') {
            const { runClaudeTurn } = await import('./claude.js');
            return runClaudeTurn(input);
        }
        const { runCodexTurn } = await import('./codex.js');
        return runCodexTurn(input);
    };
}
