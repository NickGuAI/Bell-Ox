import { constants, type Stats } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { create } from 'tar';

const MAX_BYTES = 64 * 1024 * 1024, MAX_ENTRIES = 10_000, MAX_DEPTH = 64;
const MAX_ARCHIVE_BYTES = 96 * 1024 * 1024;
export interface PreparedArchive {
  name: string; kind: 'file' | 'directory'; project?: string;
  digest: string; title: string; mimeType: string; bytes: Buffer;
}
class ArchiveInputError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
type Entry = { path: string; bytes?: Buffer };
type SourceDirectory = { path: string; info: Stats };
const changed = () => new ArchiveInputError('path-changed', 'An archive source changed while reading. Try again when work is finished.');
const same = (a: Stats, b: Stats) => a.ino === b.ino && a.dev === b.dev && a.mode === b.mode
  && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
async function checkDirectories(directories: SourceDirectory[]) {
  for (const { path, info } of directories) if (!same(info, await lstat(path))) throw changed();
}

function remoteName(name: string): string {
  let result = '';
  for (const char of name.replace(/[\p{C}/\\]/gu, '_')) {
    if (Buffer.byteLength(result + char) > 120) break;
    result += char;
  }
  return result || 'archive';
}

/** Standard tar.gz, built only from frozen bytes. Staging never writes to a source. */
async function packDirectory(entries: Entry[]): Promise<Buffer> {
  const staging = await mkdtemp(join(tmpdir(), 'oxbell-archive-'));
  try {
    for (const entry of entries) {
      const path = join(staging, entry.path);
      if (entry.bytes) await writeFile(path, entry.bytes, { flag: 'wx', mode: 0o644 });
      else await mkdir(path, { mode: 0o755 });
      await chmod(path, entry.bytes ? 0o644 : 0o755);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const stream = create({ cwd: staging, portable: true, noMtime: true, gzip: true, noDirRecurse: true }, entries.map((entry) => `./${entry.path}`));
    for await (const chunk of stream) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_ARCHIVE_BYTES) throw new ArchiveInputError('archive-limit', 'Archive exceeds its packed size limit.');
      chunks.push(bytes);
    }
    return Buffer.concat(chunks);
  } finally { await rm(staging, { recursive: true, force: true }); }
}

/** Capture every named source before the caller queues anything or contacts its store. */
export async function prepareArchives(paths: readonly string[], project?: string): Promise<PreparedArchive[]> {
  if (!paths.length || (project !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(project))) {
    throw new ArchiveInputError('usage', 'Name at least one path and use a project ID containing letters, numbers, underscores or hyphens.');
  }
  let total = 0, count = 0;
  async function capture(path: string, relative: string, entries: Entry[], parents: SourceDirectory[] = []): Promise<'file' | 'directory'> {
    if (++count > MAX_ENTRIES || parents.length > MAX_DEPTH) throw new ArchiveInputError('archive-limit', 'Archive exceeds its entry or directory-depth limit.');
    await checkDirectories(parents);
    const before = await lstat(path);
    if (before.isSymbolicLink() || (!before.isDirectory() && !before.isFile()) || (before.isFile() && before.nlink !== 1)) {
      throw new ArchiveInputError('unsafe-path', 'Archive sources must be regular files or directories, without symbolic or hard links.');
    }
    if (before.isDirectory()) {
      entries.push({ path: relative });
      const names = (await readdir(path)).sort(), directories = [...parents, { path, info: before }];
      await checkDirectories(directories);
      for (const name of names) await capture(join(path, name), `${relative}/${name}`, entries, directories);
      if (!same(before, await lstat(path))) throw changed();
      return 'directory';
    }
    if (before.size > MAX_BYTES - total) throw new ArchiveInputError('archive-limit', 'Archive sources exceed 64 MiB of file contents.');
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!same(before, await handle.stat())) throw changed();
      const bytes = Buffer.alloc(before.size + 1);
      let size = 0;
      while (size < bytes.length) {
        const next = await handle.read(bytes, size, bytes.length - size, size);
        if (!next.bytesRead) break;
        size += next.bytesRead;
      }
      if (size !== before.size || !same(before, await handle.stat()) || !same(before, await lstat(path))) throw changed();
      await checkDirectories(parents);
      total += size;
      entries.push({ path: relative, bytes: bytes.subarray(0, size) });
      return 'file';
    } finally { await handle.close(); }
  }
  const prepared: PreparedArchive[] = [];
  for (const input of paths) {
    if (!input.trim()) throw new ArchiveInputError('usage', 'Archive paths must not be empty.');
    const absolute = resolve(input), name = basename(absolute);
    if (!name) throw new ArchiveInputError('unsafe-path', 'Name a file or folder rather than a filesystem root.');
    try {
      // Resolve the parent so OS aliases such as /tmp work; the named leaf is
      // still inspected with lstat, and nested links are never followed.
      const path = join(await realpath(dirname(absolute)), name);
      const entries: Entry[] = [];
      const kind = await capture(path, name, entries);
      const bytes = kind === 'file' ? entries[0]!.bytes! : await packDirectory(entries);
      const digest = createHash('sha256').update(bytes).digest('hex');
      prepared.push({ name, kind, ...(project === undefined ? {} : { project }), digest,
        title: `${remoteName(name)}-${digest}${kind === 'directory' ? '.tar.gz' : ''}`,
        mimeType: kind === 'directory' ? 'application/gzip' : 'application/octet-stream', bytes });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ArchiveInputError('path-not-found', `Archive path does not exist: ${input}`);
      throw error;
    }
  }
  return prepared;
}
