import { handleSetupCommand as handleIntegrationSetupCommand } from '@/commands/setup';
import { handleTerminalSetupCommand } from './command';

/** Keep explicit integration setup available beside account onboarding. */
export async function handleSetupCommand(args: string[]): Promise<void> {
    if (args.length === 1 && ['--help', '-h', 'help'].includes(args[0])) {
        await handleTerminalSetupCommand(['--help']);
        await handleIntegrationSetupCommand(['--help']);
        return;
    }
    if (args.length === 0 || args.some(arg => /^--(server|recovery-file|link-account)(=|$)/.test(arg))) {
        await handleTerminalSetupCommand(args);
    } else {
        await handleIntegrationSetupCommand(args);
    }
}
