import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEVICE_PAIRING_TTL_MS } from '@happyherd/wire';
import type { DecryptedMachine } from 'happyherd-control-agent/control';
import { DevicePairingService } from '../daemon/devicePairing';
import { checkDevicePairing, confirmDevicePairing, normalizeDevicePairingCode, type PairingClient } from './index';
import { handleTerminalPairingCommand } from './command';

const machine = (id: string, version = 1) => ({
  id, metadata: { devicePairingProtocolVersion: version },
} as DecryptedMachine);

function fixture() {
  let now = 1_000;
  const primary = new DevicePairingService({ machineId: 'primary', host: 'primary-host' }, 'https://server.example', () => now, () => '11111111');
  const secondary = new DevicePairingService({ machineId: 'secondary', host: 'secondary-host' }, 'https://server.example', () => now, () => '12345678');
  const foreign = new DevicePairingService({ machineId: 'foreign', host: 'foreign-host' }, 'https://server.example', () => now, () => '87654321');
  const services = new Map([['primary', primary], ['secondary', secondary], ['foreign', foreign]]);
  const catalog = [machine('primary'), machine('secondary')];
  const listMachines = vi.fn(async () => catalog);
  const rpc = vi.fn(async (target: DecryptedMachine, method: string, params: Record<string, unknown>): Promise<unknown> => {
    // Fake the authenticated server's account-scoped routing boundary.
    if (!catalog.some((item) => item.id === target.id)) throw new Error('Machine does not belong to this account');
    const service = services.get(target.id)!;
    if (method === 'happyherd-device-pairing-check') return service.check(params.code as string);
    if (method === 'happyherd-device-pairing-identity') return service.getIdentity();
    if (method === 'happyherd-device-pairing-confirm') return service.confirm(params.code as string, params.requestId as string);
    throw new Error('Unknown RPC');
  });
  const client = { listMachines, callMachineRpc: rpc } as unknown as PairingClient;
  return { client, rpc, listMachines, catalog, primary, secondary, foreign, advance: () => { now += DEVICE_PAIRING_TTL_MS; } };
}

const target = { machineId: 'secondary', host: 'secondary-host' };

