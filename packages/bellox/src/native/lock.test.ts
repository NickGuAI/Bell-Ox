import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { link, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nativeLockIdentity, withNativeLock } from './lock.js';
import { sessionPath, withSessionLock } from './store.js';
import { withDeliveryStore } from './deliveryStore.js';

// Uses only Node and local files/kernel socket reservations, with no interpreters,
// providers or accounts. Not run: testing remains deferred by the owner.
describe.skipIf(!['linux', 'darwin'].includes(process.platform))('native lock ownership', () => {
  let home: string, file: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'bellox-lock-'));
    file = join(home, 'operation.lock');
  });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  async function ownerRecord() {
    return withNativeLock(file, {}, async () => JSON.parse(await readFile(file, 'utf8')));
  }
  async function exitedPid() {
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    await once(child, 'close');
    return child.pid!;
  }

  async function legacyOwner(pid: number) {
    const { identity, port } = nativeLockIdentity(await lstat(home), 'operation.lock');
    return { version: 2, kind: 'bellox-native-lock', guard: 'loopback-v1', identity, port,
      pid, host: hostname(), token: 'legacy-token', startedAt: new Date().toISOString() };
  }

  it('keeps one owner and releases its kernel guard after normal acquisition', async () => {
    const { identity, port, socketPath } = nativeLockIdentity(await lstat(home), 'operation.lock');
    const linux = process.platform === 'linux';
    const address = linux ? `@${socketPath.slice(1)}` : `127.0.0.1:${port}`;
    await withNativeLock(file, {}, async () => {
      const before = await readFile(file, 'utf8');
      expect(JSON.parse(before)).toMatchObject(linux
        ? { version: 3, guard: 'abstract-unix-v1', identity, socketPath }
        : { version: 2, guard: 'loopback-v1', identity, port });
      const action = vi.fn();
      await expect(withNativeLock(file, {}, action)).rejects.toMatchObject({
        code: 'busy', message: expect.stringContaining(address),
      });
      expect(action).not.toHaveBeenCalled();
      expect(await readFile(file, 'utf8')).toBe(before);
    });
    await expect(lstat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(`${file}.guard`)).rejects.toMatchObject({ code: 'ENOENT' });
    await withNativeLock(file, {}, async () => {
      const record = JSON.parse(await readFile(file, 'utf8'));
      expect(record.identity).toBe(identity);
      expect(linux ? record.socketPath : record.port).toBe(linux ? socketPath : port);
    });
  });

  it('does not reclaim a live legacy owner that does not participate in the new guard', async () => {
    const record = { pid: process.pid, startedAt: new Date().toISOString() };
    await writeFile(file, JSON.stringify(record), { mode: 0o600 });
    const action = vi.fn();
    await expect(withNativeLock(file, {}, action)).rejects.toMatchObject({ code: 'busy' });
    expect(action).not.toHaveBeenCalled();
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(record);
  });

  it('reclaims a released kernel identity even when the old PID has been reused', async () => {
    const record = await ownerRecord();
    // A live PID alone cannot revive the dead command's exclusive reservation.
    record.pid = process.pid;
    await writeFile(file, JSON.stringify(record), { mode: 0o600 });
    await expect(withNativeLock(file, {}, async () => 'entered')).resolves.toBe('entered');
  });

  it.each([
    { options: {}, code: 'busy' },
    { options: { busyCode: 'watch-busy', busyMessage: 'The watch pass is busy.' }, code: 'watch-busy' },
  ])('reports an unrelated guard collision with $code without switching guard identities', async ({ options, code }) => {
    const { port, socketPath } = nativeLockIdentity(await lstat(home), 'operation.lock');
    const linux = process.platform === 'linux';
    const address = linux ? `@${socketPath.slice(1)}` : `127.0.0.1:${port}`;
    const occupied = createServer(socket => { socket.destroy(); });
    await new Promise<void>((resolve, reject) => {
      occupied.once('error', reject);
      occupied.listen(linux ? { path: socketPath, exclusive: true } : { host: '127.0.0.1', port, exclusive: true }, resolve);
    });
    try {
      const action = vi.fn();
      const blocked = withNativeLock(file, options, action);
      await expect(blocked).rejects.toMatchObject({ code, message: expect.stringContaining(address) });
      await expect(blocked).rejects.toThrow('unrelated software');
      await expect(blocked).rejects.toThrow('Do not delete lock files or change the guard');
      if (options.busyMessage) await expect(blocked).rejects.toThrow(options.busyMessage);
      expect(action).not.toHaveBeenCalled();
      await expect(lstat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await new Promise<void>(resolve => { occupied.close(() => resolve()); }); }
    await expect(withNativeLock(file, {}, async () => 1)).resolves.toBe(1);
  });

  it.skipIf(process.platform !== 'linux')('uses a short abstract name without a filesystem socket', async () => {
    const { identity, socketPath } = nativeLockIdentity(await lstat(home), 'operation.lock');
    expect(socketPath).toBe(`\0bellox-lock-${identity}`);
    expect(Buffer.byteLength(socketPath)).toBeLessThanOrEqual(107);
    await withNativeLock(file, {}, async () => {
      // The printable abstract name must never become a pathname.
      await expect(lstat(join(home, socketPath.slice(1)))).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  it.skipIf(process.platform !== 'linux')('ignores occupied TCP for fresh locks but refuses migration while an older reaper holds it', async () => {
    const record = await legacyOwner(await exitedPid());
    const occupied = createServer(socket => { socket.destroy(); });
    await new Promise<void>((resolve, reject) => {
      occupied.once('error', reject);
      occupied.listen({ host: '127.0.0.1', port: record.port, exclusive: true }, resolve);
    });
    try {
      await withNativeLock(file, {}, async () => {
        expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ version: 3, guard: 'abstract-unix-v1' });
      });
      const before = JSON.stringify(record);
      await writeFile(file, before, { mode: 0o600 });
      const action = vi.fn();
      await expect(withNativeLock(file, {}, action)).rejects.toMatchObject({
        code: 'busy', message: expect.stringContaining(`127.0.0.1:${record.port}`),
      });
      expect(action).not.toHaveBeenCalled();
      expect(await readFile(file, 'utf8')).toBe(before);
    } finally { await new Promise<void>(resolve => { occupied.close(() => resolve()); }); }
    await withNativeLock(file, {}, async () => {
      expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ version: 3, guard: 'abstract-unix-v1' });
    });
  });

  it.skipIf(process.platform !== 'linux')('never reclaims a live or uncertain v2 owner even when its TCP port is free', async () => {
    const record = await legacyOwner(process.pid);
    const before = JSON.stringify(record);
    await writeFile(file, before, { mode: 0o600 });
    const action = vi.fn();
    await expect(withNativeLock(file, {}, action)).rejects.toMatchObject({ code: 'busy' });
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error(), { code: 'EPERM' }); });
    try { await expect(withNativeLock(file, {}, action)).rejects.toMatchObject({ code: 'busy' }); }
    finally { kill.mockRestore(); }
    expect(action).not.toHaveBeenCalled();
    expect(await readFile(file, 'utf8')).toBe(before);
  });

  it.skipIf(process.platform !== 'linux')('retains foreign or inconsistent v2 records even with a dead PID', async () => {
    const record = await legacyOwner(await exitedPid());
    for (const patch of [{ host: 'another-host' }, { identity: 'wrong' }, { port: record.port + 1 }, { token: '' }, { startedAt: undefined }]) {
      const before = JSON.stringify({ ...record, ...patch });
      await writeFile(file, before, { mode: 0o600 });
      const action = vi.fn();
      await expect(withNativeLock(file, {}, action)).rejects.toMatchObject({ code: 'busy' });
      expect(action).not.toHaveBeenCalled();
      expect(await readFile(file, 'utf8')).toBe(before);
    }
  });

  it.skipIf(process.platform !== 'linux')('reports a verified dead v2 interruption once before admitting a new v3 request', async () => {
    const record = await legacyOwner(await exitedPid());
    await writeFile(file, JSON.stringify(record), { mode: 0o600 });
    const action = vi.fn();
    await expect(withNativeLock(file, { protectInterrupted: true }, action)).rejects.toMatchObject({ code: 'session-interrupted' });
    expect(action).not.toHaveBeenCalled();
    const receipt = await readFile(`${file}.interrupted`, 'utf8');
    expect(JSON.parse(receipt)).toMatchObject({ status: 'reported', previousOwner: record });
    await expect(lstat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await withNativeLock(file, { protectInterrupted: true }, action);
    expect(action).toHaveBeenCalledOnce();
    expect(await readFile(`${file}.interrupted`, 'utf8')).toBe(receipt);
  });

  it('keeps the same guard when its directory is renamed during an operation', async () => {
    await withNativeLock(file, {}, async () => {
      const moved = `${home}-moved`;
      await rename(home, moved);
      try {
        await expect(withNativeLock(join(moved, 'operation.lock'), {}, async () => 1)).rejects.toMatchObject({ code: 'busy' });
      } finally { await rename(moved, home); }
    });
  });

  it('keeps a foreign-host owner and malformed files untouched', async () => {
    const record = await ownerRecord();
    for (const contents of [JSON.stringify({ ...record, host: 'another-host' }), '', '{', 'stale', '{"pid":0}']) {
      await writeFile(file, contents, { mode: 0o600 });
      const action = vi.fn();
      await expect(withNativeLock(file, {}, action)).rejects.toMatchObject({ code: 'busy' });
      expect(action).not.toHaveBeenCalled();
      expect(await readFile(file, 'utf8')).toBe(contents);
    }
  });

  it('reclaims legacy same-host files only when the PID is definitely absent', async () => {
    const pid = await exitedPid();
    for (const record of [{ pid }, { pid, at: new Date().toISOString() }, { pid, startedAt: new Date().toISOString() }]) {
      await writeFile(file, JSON.stringify(record), { mode: 0o600 });
      await expect(withNativeLock(file, {}, async () => 1)).resolves.toBe(1);
    }
    await writeFile(file, JSON.stringify({ pid: process.pid }), { mode: 0o600 });
    await expect(withNativeLock(file, {}, async () => 1)).rejects.toMatchObject({ code: 'busy' });
  });

  it.each(['symlink', 'hardlink'])('refuses a %s owner without touching its target', async kind => {
    const target = join(home, 'target');
    await writeFile(target, JSON.stringify({ pid: await exitedPid() }), { mode: 0o600 });
    const original = await readFile(target, 'utf8');
    await (kind === 'symlink' ? symlink(target, file) : link(target, file));
    await expect(withNativeLock(file, {}, async () => 1)).rejects.toBeDefined();
    expect(await readFile(target, 'utf8')).toBe(original);
  });

  it('releases on an ordinary exception and retains the original error', async () => {
    const error = new Error('action failed');
    await expect(withNativeLock(file, {}, async () => { throw error; })).rejects.toBe(error);
    await expect(withNativeLock(file, {}, async () => 1)).resolves.toBe(1);
  });

  it('reports a dead session attempt once and keeps its receipt without stranding new work', async () => {
    await mkdir(join(home, 'native'), { mode: 0o700 });
    const lock = `${sessionPath(home, 'sample')}.lock`;
    const original = JSON.stringify({ pid: await exitedPid(), startedAt: new Date().toISOString() });
    await writeFile(lock, original, { mode: 0o600 });
    const action = vi.fn();
    await expect(withSessionLock(home, 'sample', action)).rejects.toMatchObject({ code: 'session-interrupted' });
    expect(action).not.toHaveBeenCalled();
    const receipt = await readFile(`${lock}.interrupted`, 'utf8');
    expect(JSON.parse(receipt)).toMatchObject({ status: 'reported', previousOwner: JSON.parse(original) });
    await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
    await withSessionLock(home, 'sample', action);
    expect(action).toHaveBeenCalledOnce();
    expect(await readFile(`${lock}.interrupted`, 'utf8')).toBe(receipt);
  });

  it('does not treat a prior draft interruption receipt as a permanent session gate', async () => {
    await mkdir(join(home, 'native'), { mode: 0o700 });
    const lock = `${sessionPath(home, 'sample')}.lock`;
    const receipt = JSON.stringify({ pid: await exitedPid(), startedAt: new Date().toISOString() });
    await writeFile(`${lock}.interrupted`, receipt, { mode: 0o600 });
    await expect(withSessionLock(home, 'sample', async () => 'new command')).resolves.toBe('new command');
    expect(await readFile(`${lock}.interrupted`, 'utf8')).toBe(receipt);
  });

  it('recovers the watch lock without resetting a pending reply or any stored receipt', async () => {
    const requestId = randomUUID();
    const state = { version: 1 as const, hubId: 'hub', account: 'owner@example.com', routes: [], requests: [{
      id: requestId, commentId: 'comment', postId: 'post', tabId: 'tab',
      content: 'request', threadId: 'thread', pending: 'reply', reply: 'already attempted',
    }] };
    await withDeliveryStore(home, store => store.save(state));
    const path = join(home, 'native', 'docs-watch.json');
    const before = await readFile(path, 'utf8');
    await writeFile(join(home, 'native', 'docs-watch.lock'), JSON.stringify({ pid: await exitedPid() }), { mode: 0o600 });
    await withDeliveryStore(home, async store => {
      expect(await store.read(state.hubId, state.account)).toEqual(state);
      await expect(withDeliveryStore(home, async () => {})).rejects.toMatchObject({ code: 'watch-busy' });
    });
    expect(await readFile(path, 'utf8')).toBe(before);
  });
});
