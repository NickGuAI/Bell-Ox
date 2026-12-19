import axios from 'axios';
import { readCredentials } from '../credentials';
import { authChallenge, decodeBase64, encodeBase64, libsodiumEncryptForPublicKey } from '../encryption';
import type { Config } from '../config';

const CLIENT_HEADER = { 'X-Happy-Client': 'cli-control-plane/0.1.0' };
const REQUEST_TIMEOUT_MS = 15_000;

/** Approve the existing server account-link contract using an account-owning terminal. */
export async function authApprove(config: Config, publicKey: string): Promise<void> {
    // Require the whole canonical public key, never a truncated key or an auth URI.
    const recipient = decodeBase64(publicKey);
    if (recipient.length !== 32 || encodeBase64(recipient) !== publicKey) {
        throw new Error('Expected the complete base64 public key printed by machine auth login.');
    }
    const credentials = readCredentials(config);
    if (!credentials || credentials.secret.length !== 32) {
        throw new Error('Account control is not linked on this terminal. Use an existing account-owning terminal.');
    }

    try {
        // Prove that the stored secret and authenticated account describe the same owner.
        // A machine data key is never promoted into account authority.
        const { challenge, signature, publicKey: accountPublicKey } = authChallenge(credentials.secret);
        const tokenResponse = await axios.post(`${config.serverUrl}/v1/auth`, {
            challenge: encodeBase64(challenge),
            signature: encodeBase64(signature),
            publicKey: encodeBase64(accountPublicKey),
        }, { headers: CLIENT_HEADER, timeout: REQUEST_TIMEOUT_MS });
        const verifiedToken = tokenResponse.data?.token;
        if (typeof verifiedToken !== 'string' || !verifiedToken) throw new Error('Invalid account token');
        const profileOptions = (token: string) => ({
            headers: { ...CLIENT_HEADER, Authorization: `Bearer ${token}` },
            timeout: REQUEST_TIMEOUT_MS,
        });
        const [storedProfile, verifiedProfile] = await Promise.all([
            axios.get(`${config.serverUrl}/v1/account/profile`, profileOptions(credentials.token)),
            axios.get(`${config.serverUrl}/v1/account/profile`, profileOptions(verifiedToken)),
        ]);
        const accountId = storedProfile.data?.id;
        if (typeof accountId !== 'string' || !accountId || verifiedProfile.data?.id !== accountId) {
            throw new Error('Account identity mismatch');
        }
        const response = libsodiumEncryptForPublicKey(credentials.secret, recipient);
        const approval = await axios.post(`${config.serverUrl}/v1/auth/account/response`, {
            publicKey,
            response: encodeBase64(response),
        }, profileOptions(credentials.token));
        if (approval.data?.success !== true) throw new Error('Approval not acknowledged');
    } catch {
        // Transport errors can embed bearer tokens and encrypted request bodies.
        throw new Error('Account approval failed. Check the server, account identity, and pending public key.');
    }
    console.log('Account approval submitted. Check the requesting terminal for its login result.');
}
