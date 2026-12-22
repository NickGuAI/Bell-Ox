import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { link, lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { NativeError } from './store.js';

type Options = { busyCode?: string; busyMessage?: string; protectInterrupted?: boolean };
type Owner = {
  kind: 'oxbell-native-lock'; identity: string;
  pid: number; host: string; token: string; startedAt: string;
} & ({ version: 2; guard: 'loopback-v1'; port: number }
  | { version: 3; guard: 'abstract-unix-v1'; socketPath: string });
type Snapshot = { info: Stats; text: string; value: Record<string, unknown> };
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const busy = (options: Options, endpoint?: number | string) => new NativeError(options.busyCode ?? 'busy',
  (options.busyMessage ?? 'This operation is busy or its previous owner cannot be identified safely. Retry after it finishes. Keep uncertain lock and operation records; never delete a live owner’s lock.')
  + (endpoint === undefined ? '' : typeof endpoint === 'number'
    ? ` Local lock guard 127.0.0.1:${endpoint} is already in use. This may be another OxBell command or unrelated software. Inspect the owner of this TCP port before retrying. Do not delete lock files or change the guard port.`
    : ` Local abstract UNIX lock guard @${endpoint.slice(1)} is already in use. This may be another OxBell command or unrelated software. Inspect the socket owner before retrying. Do not delete lock files or change the guard name.`));
const unsafe = () => new NativeError('unsafe-lock', 'Lock storage must be private, owned regular files without links. It was kept unchanged.');
const sameFile = (left: Stats, right: Stats) => left.dev === right.dev && left.ino === right.ino;
const privateFile = (info: Stats) => info.isFile() && info.nlink === 1 && !(info.mode & 0o077)
  && (!process.getuid || info.uid === process.getuid());

/** Directory identity also covers alternate paths to the same home. Retain the
 * v2 identity/port for macOS and legacy migration. Linux uses the full identity
 * in one abstract socket name, below Linux's 107-byte limit. Never probe alternatives.
 */
export function nativeLockIdentity(directory: Pick<Stats, 'dev' | 'ino'>, name: string) {
  const identity = createHash('sha256').update(JSON.stringify(['oxbell-lock-loopback-v1', directory.dev, directory.ino, name])).digest('hex');
  return { identity, port: 16384 + (Number.parseInt(identity.slice(0, 8), 16) % 49152),
    socketPath: `\0oxbell-lock-${identity}` };
}

async function kernelGuard(endpoint: number | string, options: Options): Promise<() => Promise<void>> {
  // This socket is only a kernel-owned mutex, with no request protocol. It is
  // never advertised, never connects anywhere and drops every inbound socket.
  const server = createServer({ pauseOnConnect: true }, socket => { socket.destroy(); });
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      reject(error.code === 'EADDRINUSE' ? busy(options, endpoint)
        : new NativeError('lock-unavailable', 'Could not reserve the local native lock. The operation was not started.'));
    });
    server.listen(typeof endpoint === 'number'
      ? { host: '127.0.0.1', port: endpoint, exclusive: true }
      : { path: endpoint, exclusive: true }, resolve);
  });
  // The protected command owns the lifetime; no daemon or background service.
  return () => new Promise<void>((resolve, reject) => {
    server.close(error => { if (error) reject(error); else resolve(); });
  });
}

async function readOwner(path: string): Promise<Snapshot | undefined> {
  let file;
  try { file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (missing(error)) return undefined; throw unsafe(); }
  try {
    const info = await file.stat();
    if (!privateFile(info) || info.size > 4096) throw unsafe();
    const buffer = Buffer.alloc(4097);
    let count = 0;
    while (count < buffer.length) {
      const result = await file.read(buffer, count, buffer.length - count, null);
      if (!result.bytesRead) break;
      count += result.bytesRead;
    }
    const after = await file.stat();
    if (count !== info.size || count > 4096 || info.mtimeMs !== after.mtimeMs || info.ctimeMs !== after.ctimeMs
      || !privateFile(after) || !sameFile(info, await lstat(path))) throw unsafe();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, count));
    let value: unknown;
    try { value = JSON.parse(text); } catch { return { info, text, value: {} }; }
    return { info, text, value: value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {} };
  } finally { await file.close(); }
}

function absent(pid: number): boolean {
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}

function reclaimable(snapshot: Snapshot, identity: string, port: number, endpoint: number | string): boolean {
  const owner = snapshot.value;
  if (!Number.isSafeInteger(owner.pid) || Number(owner.pid) <= 0) return false;
  if (owner.version === 3 && owner.kind === 'oxbell-native-lock' && owner.guard === 'abstract-unix-v1') {
    // Only acquisition of the exact abstract guard proves a v3 owner has gone.
    return typeof endpoint === 'string' && owner.host === hostname() && owner.identity === identity
      && owner.socketPath === endpoint && typeof owner.token === 'string' && !!owner.token
      && typeof owner.startedAt === 'string';
  }
  if (owner.version === 2 && owner.kind === 'oxbell-native-lock' && owner.guard === 'loopback-v1') {
    // macOS still holds the same TCP guard. Linux must ALSO prove the v2 PID
    // absent and acquire its TCP guard before replacing the record below.
    return owner.host === hostname() && owner.identity === identity && owner.port === port
      && typeof owner.token === 'string' && !!owner.token && typeof owner.startedAt === 'string'
      && (typeof endpoint === 'number' || absent(Number(owner.pid)));
  }
  if (owner.version === 1 && owner.kind === 'oxbell-native-lock') {
    // The previous flock implementation does not participate in this guard.
    // Never touch its guard file, and never evict an alive/unknown legacy PID.
    return owner.host === hostname() && owner.platform === process.platform && absent(Number(owner.pid));
  }
  const keys = Object.keys(owner).sort().join(',');
  return ['pid', 'pid,startedAt', 'at,pid'].includes(keys) && absent(Number(owner.pid));
}

