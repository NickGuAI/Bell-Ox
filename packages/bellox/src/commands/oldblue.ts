import type { DefaultAssistantReceipt } from '@/daemon/defaultAssistant';
import { handleNativeRoleCommand, isNativeRoleCommand, NATIVE_ROLE_HELP } from '../native/roleCommands.js';

export const OLDBLUE_USAGE = NATIVE_ROLE_HELP;

export interface OldBlueCommandIO {
  home?: string;
  /** Tests replace the daemon call. */
  ensure?: (fresh: boolean) => Promise<DefaultAssistantReceipt>;
  print?: (text: string) => void;
  error?: (text: string) => void;
}

const NO_DAEMON = /no daemon running|daemon is not running/i;

/** `bellox oldblue`. Returns the exit code: 0 done, 1 not ready or failed, 2 wrong usage. */
export async function handleOldBlueCommand(args: readonly string[], io: OldBlueCommandIO = {}): Promise<number> {
  if (isNativeRoleCommand(['oldblue', ...args]) && (args[0] === 'status' || args[0] === 'show')) {
    return handleNativeRoleCommand(['oldblue', ...args], io);
  }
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
    const ensure = io.ensure ?? (await import('../daemon/controlClient')).ensureDaemonAssistant;
    const receipt = await ensure(rest.includes('--fresh'));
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
    const message = NO_DAEMON.test(reason) ? `${reason}. bellox oldblue ensure uses the explicit HappyHerd runtime integration. For native OldBlue, run bellox setup; inspect saved state with bellox oldblue status --json.` : reason;
    if (json) print(JSON.stringify({ error: message, code: 'failed' }));
    else printError(`Error: ${message}`);
    return 1;
  }
}
