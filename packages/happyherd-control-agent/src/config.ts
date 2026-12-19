import { homedir } from 'node:os';
import { join } from 'node:path';

export type Config = {
    serverUrl: string;
    homeDir: string;
    credentialPath: string;
};

export function loadConfig(): Config {
    /* rename:preserve */
    const serverUrl = (process.env.HAPPYHERD_SERVER_URL ?? process.env.HAPPY_SERVER_URL ?? 'https://api.cluster-fluster.com').replace(/\/+$/, '');
    const homeOverride = process.env.BELLOX_HOME_DIR;
    const homeDir = homeOverride?.startsWith('~')
        ? join(homedir(), homeOverride.slice(1))
        : homeOverride || join(homedir(), '.bellox');
    /* /rename:preserve */
    const credentialPath = join(homeDir, 'agent.key');
    return { serverUrl, homeDir, credentialPath };
}
