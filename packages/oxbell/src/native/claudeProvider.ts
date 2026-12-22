import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { TurnRunner } from './sessions.js';
import { NativeError } from './store.js';

export type NativeProvider = 'codex' | 'claude';

function supported(value: unknown): value is NativeProvider {
    return value === 'codex' || value === 'claude';
}

/** Looks where the runners' spawn looks: the PATH, without a shell. */
function onPath(command: NativeProvider, env: NodeJS.ProcessEnv): boolean {
    const names = process.platform === 'win32' ? [`${command}.com`, `${command}.exe`] : [command];
    return (env.PATH ?? '').split(delimiter).filter(Boolean).some(folder => names.some(name => {
        try {
            accessSync(join(folder, name), constants.X_OK);
            return statSync(join(folder, name)).isFile();
        } catch {
            return false;
        }
    }));
}

/** Installed engines only: no launch, account probe, fallback or permission grant. */
export function installedNativeProviders(env: NodeJS.ProcessEnv = process.env): NativeProvider[] {
    return (['codex', 'claude'] as const).filter(provider => onPath(provider, env));
}

/** The engine of a new OldBlue when setup names none: Codex when it is installed,
 * as before; otherwise Claude Code. Never a fallback for a saved or named engine.
 */
export function installedNativeProvider(env: NodeJS.ProcessEnv = process.env): NativeProvider {
    if (onPath('codex', env)) return 'codex';
    if (onPath('claude', env)) return 'claude';
    throw new NativeError('provider-unavailable', 'Neither Codex nor Claude Code was found on PATH. Setup stopped before any Google step. '
        + 'Install one of them and sign in to it, then run oxbell setup again. '
        + 'To choose the engine yourself, add --provider codex or --provider claude.');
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
