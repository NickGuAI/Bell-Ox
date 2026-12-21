import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { NativeError } from './store.js';
import { lockProcess } from './lockProcess.js';

type Options = { busyCode?: string; busyMessage?: string; protectInterrupted?: boolean };
const busy = (options: Options) => new NativeError(options.busyCode ?? 'busy', options.busyMessage
  ?? 'This operation is busy or its previous owner cannot be identified safely. Retry after it finishes. Keep uncertain lock and operation records for reconciliation; never delete a live owner’s lock.');
const unavailable = () => new NativeError('lock-unavailable', 'Native locking requires Python 3 with POSIX flock on Linux or macOS. The operation was not started.');

async function acquire(path: string, fd: number, token: string, options: Options): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('python3', ['-I', '-c', lockProcess], {
      shell: false, stdio: ['pipe', 'pipe', 'pipe', fd],
      // Isolated Python ignores PYTHONPATH, user site packages and startup hooks.
    });
    let stdout = '', settled = false;
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 10_000);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve();
    };
    child.on('error', () => finish(unavailable()));
    child.stdin!.on('error', () => { child.kill('SIGKILL'); });
    child.stdout!.on('error', () => { child.kill('SIGKILL'); });
    child.stderr!.on('error', () => { child.kill('SIGKILL'); });
    child.stdout!.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 8192) child.kill('SIGKILL');
    });
    child.stderr!.resume();
    // Wait for exit before releasing fd, including timeouts: the helper must
    // never keep mutating lock files after its caller has given up ownership.
    child.on('close', (code, signal) => {
      if (code !== 0 || signal) { finish(unavailable()); return; }
      try {
        const result = JSON.parse(stdout);
        if (result.status === 'acquired' && result.record?.token === token && result.record?.pid === process.pid) finish();
        else if (['busy', 'uncertain'].includes(result.status)) finish(busy(options));
        else if (result.status === 'unsafe') finish(new NativeError('unsafe-lock', 'Lock storage must be private, owned regular files without links. It was kept unchanged.'));
        else finish(unavailable());
      } catch { finish(unavailable()); }
    });
    child.stdin!.end(JSON.stringify({ path, pid: process.pid, token,
      startedAt: new Date().toISOString(), protectInterrupted: options.protectInterrupted ?? false }));
  });
}

/** Same-host, nonblocking exclusion. The guard inode is permanent; the kernel
 * drops its lock on process death/reboot. No age test or check-then-unlink race.
 * Do not release on SIGINT/SIGTERM before the protected action has actually
 * stopped: provider children may still be running. Crash recovery is next-entry.
 */
export async function withNativeLock<T>(path: string, options: Options, action: () => Promise<T>): Promise<T> {
  if (!['linux', 'darwin'].includes(process.platform)) throw unavailable();
  const directory = await lstat(dirname(path));
  if (!directory.isDirectory() || (directory.mode & 0o077) || directory.uid !== process.getuid!()) {
    throw new NativeError('unsafe-lock', 'Lock storage must be a private owned directory.');
  }
  const guard = await open(`${path}.guard`, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  const token = randomUUID();
  let acquired = false;
  try {
    await acquire(path, guard.fd, token, options);
    acquired = true;
    if (options.protectInterrupted) {
      const interrupted = await lstat(`${path}.interrupted`).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false;
        throw error;
      });
      if (interrupted) throw new NativeError('session-interrupted', 'The previous native session command stopped without a completion receipt. Its interruption record was kept. Reconcile the original provider turn before sending another turn; no turn was replayed.');
    }
    return await action();
  } finally {
    try {
      if (acquired) {
        const owner = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const info = await owner.stat();
          if (!info.isFile() || info.nlink !== 1 || info.size > 4096 || info.uid !== process.getuid!()) {
            throw new NativeError('unsafe-lock', 'The lock owner record changed; it was kept.');
          }
          const record = JSON.parse(await owner.readFile('utf8'));
          const named = await lstat(path);
          if (record.token !== token || named.ino !== info.ino || named.dev !== info.dev) {
            throw new NativeError('unsafe-lock', 'The lock owner changed; its record was kept.');
          }
          await unlink(path);
        } finally { await owner.close(); }
      }
    } finally { await guard.close(); }
  }
}
