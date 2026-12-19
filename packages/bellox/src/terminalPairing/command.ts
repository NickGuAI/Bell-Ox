import { checkDevicePairing, confirmDevicePairing, type PairingClient, type PairingCheck, type PairingConfirmation } from './index';

export const terminalPairingHelp = `machine pair check CODE [--json]
machine pair confirm CODE --machine ID --host HOST --request-id ID [--json]

Check shows the exact machine and host to review. Confirm uses that identity.
Both terminals must already use the same account and server. Pairing does not
sign in a machine or transfer account credentials. Reuse the request ID only
when retrying the same confirmation after a lost response.`;

export async function handleTerminalPairingCommand(
  args: string[],
  dependencies: { createClient: () => Promise<PairingClient>; output: (value: string) => void; setExitCode: (code: number) => void },
): Promise<void> {
  const [action, code, ...rest] = args;
  if ((action !== 'check' && action !== 'confirm') || !code) throw new Error(terminalPairingHelp);
  const flags: Record<string, string | true> = {};
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag in flags) throw new Error(`Duplicate option: ${flag}`);
    if (flag === '--json') flags[flag] = true;
    else if (action === 'confirm' && ['--machine', '--host', '--request-id'].includes(flag)) {
      const value = rest[++index];
      if (!value || value.startsWith('--')) throw new Error(`Value required: ${flag}`);
      flags[flag] = value;
    } else throw new Error(`Unknown option: ${flag}`);
  }
  if (action === 'confirm' && ['--machine', '--host', '--request-id'].some((flag) => typeof flags[flag] !== 'string')) {
    throw new Error(terminalPairingHelp);
  }
  const client = await dependencies.createClient();
  let receipt: PairingCheck | PairingConfirmation = await checkDevicePairing(client, code);
  if (action === 'confirm' && (receipt.status === 'pending' || receipt.status === 'used')) {
    const target = { machineId: flags['--machine'] as string, host: flags['--host'] as string };
    receipt = receipt.status === 'pending' && (receipt.target.machineId !== target.machineId || receipt.target.host !== target.host)
      ? { status: 'identity' }
      : await confirmDevicePairing(client, target, code, flags['--request-id'] as string);
  }
  if (flags['--json']) dependencies.output(JSON.stringify(receipt));
  else if (receipt.status === 'pending') {
    dependencies.output(`Machine: ${receipt.target.host} (${receipt.target.machineId})`);
    dependencies.output(`Expires: ${new Date(receipt.target.expiresAt).toISOString()}`);
    dependencies.output('Review this identity, then run machine pair confirm with --machine, --host and a new --request-id.');
  } else if (receipt.status === 'connected') dependencies.output(`Connected: ${receipt.host} (${receipt.machineId})`);
  else dependencies.output(`Device pairing: ${receipt.status}`);
  if (receipt.status !== 'pending' && receipt.status !== 'connected') dependencies.setExitCode(1);
}
