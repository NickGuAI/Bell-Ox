import {
  DevicePairingCheckResponseSchema,
  DevicePairingConfirmRequestSchema,
  DevicePairingConfirmResponseSchema,
  DevicePairingIdentitySchema,
} from '@happyherd/wire';
import type { DecryptedMachine, HappyHerdControlClient } from 'happyherd-control-agent/control';

export type PairingClient = Pick<HappyHerdControlClient, 'listMachines' | 'callMachineRpc'>;
export type PairingFailure = 'invalid' | 'not_found' | 'expired' | 'cancelled' | 'used' | 'collision' | 'unavailable' | 'network' | 'identity';
export type PairingTarget = { machineId: string; host: string; expiresAt: number };
export type PairingCheck = { status: 'pending'; target: PairingTarget } | { status: PairingFailure };
export type PairingConfirmation = { status: 'connected'; machineId: string; host: string } | { status: PairingFailure };

/** Whole-code formats from the app client, without truncating or discarding letters. */
export function normalizeDevicePairingCode(value: string): string | null {
  const trimmed = value.trim();
  if (/^\d{8}$/.test(trimmed)) return trimmed;
  if (/^\d{4}[- ]\d{4}$/.test(trimmed)) return trimmed.replace(/[- ]/, '');
  return null;
}

function supportsPairing(machine: DecryptedMachine): boolean {
  const metadata = machine.metadata;
  return typeof metadata === 'object' && metadata !== null
    && 'devicePairingProtocolVersion' in metadata && metadata.devicePairingProtocolVersion === 1;
}

async function pairingRPC(client: PairingClient, machine: DecryptedMachine, method: string, params: Record<string, unknown>): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      client.callMachineRpc(machine, method, params, { connectTimeoutMs: 4_000, responseTimeoutMs: 4_000 }),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Device unavailable')), 8_000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The authenticated control client's catalog is the only source of candidates. */
export async function checkDevicePairing(client: PairingClient, value: string): Promise<PairingCheck> {
  const code = normalizeDevicePairingCode(value);
  if (!code) return { status: 'invalid' };
  const eligible = (await client.listMachines()).filter(supportsPairing);
  if (eligible.length === 0) return { status: 'unavailable' };
  const responses = await Promise.allSettled(eligible.map(async (machine) => {
    const response = DevicePairingCheckResponseSchema.parse(await pairingRPC(
      client, machine, 'happyherd-device-pairing-check', { code },
    ));
    if (response.status === 'pending' && response.machineId !== machine.id) throw new Error('Device identity mismatch');
    return response;
  }));
  const matches = responses.flatMap((response) => response.status === 'fulfilled' && response.value.status === 'pending' ? [response.value] : []);
  if (matches.length > 1) return { status: 'collision' };
  if (matches.length === 1) {
    const { machineId, host, expiresAt } = matches[0];
    return { status: 'pending', target: { machineId, host, expiresAt } };
  }
  for (const status of ['expired', 'used', 'cancelled'] as const) {
    if (responses.some((response) => response.status === 'fulfilled' && response.value.status === status)) return { status };
  }
  if (responses.some((response) => response.status === 'rejected')) return { status: 'network' };
  return { status: 'not_found' };
}

/** Reuse a request ID only to recover the same confirmation after a lost ACK. */
export async function confirmDevicePairing(
  client: PairingClient,
  target: Pick<PairingTarget, 'machineId' | 'host'>,
  value: string,
  requestId: string,
): Promise<PairingConfirmation> {
  const request = DevicePairingConfirmRequestSchema.safeParse({ code: normalizeDevicePairingCode(value), requestId });
  if (!request.success || !DevicePairingIdentitySchema.safeParse(target).success) return { status: 'invalid' };
  const machine = (await client.listMachines()).find((candidate) => candidate.id === target.machineId && supportsPairing(candidate));
  if (!machine) return { status: 'not_found' };
  try {
    const identity = DevicePairingIdentitySchema.parse(await pairingRPC(client, machine, 'happyherd-device-pairing-identity', {}));
    if (identity.machineId !== target.machineId || identity.host !== target.host) return { status: 'identity' };
    const response = DevicePairingConfirmResponseSchema.parse(await pairingRPC(
      client, machine, 'happyherd-device-pairing-confirm', request.data,
    ));
    if (response.status === 'connected' && (response.machineId !== target.machineId || response.host !== target.host)) return { status: 'identity' };
    return response;
  } catch {
    // RPC errors may contain request payloads. Keep the public receipt secret-free.
    return { status: 'network' };
  }
}
