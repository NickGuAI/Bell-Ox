import { createHash } from 'node:crypto';
import { open, realpath, stat, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { appendNativeRoleActivity, ensureNativeRoleMemory } from './roleMemory.js';
import { queueNativeMemoryBackup } from './memoryBackup.js';
import type { NativeProvider } from './claudeProvider.js';
import { missingNativeFile, nativeDirectory, nativeRegular, readNativeFile, writeNativeFile } from './nativeMemoryFiles.js';

export class NativeError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export interface NativeSession {
  schemaVersion: 1;
  provider?: NativeProvider;
  role: 'oldblue' | 'pm';
  projectId: string | null;
  path: string;
  threadId: string;
  createdAt: string;
  updatedAt: string;
}

export function validateProjectId(id: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)) {
    throw new NativeError('usage', 'Project ID must be 1–128 letters, digits, dots, dashes or underscores, starting with a letter or digit.');
  }
}

export async function workspace(path: string): Promise<string> {
  if (!isAbsolute(path) || /[\r\n\0]/.test(path)) {
    throw new NativeError('usage', 'The workspace must be an absolute directory path.');
  }
  try {
    const canonical = await realpath(path);
    if ((await stat(canonical)).isDirectory()) return canonical;
  } catch { /* Report a workspace error without provider or filesystem details. */ }
  throw new NativeError('invalid-workspace', 'The workspace must be an existing directory.');
}

function key(projectId?: string): string {
  if (projectId === undefined) return 'oldblue';
  validateProjectId(projectId);
  return `pm-${projectId}`;
}

export function sessionPath(home: string, projectId?: string): string {
  return join(home, 'native', `${key(projectId)}.json`);
}

async function ensureFolder(home: string): Promise<string> {
  const folder = join(home, 'native');
  await nativeDirectory(folder, true, true);
  return folder;
}

const line = (value: unknown): value is string => typeof value === 'string'
  && value.trim().length > 0 && !/[\r\n\0]/.test(value);

function validate(value: unknown, projectId?: string): NativeSession {
  const record = value as Partial<NativeSession> | null;
  if (!record || typeof record !== 'object' || Array.isArray(record)
    || Object.keys(record).some(field => !['schemaVersion', 'provider', 'role', 'projectId', 'path', 'threadId', 'createdAt', 'updatedAt'].includes(field))
    || (record.provider !== undefined && record.provider !== 'codex' && record.provider !== 'claude')
    || record.schemaVersion !== 1 || record.role !== (projectId === undefined ? 'oldblue' : 'pm')
    || record.projectId !== (projectId ?? null) || !line(record.path) || !isAbsolute(record.path)
    || !line(record.threadId) || !line(record.createdAt) || !Number.isFinite(Date.parse(record.createdAt))
    || !line(record.updatedAt) || !Number.isFinite(Date.parse(record.updatedAt))) {
    throw new NativeError('invalid-record', 'The native session record is invalid or belongs to another role. It has been kept unchanged.');
  }
  return record as NativeSession;
}

export async function readSession(home: string, projectId?: string): Promise<NativeSession | undefined> {
  const file = sessionPath(home, projectId);
  let text: string;
  try {
    await nativeDirectory(join(home, 'native'), false, true);
    text = new TextDecoder('utf-8', { fatal: true }).decode(await readNativeFile(file, 16_384, true));
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw new NativeError('invalid-record', 'The native session record is not valid JSON. It has been kept unchanged.'); }
  return validate(value, projectId);
}

/** Save each completed creation immediately, including when later setup steps fail. */
export async function writeSession(home: string, record: NativeSession): Promise<void> {
  const projectId = record.role === 'oldblue' ? undefined : record.projectId ?? '';
  validate(record, projectId);
  const serialized = `${JSON.stringify({ ...record, provider: record.provider ?? 'codex' }, null, 2)}\n`;
  if (Buffer.byteLength(serialized, 'utf8') > 16_384) throw new NativeError('invalid-record', 'The native session record exceeds its size limit.');
  const previous = await readSession(home, projectId);
  if (previous && (previous.provider ?? 'codex') !== (record.provider ?? 'codex')) {
    throw new NativeError('provider-mismatch', 'The native session belongs to a different provider. Its record has been kept unchanged.');
  }
  await ensureFolder(home);
  await ensureNativeRoleMemory(home, record);
  const file = sessionPath(home, projectId);
  await writeNativeFile(file, serialized);
  await queueNativeMemoryBackup(home);
}

