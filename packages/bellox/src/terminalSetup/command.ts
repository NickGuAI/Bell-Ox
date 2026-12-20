import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { authLogin } from 'happyherd-control-agent/auth';
import { configuration } from '@/configuration';
import { handleServerCommand } from '@/commands/server';
import { normalizeServerUrl, setupIdentity } from './identity';

const LOCAL_SERVER = 'http://127.0.0.1:3005';
type Dependencies = {
    homeDir?: string;
    server?: typeof handleServerCommand;
    identity?: typeof setupIdentity;
    ready?: (url: string) => Promise<boolean>;
    login?: typeof authLogin;
    output?: (line: string) => void;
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
        output('bellox setup [--server URL] [--recovery-file FILE | --link-account]\nCreates or restores an account in this home. --link-account requests approval from an existing account terminal.\nDefaults to the bundled local server. When setup starts it, keep this terminal open and use a second terminal.\nCopy account-recovery.json to a safe private location; it grants full account access.');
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
    const finish = async () => {
        if (values['link-account']) await (deps.login ?? authLogin)({
            homeDir, serverUrl, credentialPath: join(homeDir, 'agent.key'),
        }, { approveCommand: 'bellox machine auth approve' });
        const receipt = await (deps.identity ?? setupIdentity)({ homeDir, serverUrl, recoveryFile: values['recovery-file'] });
        output(`Account ready on ${receipt.serverUrl}`);
        output(`Recovery file: ${receipt.recoveryFile}. Copy it to a safe private location; it grants full account access.`);
        output('Next: bellox daemon start; then bellox project create --name "My project" --json');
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
}
