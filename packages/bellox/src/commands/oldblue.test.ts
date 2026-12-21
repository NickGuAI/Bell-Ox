import { describe, expect, it, vi } from 'vitest';
import type { DefaultAssistantReceipt } from '@/daemon/defaultAssistant';
import { handleOldBlueCommand, OLDBLUE_USAGE } from './oldblue';

const receipt: DefaultAssistantReceipt = {
    schemaVersion: 1, type: 'default-assistant', sessionId: 'session-1', commanderId: 'oldblue', machineId: 'machine-one', status: 'created',
};

async function run(args: string[], ensure?: (fresh: boolean) => Promise<DefaultAssistantReceipt>) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await handleOldBlueCommand(args, { ensure, print: (text) => stdout.push(text), error: (text) => stderr.push(text) });
    return { code, stdout, stderr };
}

describe('bellox oldblue', () => {
    it('prints its help', async () => {
        for (const args of [[], ['--help'], ['help']]) {
            expect(await run(args)).toEqual({ code: 0, stdout: [OLDBLUE_USAGE], stderr: [] });
        }
    });

    it('reports the session that ensure returns, once per call', async () => {
        const ensure = vi.fn(async () => receipt);
        expect(await run(['ensure', '--json'], ensure)).toEqual({ code: 0, stdout: [JSON.stringify(receipt)], stderr: [] });
        expect(ensure).toHaveBeenCalledTimes(1);
        expect(ensure).toHaveBeenCalledWith(false);

        const again = vi.fn(async () => ({ ...receipt, status: 'existing' as const }));
        expect((await run(['ensure'], again)).stdout).toEqual(['OldBlue: existing (session session-1)']);
    });

    it('passes --fresh through and names the archived session', async () => {
        const ensure = vi.fn(async () => ({ ...receipt, sessionId: 'session-2', retiredSessionId: 'session-1' }));
        const result = await run(['ensure', '--fresh'], ensure);
        expect(ensure).toHaveBeenCalledWith(true);
        expect(result).toEqual({ code: 0, stdout: ['OldBlue: created (session session-2)', 'Archived OldBlue session: session-1'], stderr: [] });
    });

    it('exits 1 while no coding agent is ready', async () => {
        const result = await run(['ensure'], async () => ({ ...receipt, sessionId: null, status: 'waiting-for-provider' }));
        expect(result.code).toBe(1);
        expect(result.stdout[0]).toBe('OldBlue: waiting-for-provider');
        expect(result.stdout[1]).toMatch(/No coding agent is ready/);
    });

    it('preserves the runtime error and points to native setup and status without retrying', async () => {
        const noDaemon = vi.fn(async () => { throw new Error('No daemon running, no state file found'); });
        const message = 'No daemon running, no state file found. bellox oldblue ensure uses the explicit HappyHerd runtime integration. For native OldBlue, run bellox setup; inspect saved state with bellox oldblue status --json.';
        const text = await run(['ensure'], noDaemon);
        expect(text.code).toBe(1);
        expect(text.stderr).toEqual([`Error: ${message}`]);
        expect(text.stdout).toEqual([]);
        expect(noDaemon).toHaveBeenCalledTimes(1);
        const json = await run(['ensure', '--json'], noDaemon);
        expect(json.code).toBe(1);
        expect(JSON.parse(json.stdout[0])).toEqual({ code: 'failed', error: message });
        expect(json.stderr).toEqual([]);
        expect(noDaemon).toHaveBeenCalledTimes(2);
    });

    it('refuses wrong usage with exit 2 and never calls the daemon', async () => {
        const ensure = vi.fn(async () => receipt);
        for (const args of [['start'], ['ensure', '--bogus'], ['ensure', '--json', '--json'], ['ensure', 'extra'], ['--help', 'extra']]) {
            expect((await run(args, ensure)).code).toBe(2);
        }
        expect(JSON.parse((await run(['ensure', '--json', '--now'], ensure)).stdout[0])).toMatchObject({ code: 'usage' });
        expect(ensure).not.toHaveBeenCalled();
    });
});
