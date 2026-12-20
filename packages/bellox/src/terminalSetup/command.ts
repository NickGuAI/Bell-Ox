import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { authLogin } from 'happyherd-control-agent/auth';
import { configuration } from '@/configuration';
import { handleServerCommand } from '@/commands/server';
import { askInTerminal } from '@/commands/setup';
import { runFirstRun } from './firstRun';
import { normalizeServerUrl, setupIdentity } from './identity';

const LOCAL_SERVER = 'http://127.0.0.1:3005';
type Dependencies = {
    homeDir?: string;
    server?: typeof handleServerCommand;
    identity?: typeof setupIdentity;
    ready?: (url: string) => Promise<boolean>;
    login?: typeof authLogin;
    output?: (line: string) => void;
    /** The steps after the account: Drive folder, Hub, OldBlue and the handover. */
    firstRun?: typeof runFirstRun;
    /** Whether a person answers questions here; by default, whether this is a terminal. */
    interactive?: boolean;
    ask?: (question: string) => Promise<string | undefined>;
    /** The process exit status; a setup-owned server sets it again when it stops. */
    exitCode?: { get(): number | string | null | undefined; set(code: number): void };
};
async function ready(url: string): Promise<boolean> {
    try {
        const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
        const body = await response.json() as { status?: string; service?: string };
        return response.ok && body.status === 'ok' && body.service === 'happyherd-server';
    } catch { return false; }
}

export async function handleTerminalSetupCommand(args: string[], deps: Dependencies = {}): Promise<void> {
    const { values } = parseArgs({ args, allowPositionals: false, options: {
        server: { type: 'string' }, 'recovery-file': { type: 'string' }, 'link-account': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    const output = deps.output ?? console.log;
    if (values.help) {
        output([
            'bellox setup [--server URL] [--recovery-file FILE | --link-account]',
            'Creates or restores an account in this home. --link-account requests approval from an existing account terminal.',
            'Defaults to the bundled local server. When setup starts it, keep this terminal open and use a second terminal.',
            'Copy account-recovery.json to a safe private location; it grants full account access.',
            'Then setup finishes the first run, each step once the one before it is done:',
            '  the BellOx folder in Google Drive (bellox drive ensure),',
            '  the Hub copied into that folder (bellox hub ensure),',
            '  OldBlue in the BellOx daemon (bellox oldblue ensure),',
            '  and the handover text with the links of the Hub and the folder.',
            'It uses the Google account BellOx already uses, or, in a terminal, the one gwscli is signed in as once you say',
            'yes; it never starts a sign-in. In a terminal it asks before it starts the BellOx daemon. Running setup again',
            'keeps what is done. Exit status: 0 done, 2 you must act (see the next steps), 1 error.',
        ].join('\n'));
        return;
    }
    const homeDir = deps.homeDir ?? configuration.happyHomeDir;
    if (values['link-account'] && values['recovery-file']) throw new Error('Choose --link-account or --recovery-file.');
    if (values['link-account']) for (const file of ['access.key', 'agent.key', 'account-recovery.json']) {
        try { await readFile(join(homeDir, file)); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
        throw new Error('--link-account requires a fresh home. Use machine auth login for existing account control.');
    }
    let saved: { serverUrl?: string } = {};
    try { saved = JSON.parse(await readFile(join(homeDir, 'settings.json'), 'utf8')); }
    catch (error) {
        // eslint-disable-next-line preserve-caught-error -- Home settings parse errors may include private content.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Cannot read home settings.');
    }
    const serverUrl = normalizeServerUrl(values.server ?? process.env.HAPPYHERD_SERVER_URL ?? saved.serverUrl ?? LOCAL_SERVER);
    if (saved.serverUrl && normalizeServerUrl(saved.serverUrl) !== serverUrl) {
        throw new Error('This home uses another server. Use a fresh home for a different server.');
    }
    const exitCode = deps.exitCode ?? { get: () => process.exitCode, set: (code: number) => { process.exitCode = code; } };
    let status: number | undefined;
    const finish = async () => {
        if (values['link-account']) await (deps.login ?? authLogin)({
            homeDir, serverUrl, credentialPath: join(homeDir, 'agent.key'),
        }, { approveCommand: 'bellox machine auth approve' });
        const receipt = await (deps.identity ?? setupIdentity)({ homeDir, serverUrl, recoveryFile: values['recovery-file'] });
        output(`Account ready on ${receipt.serverUrl}`);
        output(`Recovery file: ${receipt.recoveryFile}. Copy it to a safe private location; it grants full account access.`);
        status = await (deps.firstRun ?? runFirstRun)({
            homeDir, output,
            interactive: deps.interactive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true),
            ask: deps.ask ?? askInTerminal,
        });
        exitCode.set(status);
    };
    if (await (deps.ready ?? ready)(serverUrl)) { await finish(); return; }
    if (serverUrl !== LOCAL_SERVER) throw new Error('Selected server is unavailable. Start it and run setup again.');
    output('Starting the bundled local server. Keep this terminal open; use another terminal for commands.');
    await (deps.server ?? handleServerCommand)(['--host', '127.0.0.1', '--port', '3005', '--no-persist'], async (_url, signal) => {
        for (let attempt = 0; attempt < 60; attempt++) {
            if (signal.aborted) throw new Error('Local server stopped during setup.');
            if (await (deps.ready ?? ready)(serverUrl)) { await finish(); return; }
            await new Promise(resolve => setTimeout(resolve, 500));
        }
        throw new Error('Local server did not become ready.');
    });
    // The server sets its exit status when it stops. A server error keeps its
    // nonzero status; a clean stop keeps setup's own, 2 while the user must act.
    if (status !== undefined && !Number(exitCode.get() ?? 0)) exitCode.set(status);
}
