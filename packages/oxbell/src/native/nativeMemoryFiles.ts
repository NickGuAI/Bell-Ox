import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { RoleMemoryError } from '../memory/roles.js';

export const missingNativeFile = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';
const unsafe = () => new RoleMemoryError('unsafe-path', 'Native state requires real directories and regular, unlinked files owned by this user.');
const owned = (info: { uid: number }) => !process.getuid || info.uid === process.getuid();

/** Check ancestors too; only directories explicitly owned by this feature get chmod. */
export async function nativeDirectory(path: string, create = false, privateMode = false): Promise<void> {
  const absolute = resolve(path), parent = dirname(absolute);
  if (parent !== absolute) await nativeDirectory(parent, create);
  const before = await lstat(absolute).catch(async error => {
    if (!create || !missingNativeFile(error) || parent === absolute) throw error;
    // Existing ancestors are read-only. Create only a missing child, then check
    // what is there even if another creator won the race.
    await mkdir(absolute, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    return lstat(absolute);
  });
  if (!before.isDirectory()) throw unsafe();
  if (!privateMode) return;
  if (!owned(before)) throw unsafe();
  const handle = await open(absolute, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (info.ino !== before.ino || info.dev !== before.dev || !info.isDirectory()) throw unsafe();
    if ((info.mode & 0o777) !== 0o700) await handle.chmod(0o700);
  } finally { await handle.close(); }
}

export async function nativeRegular(path: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || !owned(info)) throw unsafe();
}

/** Bound allocations and use a verified descriptor, never a link-following readFile. */
export async function readNativeFile(path: string, limit: number, privateMode = false): Promise<Buffer> {
  await nativeDirectory(dirname(path));
  await nativeRegular(path);
  const before = await lstat(path);
  if (before.size > limit) throw unsafe();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || !owned(info) || info.ino !== before.ino || info.dev !== before.dev) throw unsafe();
    if (privateMode && (info.mode & 0o777) !== 0o600) await handle.chmod(0o600);
    const start = await handle.stat();
    if (start.size > limit || start.nlink !== 1) throw unsafe();
    const buffer = Buffer.alloc(start.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const result = await handle.read(buffer, size, buffer.length - size, size);
      if (!result.bytesRead) break;
      size += result.bytesRead;
    }
    const end = await handle.stat();
    if (size !== start.size || end.size !== start.size || end.nlink !== 1 || end.mtimeMs !== start.mtimeMs || end.ctimeMs !== start.ctimeMs) throw unsafe();
    return buffer.subarray(0, size);
  } finally { await handle.close(); }
}

export async function writeNativeFile(path: string, text: string): Promise<void> {
  await nativeDirectory(dirname(path));
  await nativeRegular(path).catch(error => { if (!missingNativeFile(error)) throw error; });
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
  try {
    const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
    await nativeDirectory(dirname(path));
    await nativeRegular(path).catch(error => { if (!missingNativeFile(error)) throw error; });
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(error => { if (!missingNativeFile(error)) throw error; }); }
}
