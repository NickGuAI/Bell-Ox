import { parseArgs } from 'node:util';
import { belloxHome } from '../artifacts/record.js';
import { readHub } from '../google/hub.js';
import { readAllowedAuthors } from '../google/access.js';
import { readSession, NativeError } from './store.js';
import { deliverNativeComments } from './delivery.js';
import { withDeliveryStore } from './deliveryStore.js';
import { scheduleNativeWatch } from './watchSchedule.js';

export const NATIVE_WATCH_HELP = `bellox hub watch [--once] [--json]

Without --once, install one system cron job that checks the saved Google Hub
once per minute on Linux/macOS. Cron must be enabled; no BellOx server or
persistent agent process is required. --once processes comments now.

Only authors allowed by the Hub's README can trigger work; agent posts are ignored.
Projects comments reach native OldBlue, which creates a project tab and PM.
Project comments and follow-ups reuse that PM, which answers directly or assigns
a bounded worker, accepts the answer, and replies once in the original thread.
Interrupted or uncertain actions remain recorded for reconciliation; they are
never blindly retried. Scheduling preserves existing cron entries.`;

/** Production setup installs recurrence and returns; it never dispatches a turn. */
export async function ensureNativeWatch(home: string): Promise<void> {
  await installWatch(home, scheduleNativeWatch);
}

async function installWatch(home: string, schedule: typeof scheduleNativeWatch) {
  return withDeliveryStore(home, async () => {
    const hub = await readHub(home);
    if (!hub?.filled || !await readSession(home)) throw new NativeError('setup-required', 'Complete native OldBlue and Google Hub setup before scheduling.');
    const access = await readAllowedAuthors(home);
    if (!access.ok || access.value.hub.id !== hub.id || access.value.hub.account !== hub.account) throw new NativeError('access-failed', 'Could not verify the Hub author list before scheduling.');
    return schedule(home);
  });
}

export async function handleNativeWatch(args: readonly string[], io: {
  home?: string; once?: typeof deliverNativeComments; schedule?: typeof scheduleNativeWatch;
  print?: (text: string) => void; error?: (text: string) => void;
} = {}): Promise<number> {
  const print = io.print ?? console.log;
  const json = args.includes('--json');
  try {
    let parsed;
    try { parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
      once: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } }); } catch { throw new NativeError('usage', 'Use bellox hub watch [--once] [--json].'); }
    const names = parsed.tokens.filter(t => t.kind === 'option').map(t => t.name);
    if (parsed.positionals.join(' ') !== 'hub watch' || names.length !== new Set(names).size) throw new NativeError('usage', 'Use bellox hub watch [--once] [--json].');
    if (parsed.values.help) { print(json ? JSON.stringify({ help: NATIVE_WATCH_HELP }) : NATIVE_WATCH_HELP); return 0; }
    const home = io.home ?? belloxHome();
    let result;
    if (parsed.values.once) result = await (io.once ?? deliverNativeComments)(home);
    else result = await installWatch(home, io.schedule ?? scheduleNativeWatch);
    print(JSON.stringify(result));
    return 'errors' in result && result.errors.length ? 1 : 0;
  } catch (cause) {
    const code = cause instanceof NativeError ? cause.code : 'watch-failed';
    const message = code === 'usage' ? 'Use bellox hub watch [--once] [--json].' : `Docs watch failed (${code}). Inspect the private watch state before retrying uncertain actions.`;
    (json ? print : io.error ?? console.error)(json ? JSON.stringify({ code, error: message }) : message);
    return code === 'usage' ? 2 : 1;
  }
}
