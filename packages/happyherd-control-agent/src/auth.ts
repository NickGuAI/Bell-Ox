import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { encodeBase64, decodeBase64, decryptBoxBundle, getRandomBytes } from './encryption';
import { writeCredentials, clearCredentials, readCredentials } from './credentials';
import type { Config } from './config';

export { authApprove } from './terminalAuth/approve';

const POLL_INTERVAL_MS = 1000;
const AUTH_TIMEOUT_MS = 120_000; // 2 minutes

export type AuthRequestResponse = {
    state: 'requested' | 'authorized';
    token?: string;
    response?: string; // base64-encoded encrypted account secret
};

export type AuthPresentationOptions = {
    loginCommand?: string;
    approveCommand?: string;
};

export async function authLogin(config: Config, options: AuthPresentationOptions = {}): Promise<void> {
    // 1. Generate ephemeral box keypair
    const seed = getRandomBytes(32);
    const keypair = tweetnacl.box.keyPair.fromSecretKey(seed);

    // 2. POST /v1/auth/account/request with publicKey
    const publicKeyBase64 = encodeBase64(keypair.publicKey);
    try {
        await axios.post(`${config.serverUrl}/v1/auth/account/request`, {
            publicKey: publicKeyBase64,
        }, {
            headers: { 'X-Happy-Client': 'cli-control-plane/0.1.0' },
            timeout: 15_000,
        });
    } catch {
        throw new Error('Failed to initiate authentication. Check the server and try again.');
    }

    // 3. Show a public request key for approval on an account-owning terminal.
    const approveCommand = options.approveCommand ?? 'bellox machine auth approve';
    console.log('');
    console.log('## Authentication');
    console.log(`- Server: ${config.serverUrl}`);
    console.log('- Action: On a terminal already linked to this account and server, run:');
    console.log(`  ${approveCommand} '${publicKeyBase64}'`);
    console.log('- This grants account-wide control. Verify the requesting terminal before approval.');
    console.log('');

    // 4. Poll until authorized or timeout
    const startTime = Date.now();
    while (Date.now() - startTime < AUTH_TIMEOUT_MS) {
        await sleep(POLL_INTERVAL_MS);

        let result: AuthRequestResponse;
        try {
            const resp = await axios.post(`${config.serverUrl}/v1/auth/account/request`, {
                publicKey: publicKeyBase64,
            }, {
                headers: { 'X-Happy-Client': 'cli-control-plane/0.1.0' },
                timeout: Math.max(1, Math.min(15_000, AUTH_TIMEOUT_MS - (Date.now() - startTime))),
            });
            result = resp.data as AuthRequestResponse;
        } catch {
            throw new Error('Authentication polling failed. Check the server and try again.');
        }

        if (result.state === 'authorized' && result.token && result.response) {
            // 5. Decrypt the response to get account secret
            const encryptedResponse = decodeBase64(result.response);
            const secret = decryptBoxBundle(encryptedResponse, keypair.secretKey);
            if (!secret || secret.length !== 32) {
                throw new Error('Failed to decrypt auth response');
            }

            // 6. Save credentials
            writeCredentials(config, result.token, secret);

            console.log('## Authentication');
            console.log('- Status: Authenticated');
            return;
        }
    }

    throw new Error('Authentication timed out. Please try again.');
}

export async function authLogout(config: Config): Promise<void> {
    clearCredentials(config);
    console.log('## Authentication');
    console.log('- Status: Logged out');
    console.log('- Credentials: Cleared');
}

export async function authStatus(
    config: Config,
    options: AuthPresentationOptions = {},
): Promise<void> {
    const creds = readCredentials(config);
    const loginCommand = options.loginCommand ?? 'happyherd-control-agent auth login';
    console.log('## Authentication');
    if (creds) {
        console.log('- Status: Authenticated');
        console.log(`- Public Key: \`${encodeBase64(creds.contentKeyPair.publicKey)}\``);
    } else {
        console.log('- Status: Not authenticated');
        console.log(`- Action: Run \`${loginCommand}\` to authenticate.`);
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}