async function syncDirectory(path: string) {
  const folder = await open(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY);
  try { await folder.sync(); } finally { await folder.close(); }
}

async function publish(path: string, value: unknown, replace = false): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(JSON.stringify(value));
    await file.sync();
  } finally { await file.close(); }
  try {
    if (replace) await rename(temporary, path);
    else await link(temporary, path);
  } finally { await unlink(temporary).catch(error => { if (!missing(error)) throw error; }); }
  // Persist removal of the temporary hard link too. Otherwise a power loss
  // could resurrect it and make the owner file appear multiply linked.
  await syncDirectory(path);
}

async function keepInterruption(path: string, snapshot: Snapshot): Promise<void> {
  const receipt = `${path}.interrupted`;
  // This is a diagnostic receipt, not an operation/pending marker or a gate.
  // Existing v1 interruption receipts likewise no longer strand later work.
  const previous = await lstat(receipt).catch(error => { if (!missing(error)) throw error; return undefined; });
  if (previous && !privateFile(previous)) throw unsafe();
  await publish(receipt, { version: 2, kind: 'oxbell-native-interruption', status: 'reported',
    previousOwner: snapshot.value, recoveredAt: new Date().toISOString() }, true);
}

/** Same-host local-filesystem lock. Reserve the kernel guard before inspecting
 * or replacing ANY owner file, and retain it through release. Do not unlock in
 * a signal handler while the protected action or its children may still run.
 * The OS releases the socket on process exit; the next entry reclaims its record.
 */
export async function withNativeLock<T>(inputPath: string, options: Options, action: () => Promise<T>): Promise<T> {
  if (!['linux', 'darwin'].includes(process.platform)) throw new NativeError('lock-unavailable', 'Native locks support Linux and macOS.');
  const linux = process.platform === 'linux';
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  if (linux && !(major > 20 || (major === 20 && minor >= 8))) {
    throw new NativeError('lock-unavailable', 'Native Linux locks require Node.js 20.8 or newer for named abstract UNIX sockets. No operation was started.');
  }
  const directory = await lstat(dirname(inputPath));
  if (!directory.isDirectory() || (directory.mode & 0o077) || (process.getuid && directory.uid !== process.getuid())) throw unsafe();
  const path = join(await realpath(dirname(inputPath)), basename(inputPath));
  const { identity, port, socketPath } = nativeLockIdentity(directory, basename(path));
  const endpoint = linux ? socketPath : port;
  const release = await kernelGuard(endpoint, options);
  const owner: Owner = { ...(linux
    ? { version: 3 as const, guard: 'abstract-unix-v1' as const, socketPath }
    : { version: 2 as const, guard: 'loopback-v1' as const, port }), kind: 'oxbell-native-lock', identity,
    pid: process.pid, host: hostname(), token: randomUUID(), startedAt: new Date().toISOString() };
  let releaseLegacy: (() => Promise<void>) | undefined;
  let created: Stats | undefined;
  let result!: T;
  const failures: unknown[] = [];
  try {
    // Fail before mutation if the parent directory changed during guard setup.
    if (!sameFile(directory, await lstat(dirname(path)))) throw unsafe();
    const previous = await readOwner(path);
    if (previous) {
      if (!reclaimable(previous, identity, port, endpoint)) throw busy(options);
      if (linux && previous.value.version === 2) {
        // A dead v2 record can still have an older reaper racing to replace it.
        // Hold BOTH fixed guards through migration/release; never fall back to
        // TCP for a fresh Linux lock, or choose another guard after a collision.
        releaseLegacy = await kernelGuard(port, options);
        const current = await readOwner(path);
        if (!current || !sameFile(previous.info, current.info) || previous.text !== current.text) throw busy(options);
      }
      if (options.protectInterrupted) await keepInterruption(path, previous);
      if (!sameFile(previous.info, await lstat(path))) throw busy(options);
      await unlink(path);
      await syncDirectory(path);
      if (options.protectInterrupted) {
        // Fail this takeover, never rerun its callback. The prior attempt's
        // terminal receipt is nonblocking: later *new* commands may proceed.
        // Delivery/setup/worker pending records still decide whether a specific
        // request may be retried; this layer never clears those records.
        throw new NativeError('session-interrupted', 'The previous native session command was interrupted. This invocation was not run; its interruption receipt was kept. Submit a new request after reconciling any uncertain operation. Later requests are not blocked by this receipt.');
      }
    }
    try { await publish(path, owner); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw busy(options); throw error; }
    created = await lstat(path);
    result = await action();
  } catch (error) { failures.push(error); }
  // Attempt every cleanup step without replacing an earlier failure. A changed
  // owner is kept untouched, and both kernel guards are still released.
  try {
    if (created) {
      const current = await readOwner(path);
      if (!current || !sameFile(created, current.info) || current.value.token !== owner.token) throw unsafe();
      await unlink(path);
      await syncDirectory(path);
    }
  } catch (error) { failures.push(error); }
  try { if (releaseLegacy) await releaseLegacy(); }
  catch (error) { failures.push(error); }
  try { await release(); }
  catch (error) { failures.push(error); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Native lock operation and cleanup failures.', { cause: failures[0] });
  return result;
}
