import { ensureDaemonAssistant } from '@/daemon/controlClient';
import type { DefaultAssistantReceipt } from '@/daemon/defaultAssistant';

export const OLDBLUE_USAGE = `bellox oldblue - OldBlue, this account's long-lived assistant session

Usage:
  bellox oldblue ensure [--fresh] [--json]

ensure makes sure OldBlue exists and runs. The local BellOx daemon reuses this
account's OldBlue session, or creates it once and starts it, with OldBlue's
role and memory folder (commanders/oldblue in the BellOx home). Running it
again changes nothing. With --fresh, this machine stops and archives its
OldBlue, keeping its history, and starts a new conversation; run --fresh on
the machine that owns OldBlue. It exits 1 while no coding agent is ready.`;

export interface OldBlueCommandIO {
  /** Tests replace the daemon call. */
  ensure?: (fresh: boolean) => Promise<DefaultAssistantReceipt>;
  print?: (text: string) => void;
  error?: (text: string) => void;
}

const NO_DAEMON = /no daemon running|daemon is not running/i;

/** `bellox oldblue`. Returns the exit code: 0 done, 1 not ready or failed, 2 wrong usage. */
export async function handleOldBlueCommand(args: readonly string[], io: OldBlueCommandIO = {}): Promise<number> {
  const print = io.print ?? ((text: string) => console.log(text));
  const printError = io.error ?? ((text: string) => console.error(text));
  const [action, ...rest] = args;
  if (action === undefined || action === 'help' || action === '--help' || action === '-h') {
    if (rest.length > 0) {
      printError('Error: Invalid oldblue arguments. Run: bellox oldblue --help');
      return 2;
    }
    print(OLDBLUE_USAGE);
    return 0;
  }
  const json = rest.includes('--json');
  if (action !== 'ensure' || new Set(rest).size !== rest.length || rest.some((arg) => arg !== '--fresh' && arg !== '--json')) {
    if (json) print(JSON.stringify({ error: 'Invalid oldblue arguments. Run: bellox oldblue --help', code: 'usage' }));
    else printError('Error: Invalid oldblue arguments. Run: bellox oldblue --help');
    return 2;
  }
  try {
    const receipt = await (io.ensure ?? ensureDaemonAssistant)(rest.includes('--fresh'));
    if (json) {
      print(JSON.stringify(receipt));
    } else {
      print(`OldBlue: ${receipt.status}${receipt.sessionId ? ` (session ${receipt.sessionId})` : ''}`);
      if (receipt.retiredSessionId) print(`Archived OldBlue session: ${receipt.retiredSessionId}`);
      if (receipt.status === 'waiting-for-provider') {
        print('No coding agent is ready on this machine yet. OldBlue starts once one is: run bellox oldblue ensure again.');
      }
    }
    return receipt.status === 'waiting-for-provider' || !receipt.sessionId ? 1 : 0;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'OldBlue could not be ensured.';
    const message = NO_DAEMON.test(reason) ? `${reason}. Start the BellOx daemon with bellox daemon start, then run this again.` : reason;
    if (json) print(JSON.stringify({ error: message, code: 'failed' }));
    else printError(`Error: ${message}`);
    return 1;
  }
}