/** The same lock protects creation and turns; never reclaim an uncertain live turn. */
export async function withSessionLock<T>(home: string, projectId: string | undefined, action: () => Promise<T>): Promise<T> {
  const file = `${sessionPath(home, projectId)}.lock`;
  await ensureFolder(home);
  await nativeRegular(file).catch(error => { if (!missingNativeFile(error)) throw error; });
  const handle = await open(file, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST') throw new NativeError('busy', `This native session is busy. Retry after its command finishes. After an interrupted process, confirm its provider has stopped before removing ${file}.`);
    throw error;
  });
  try {
    await handle.writeFile(`${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`);
    return await action();
  } finally {
    await handle.close();
    await unlink(file);
  }
}


/** Call after original-thread reply confirmation, outside provider/session locks.
 * A retry repairs memory only: it must never cause a reply or provider turn replay.
 */
export async function recordNativeOutcome(input: {
  home: string; projectId: string; eventId: string; worker: boolean; projectCreated: boolean;
}): Promise<void> {
  if (typeof input.projectId !== 'string' || typeof input.eventId !== 'string' || !input.eventId.trim()
    || input.eventId.length > 256 || /[\p{C}]/u.test(input.eventId)
    || typeof input.worker !== 'boolean' || typeof input.projectCreated !== 'boolean') {
    throw new NativeError('invalid-outcome', 'Native activity requires a project, an opaque event key and boolean outcome flags.');
  }
  validateProjectId(input.projectId);
  // Only this digest is persisted. The internal delivery request ID is never written or echoed.
  const key = createHash('sha256').update(JSON.stringify(['native-outcome-v1', input.projectId, input.eventId])).digest('hex');
  await withSessionLock(input.home, input.projectId, async () => {
    const pm = await readSession(input.home, input.projectId);
    if (!pm) throw new NativeError('setup-required', 'The project PM must exist before recording activity.');
    const apply = async (oldblue?: NativeSession) => {
      const folder = join(input.home, 'native', 'outcomes');
      await nativeDirectory(folder, true, true);
      const receipt = join(folder, `${key}.json`);
      const metadata = { version: 1, worker: input.worker, projectCreated: input.projectCreated };
      const pending = JSON.stringify({ ...metadata, completed: false });
      const completed = JSON.stringify({ ...metadata, completed: true });
      try {
        const previous = (await readNativeFile(receipt, 1024, true)).toString('utf8');
        if (previous === completed) return; // Deduplication survives eviction of older entries from Markdown.
        if (previous !== pending) throw new NativeError('invalid-outcome', 'The saved activity receipt conflicts with this outcome.');
      } catch (error) { if (!missingNativeFile(error)) throw error; }
      // Pin flags before either role changes, including retries after partial completion.
      await writeNativeFile(receipt, pending);
      const event = { key, projectId: input.projectId, worker: input.worker, projectCreated: input.projectCreated };
      await appendNativeRoleActivity(input.home, pm, event);
      if (oldblue) await appendNativeRoleActivity(input.home, oldblue, event);
      // Written only after both tiers succeed. The block key also covers a retry
      // after a partial update or a crash before this local receipt is committed.
      await writeNativeFile(receipt, completed);
    };
    if (input.projectCreated) {
      // Match setup's PM -> OldBlue lock order. Never reclaim a busy/stale lock.
      await withSessionLock(input.home, undefined, async () => {
        const oldblue = await readSession(input.home);
        if (!oldblue) throw new NativeError('setup-required', 'OldBlue must exist before recording project creation.');
        await apply(oldblue);
      });
    } else await apply();
  });
  // Retry capture even for a deduped event: an earlier local queue attempt may have failed.
  await queueNativeMemoryBackup(input.home);
}
