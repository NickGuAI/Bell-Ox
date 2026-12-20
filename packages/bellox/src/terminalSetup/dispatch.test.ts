import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleSetupCommand } from './dispatch';
import { handleSetupCommand as integration } from '@/commands/setup';
import { handleTerminalSetupCommand as account } from './command';

vi.mock('@/commands/setup', () => ({ handleSetupCommand: vi.fn() }));
vi.mock('./command', () => ({ handleTerminalSetupCommand: vi.fn() }));
beforeEach(() => vi.clearAllMocks());

describe('account setup and existing integration routes', () => {
    it.each([
        { args: [] }, { args: ['--server', 'https://server.example'] },
        { args: ['--server=https://server.example', '--link-account'] },
        { args: ['--recovery-file', 'fixture-recovery.json'] },
    ])('routes account setup $args without selecting integrations', async ({ args }) => {
        await handleSetupCommand(args);
        expect(account).toHaveBeenCalledExactlyOnceWith(args);
        expect(integration).not.toHaveBeenCalled();
    });
    it.each([
        { args: ['google-workspace', '--credentials', 'fixture-client.json'] },
        { args: ['github'] }, { args: ['ticktick'] }, { args: ['--all'] },
        { args: ['--tracker', 'github'] },
        { args: ['--project', 'fixture-project', '--place', 'example/tasks'] },
        { args: ['--json'] }, { args: ['google-workspace', '--help'] },
    ])('preserves explicit integration setup $args', async ({ args }) => {
        await handleSetupCommand(args);
        expect(integration).toHaveBeenCalledExactlyOnceWith(args);
        expect(account).not.toHaveBeenCalled();
    });
    it.each(['--help', '-h', 'help'])('shows both setup modes for %s', async arg => {
        await handleSetupCommand([arg]);
        expect(account).toHaveBeenCalledExactlyOnceWith(['--help']);
        expect(integration).toHaveBeenCalledExactlyOnceWith(['--help']);
    });
});