describe('terminal pairing through existing account control', () => {
  afterEach(() => vi.useRealTimers());

  it.each(['12345678', '1234-5678', '1234 5678', ' 12345678 '])('normalizes only a whole code: %s', (code) => {
    expect(normalizeDevicePairingCode(code)).toBe('12345678');
  });
  it.each(['123456789', 'x12345678', '1234-56x8', '1234567', '1234--5678', '123 45678', ''])('rejects malformed codes without requests: %s', async (code) => {
    const { client, listMachines, rpc } = fixture();
    expect(await checkDevicePairing(client, code)).toEqual({ status: 'invalid' });
    expect(await confirmDevicePairing(client, target, code, 'request-1')).toEqual({ status: 'invalid' });
    expect(listMachines).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
  it('pairs the second fake machine through terminal commands and retains retry receipts', async () => {
    const { client, secondary } = fixture();
    secondary.create();
    const output = vi.fn();
    const setExitCode = vi.fn();
    const dependencies = { createClient: async () => client, output, setExitCode };
    await handleTerminalPairingCommand(['check', '1234-5678', '--json'], dependencies);
    expect(JSON.parse(output.mock.calls[0][0])).toEqual({ status: 'pending', target: { ...target, expiresAt: 121_000 } });
    const confirmArgs = ['confirm', '1234-5678', '--machine', 'secondary', '--host', 'secondary-host', '--request-id', 'request-1', '--json'];
    await handleTerminalPairingCommand(confirmArgs, dependencies);
    const connected = { status: 'connected', ...target };
    expect(JSON.parse(output.mock.calls[1][0])).toEqual(connected);
    await handleTerminalPairingCommand(confirmArgs, dependencies);
    expect(JSON.parse(output.mock.calls[2][0])).toEqual(connected);
    expect(setExitCode).not.toHaveBeenCalled();
    await handleTerminalPairingCommand(confirmArgs.map((arg) => arg === 'request-1' ? 'request-2' : arg), dependencies);
    expect(JSON.parse(output.mock.calls[3][0])).toEqual({ status: 'used' });
    expect(setExitCode).toHaveBeenCalledWith(1);
  });
  it('recovers a lost confirmation response using the same request ID', async () => {
    const { client, secondary, rpc } = fixture();
    secondary.create();
    rpc.mockResolvedValueOnce(target);
    rpc.mockImplementationOnce(async (_machine, _method, params) => {
      secondary.confirm(params.code as string, params.requestId as string);
      throw new Error('lost response');
    });
    expect(await confirmDevicePairing(client, target, '12345678', 'request-1')).toEqual({ status: 'network' });
    expect(await confirmDevicePairing(client, target, '12345678', 'request-1')).toEqual({ status: 'connected', ...target });
    expect(await confirmDevicePairing(client, target, '12345678', 'request-2')).toEqual({ status: 'used' });
  });
  it('refuses an expired code without consuming it', async () => {
    const { client, secondary, advance } = fixture();
    secondary.create();
    advance();
    expect(await checkDevicePairing(client, '12345678')).toEqual({ status: 'expired' });
    expect(await confirmDevicePairing(client, target, '12345678', 'request-1')).toEqual({ status: 'expired' });
  });
  it('refuses a foreign account code and never routes to a supplied foreign machine', async () => {
    const { client, foreign, rpc } = fixture();
    foreign.create();
    expect(await checkDevicePairing(client, '87654321')).toEqual({ status: 'not_found' });
    expect(await confirmDevicePairing(client, { machineId: 'foreign', host: 'foreign-host' }, '87654321', 'request-1')).toEqual({ status: 'not_found' });
    expect(rpc.mock.calls.map(([candidate]) => candidate.id)).not.toContain('foreign');
    expect(foreign.check('87654321').status).toBe('pending');
  });
  it('keeps cancelled and replayed codes refused while retrying the same receipt even after expiry', async () => {
    const { client, secondary, advance } = fixture();
    secondary.create();
    expect((await confirmDevicePairing(client, target, '12345678', 'request-1')).status).toBe('connected');
    advance();
    expect((await confirmDevicePairing(client, target, '12345678', 'request-1')).status).toBe('connected');
    expect((await confirmDevicePairing(client, target, '12345678', 'request-2')).status).toBe('used');
    expect(await checkDevicePairing(client, '12345678')).toEqual({ status: 'used' });
    const fresh = fixture();
    fresh.secondary.create();
    fresh.secondary.cancel();
    expect(await confirmDevicePairing(fresh.client, target, '12345678', 'request-1')).toEqual({ status: 'cancelled' });
  });
  it('does not pick an arbitrary candidate for a colliding code', async () => {
    const { client, rpc } = fixture();
    rpc.mockImplementation(async (candidate) => ({ status: 'pending', machineId: candidate.id, host: `${candidate.id}-host`, expiresAt: 121_000 }));
    expect(await checkDevicePairing(client, '12345678')).toEqual({ status: 'collision' });
    const output = vi.fn(); const setExitCode = vi.fn();
    await handleTerminalPairingCommand(['confirm', '12345678', '--machine', 'secondary', '--host', 'secondary-host', '--request-id', 'request-1', '--json'], {
      createClient: async () => client, output, setExitCode,
    });
    expect(JSON.parse(output.mock.calls[0][0])).toEqual({ status: 'collision' });
    expect(setExitCode).toHaveBeenCalledWith(1);
    expect(rpc.mock.calls.every(([, method]) => method === 'happyherd-device-pairing-check')).toBe(true);
  });
  it('rejects target identity substitution before consuming the code and in the confirmation receipt', async () => {
    const { client, secondary, rpc } = fixture();
    secondary.create();
    expect(await confirmDevicePairing(client, { ...target, host: 'unexpected-host' }, '12345678', 'request-1')).toEqual({ status: 'identity' });
    expect(secondary.check('12345678').status).toBe('pending');
    rpc.mockResolvedValueOnce({ machineId: 'another-machine', host: target.host });
    expect(await confirmDevicePairing(client, target, '12345678', 'request-1')).toEqual({ status: 'identity' });
    rpc.mockResolvedValueOnce(target);
    rpc.mockResolvedValueOnce({ status: 'connected', machineId: target.machineId, host: 'unexpected-host' });
    expect(await confirmDevicePairing(client, target, '12345678', 'request-1')).toEqual({ status: 'identity' });
  });
  it('uses only supported candidates and keeps a unique result despite an offline unrelated machine', async () => {
    const { client, catalog, secondary, rpc } = fixture();
    secondary.create();
    catalog.push(machine('old', 0));
    rpc.mockRejectedValueOnce(new Error('Offline'));
    expect((await checkDevicePairing(client, '12345678')).status).toBe('pending');
    expect(rpc.mock.calls.map(([candidate]) => candidate.id)).toEqual(['primary', 'secondary']);
  });
  it('does not expose raw transport payloads, and bounds missing acknowledgements', async () => {
    const { client, rpc } = fixture();
    vi.useFakeTimers();
    rpc.mockImplementation(() => new Promise(() => {}));
    const check = checkDevicePairing(client, '12345678');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await check).toEqual({ status: 'network' });
    const confirmation = confirmDevicePairing(client, target, '12345678', 'request-1');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await confirmation).toEqual({ status: 'network' });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('rejects malformed flags before creating a client', async () => {
    const dependencies = { createClient: vi.fn(), output: vi.fn(), setExitCode: vi.fn() };
    for (const args of [
      ['confirm', '12345678'],
      ['check', '12345678', '--machine', 'secondary'],
      ['check', '12345678', '--json', '--json'],
      ['confirm', '12345678', '--machine'],
    ]) await expect(handleTerminalPairingCommand(args, dependencies)).rejects.toThrow();
    expect(dependencies.createClient).not.toHaveBeenCalled();
  });
  it('requires a bounded nonempty request ID before reading account machines', async () => {
    const { client, listMachines } = fixture();
    for (const requestId of ['', 'x'.repeat(129)]) {
      expect(await confirmDevicePairing(client, target, '12345678', requestId)).toEqual({ status: 'invalid' });
    }
    expect(listMachines).not.toHaveBeenCalled();
  });
});
