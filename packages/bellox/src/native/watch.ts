import { parseArgs } from 'node:util';
import { belloxHome } from '../artifacts/record.js';
import { readHub } from '../google/hub.js';
import { readAllowedAuthors } from '../google/access.js';
import { readSession, NativeError } from './store.js';
import { deliverNativeComments } from './delivery.js';
import { scheduleNativeWatch } from './watchSchedule.js';
import { flushNativeMemoryBackup } from './memoryBackup.js';

export const NATIVE_WATCH_HELP = `bellox hub watch [--once] [--json]

Without --once, install one system cron job that checks the saved Google Hub
once per minute on Linux/macOS. Cron must be enabled; no BellOx server or
persistent agent process is required. --once processes comments now and retries
already queued memory backups, including passes with no new comments.

The authenticated Hub owner and verified chip-granted guests can trigger work;
authenticated agent posts are ignored. Projects comments reach native OldBlue,
which creates a project tab and PM. Project comments and follow-ups reuse that
PM, which answers directly or assigns scoped tasks, reviews them by risk, returns
corrections to the original workers, accepts verified results and replies once
in the original thread. Workers run outside the watch lock, so a later pass can
take new comments meanwhile. Interrupted or uncertain actions remain recorded for
reconciliation; they are never blindly retried. Scheduling preserves existing
cron entries. The scheduled log keeps at most the last 64 KiB of a completed
pass, replacing older diagnostics; delivery receipts are retained separately.`;

/** Production setup installs recurrence and returns; it never dispatches a turn. */
export async function ensureNativeWatch(home: string): Promise<void> {
  await installWatch(home, scheduleNativeWatch);
}

async function installWatch(home: string, schedule: typeof scheduleNativeWatch) {
  // Scheduling neither reads nor changes delivery receipts. A live pass keeps
  // its lock; it must not prevent setup from repairing the next scheduled pass.
  const hub = await readHub(home);
  if (!hub?.filled || !await readSession(home)) throw new NativeError('setup-required', 'Complete native OldBlue and Google Hub setup before scheduling.');
  const access = await readAllowedAuthors(home);
  if (!access.ok || access.value.hub.id !== hub.id || access.value.hub.account !== hub.account) throw new NativeError('access-failed', 'Could not verify the Hub author list before scheduling.');
  return schedule(home);
}

export async function handleNativeWatch(args: readonly string[], io: {
  home?: string; once?: typeof deliverNativeComments; schedule?: typeof scheduleNativeWatch;
  flush?: typeof flushNativeMemoryBackup;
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
    if (parsed.values.once) {
      // Injected passes stay isolated from real Google/backup operations. The
      // production pass always drains the existing queue, even when Docs fails
      // or there are no comments. This never captures new data or launches a daemon.
      const flush = io.flush ?? (io.once ? undefined : flushNativeMemoryBackup);
      let memoryBackup: unknown;
      try { result = await (io.once ?? deliverNativeComments)(home); }
      finally {
        if (flush) {
          try { memoryBackup = await flush(home); }
          catch { memoryBackup = { state: 'failed' }; }
        }
      }
      // Backup failure is independent of the already committed delivery receipt.
      // A later pass retries the queue without replaying a completed native turn.
      if (flush) result = { ...result, memoryBackup };
    }
    else result = await installWatch(home, io.schedule ?? scheduleNativeWatch);
    print(JSON.stringify(result));
    return 'errors' in result && result.errors.length ? 1 : 0;
  } catch (cause) {
    const code = cause instanceof NativeError ? cause.code : 'watch-failed';
    const message = code === 'usage' ? 'Use bellox hub watch [--once] [--json].'
      : code.startsWith('scheduler-') && cause instanceof NativeError
        ? `Hub scheduling failed (${code}). ${cause.message} Enable system cron and access to /usr/bin/crontab, then rerun bellox hub watch. No working schedule was confirmed.`
        : `Docs watch failed (${code}). Inspect the private watch state before retrying uncertain actions.`;
    (json ? print : io.error ?? console.error)(json ? JSON.stringify({ code, error: message }) : message);
    return code === 'usage' ? 2 : 1;
  }
}
