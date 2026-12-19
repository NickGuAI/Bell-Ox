import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { updateSettings } from '@/persistence';
import { authChallenge, encodeBase64 } from '@/api/encryption';
import { createLegacyRecoveryCredentials } from '@/resume/localHappyHerdAgentAuth';

type Recovery = { version: 1; serverUrl: string; secret: string };
type StoredIdentity = {
    version?: number;
    serverUrl: string;
    secret?: string;
    encryption?: { publicKey?: string; machineKey?: string };
};
export type IdentityOptions = { homeDir: string; serverUrl: string; recoveryFile?: string };

export function normalizeServerUrl(value: string): string {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
        throw new Error('Server must be an HTTP(S) origin without credentials, query, or path.');
    }
    return url.origin;
}

async function readJson(file: string): Promise<StoredIdentity | null> {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        // eslint-disable-next-line preserve-caught-error -- JSON parse errors may contain account secrets.
        throw new Error('Stored identity is unreadable; restore it before continuing.');
    }
}

function secretBytes(value: unknown): Uint8Array {
    if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) throw new Error('Invalid account recovery secret.');
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length !== 32 || bytes.toString('base64') !== value) throw new Error('Invalid account recovery secret.');
    return bytes;
}

async function saveJson(file: string, data: unknown, exists: boolean): Promise<void> {
    if (!exists) return writeFile(file, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporary, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
        await rename(temporary, file);
    } finally { await unlink(temporary).catch(() => {}); }
}

/** Existing signed challenge contract; no app, new endpoint, or locally minted token. */
export async function authenticateIdentity(serverUrl: string, secret: Uint8Array): Promise<string> {
    const { challenge, signature, publicKey } = authChallenge(secret);
    try {
        const { data } = await axios.post(`${serverUrl}/v1/auth`, {
            challenge: encodeBase64(challenge), signature: encodeBase64(signature), publicKey: encodeBase64(publicKey),
        }, { timeout: 15_000, headers: { 'X-Happy-Client': 'cli-terminal-setup/1' } });
        if (data.success === true && typeof data.token === 'string' && data.token) return data.token;
    } catch { /* Transport errors may contain the request or bearer token. */ }
    throw new Error('Account authentication failed. Check the selected server and retry setup.');
}

/** Save the recovery seed before enrollment so an interrupted request can be retried. */
export async function setupIdentity(options: IdentityOptions): Promise<{ serverUrl: string; recoveryFile: string }> {
    const serverUrl = normalizeServerUrl(options.serverUrl);
    const recoveryFile = join(options.homeDir, 'account-recovery.json');
    const agentFile = join(options.homeDir, 'agent.key');
    const accessFile = join(options.homeDir, 'access.key');
    const settingsFile = join(options.homeDir, 'settings.json');
    const [stored, account, machine, settings, restored] = await Promise.all([
        readJson(recoveryFile), readJson(agentFile), readJson(accessFile), readJson(settingsFile),
        options.recoveryFile ? readJson(options.recoveryFile) : Promise.resolve(null),
    ]);
    if (options.recoveryFile && !restored) throw new Error('Recovery file does not exist.');
    if (settings?.serverUrl && normalizeServerUrl(settings.serverUrl) !== serverUrl) {
        throw new Error('This home uses another server. Use a fresh home for a different server.');
    }
    const recovery = restored ?? stored;
    if (recovery && (recovery.version !== 1 || normalizeServerUrl(recovery.serverUrl) !== serverUrl)) {
        throw new Error('Recovery identity belongs to another server.');
    }
    if (machine && !recovery && !account) {
        throw new Error('Link account control with machine auth login before running setup in this home.');
    }
    const secret = recovery ? secretBytes(recovery.secret) : account ? secretBytes(account.secret) : randomBytes(32);
    const encoded = encodeBase64(secret);
    if ((account && account.secret !== encoded) || (stored && (stored.secret !== encoded || normalizeServerUrl(stored.serverUrl) !== serverUrl))) {
        throw new Error('This home already holds another account. Use a fresh home to restore.');
    }
    const content = createLegacyRecoveryCredentials('', secret).contentKeyPair;
    if (machine?.encryption) {
        secretBytes(machine.encryption.publicKey);
        secretBytes(machine.encryption.machineKey);
    }
    if (machine && machine.secret !== encoded && machine.encryption?.publicKey !== encodeBase64(content.publicKey)) {
        throw new Error('Machine credentials belong to another account. Use a fresh home.');
    }
    await mkdir(options.homeDir, { recursive: true, mode: 0o700 });
    const identity: Recovery = { version: 1, serverUrl, secret: encoded };
    if (!stored) await writeFile(recoveryFile, JSON.stringify(identity), { flag: 'wx', mode: 0o600 });
    const token = await authenticateIdentity(serverUrl, secret);
    // Existing account/machine credential formats, distinct per-machine data key.
    await saveJson(agentFile, { token, secret: encoded }, Boolean(account));
    if (!machine) await writeFile(accessFile, JSON.stringify({ token, encryption: {
        publicKey: encodeBase64(content.publicKey), machineKey: encodeBase64(randomBytes(32)),
    } }), { flag: 'wx', mode: 0o600 });
    if (machine) await saveJson(accessFile, { ...machine, token }, true);
    await updateSettings(current => ({ ...current, serverUrl, webappUrl: serverUrl }), settingsFile);
    return { serverUrl, recoveryFile };
}
