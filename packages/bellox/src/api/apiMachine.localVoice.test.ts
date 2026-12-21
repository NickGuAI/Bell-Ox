import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuration } from '@/configuration';
import {
    LocalVoiceStatusSchema,
    VOICE_RPC_METHODS,
} from '@happyherd/wire';
import { ApiMachineClient } from './apiMachine';
import type { Machine } from './types';
import { decodeBase64, decrypt, encodeBase64, encrypt } from './encryption';
import type { RpcHandlerManager } from './rpc/RpcHandlerManager';

vi.mock('./optionalIntegration', async () => {
    const { LocalVoiceService } = await import('@/voice/localVoiceService');
    return { loadOptionalIntegration: vi.fn(() => LocalVoiceService) };
});
import { loadOptionalIntegration } from './optionalIntegration';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
});

describe.each(['legacy', 'dataKey'] as const)('local voice RPC over %s machine encryption', (encryptionVariant) => {
    it('does not load or register voice in the default CLI', async () => {
        vi.stubEnv('BELLOX_LEGACY_VOICE_MODULE', undefined);
        const happyHomeDir = join(tmpdir(), 'bellox-default-machine');
        const machine: Machine = {
            id: 'default-machine',
            metadata: {
                host: 'default-host',
                platform: process.platform,
                happyCliVersion: 'test',
                homeDir: happyHomeDir,
                happyHomeDir,
                happyLibDir: join(happyHomeDir, 'lib'),
            },
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant,
        };
        let client: ApiMachineClient | undefined;
        try {
            client = new ApiMachineClient('fixture-token', machine);
            const manager = (client as unknown as { rpcHandlerManager: RpcHandlerManager }).rpcHandlerManager;
            for (const method of Object.values(VOICE_RPC_METHODS)) {
                expect(manager.hasHandler(method), method).toBe(false);
            }
            expect(loadOptionalIntegration).not.toHaveBeenCalled();
        } finally {
            await client?.shutdown();
        }
    });

    it('registers the bounded local voice API on the existing machine RPC scope', async () => {
        vi.stubEnv('BELLOX_LEGACY_VOICE_MODULE', '/optional/local-voice.cjs');
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happyherd-local-voice-rpc-'));
        const originalHappyHerdHomeDir = configuration.happyHomeDir;
        Object.defineProperty(configuration, 'happyHomeDir', {
            configurable: true,
            enumerable: true,
            writable: true,
            value: happyHomeDir,
        });
        const machine: Machine = {
            id: 'voice-machine',
            metadata: { host: 'voice-host', platform: process.platform, happyCliVersion: 'test', homeDir: happyHomeDir, happyHomeDir, happyLibDir: join(happyHomeDir, 'lib') },
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
            encryptionKey: new Uint8Array(32).fill(7),
            encryptionVariant,
        };
        let client: ApiMachineClient | undefined;
        try {
            client = new ApiMachineClient('fixture-token', machine);
            expect(loadOptionalIntegration).toHaveBeenCalledExactlyOnceWith(
                'BELLOX_LEGACY_VOICE_MODULE', 'LocalVoiceService',
            );
            const manager = (client as unknown as { rpcHandlerManager: RpcHandlerManager }).rpcHandlerManager;
            const registered = [
                VOICE_RPC_METHODS.status,
                VOICE_RPC_METHODS.install,
                VOICE_RPC_METHODS.uploadStart,
                VOICE_RPC_METHODS.uploadChunk,
                VOICE_RPC_METHODS.transcribe,
                VOICE_RPC_METHODS.speak,
                VOICE_RPC_METHODS.operation,
                VOICE_RPC_METHODS.read,
                VOICE_RPC_METHODS.cancel,
                VOICE_RPC_METHODS.release,
            ];
            for (const method of registered) expect(manager.hasHandler(method), method).toBe(true);
            const response = await manager.handleRequest({
                method: `${machine.id}:${VOICE_RPC_METHODS.status}`,
                params: encodeBase64(encrypt(machine.encryptionKey, encryptionVariant, {})),
            });
            const status = LocalVoiceStatusSchema.parse(decrypt(machine.encryptionKey, encryptionVariant, decodeBase64(response)));
            // A fresh home has no speech assets. Recognition supports Apple
            // Silicon; playback also supports Linux x64. Other targets report
            // unsupported, including Windows and Intel Macs.
            const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64';
            const linuxX64 = process.platform === 'linux' && process.arch === 'x64';
            expect(status).toMatchObject({
                stt: { state: appleSilicon ? 'not-installed' : 'unsupported' },
                tts: { state: appleSilicon || linuxX64 ? 'not-installed' : 'unsupported' },
            });
            const service = (client as unknown as { localVoiceService: { root: string } }).localVoiceService;
            expect(service.root).toBe(join(happyHomeDir, 'local-voice'));
            await expect(stat(join(happyHomeDir, 'local-voice', 'operations'))).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
            const shutdown = client?.shutdown();
            Object.defineProperty(configuration, 'happyHomeDir', {
                configurable: true,
                enumerable: true,
                writable: true,
                value: originalHappyHerdHomeDir,
            });
            await Promise.all([shutdown, rm(happyHomeDir, { recursive: true, force: true })]);
        }
    });
});
