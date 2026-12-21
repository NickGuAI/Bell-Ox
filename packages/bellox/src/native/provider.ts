import { nativeRunnerForProvider, type NativeProvider } from './claudeProvider.js';
import { runCodexAppServerTurn } from './providerCodex.js';
import type { TurnRunner } from './sessions.js';

export { selectNativeProvider, type NativeProvider } from './claudeProvider.js';

/** Persistent role sessions use the interactive app-server transport on Codex.
 * Worker execution remains separately owned and does not inherit role memory.
 */
export function nativeSessionRunner(provider: NativeProvider): TurnRunner {
  return provider === 'codex' ? runCodexAppServerTurn : nativeRunnerForProvider(provider);
}
