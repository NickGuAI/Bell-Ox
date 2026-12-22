import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { ensureNativeRoleMemory, retireNativeRoleMemory } from './roleMemory.js';
import { queueNativeMemoryBackup } from './memoryBackup.js';
import type { NativeProvider } from './claudeProvider.js';
import { missingNativeFile, nativeDirectory, nativeRegular, readNativeFile, writeNativeFile } from './nativeMemoryFiles.js';
import { withNativeLock } from './lock.js';

export class NativeError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const notStartedTurns = new WeakSet<object>();
/** Marks a controller runner refusal raised before any provider turn began.
 * Callers may release their own reservation; nothing needs reconciliation. */
export function markTurnNotStarted<T>(error: T): T {
  if (typeof error === 'object' && error !== null) notStartedTurns.add(error);
  return error;
}
export function turnNotStarted(error: unknown): boolean {
  return typeof error === 'object' && error !== null && notStartedTurns.has(error);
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

/** Report an interrupted attempt once; its receipt does not gate new commands.
 * Snapshot-based maintenance and other controllers must see unchanged memory.
 * Only ordinary native session callers opt into retirement at this boundary.
 */
export async function withSessionLock<T>(home: string, projectId: string | undefined, action: () => Promise<T>,
  options: { retireMemory?: boolean } = {}): Promise<T> {
  const retireMemory = options.retireMemory === true;
  const file = `${sessionPath(home, projectId)}.lock`;
  await ensureFolder(home);
  await nativeRegular(file).catch(error => { if (!missingNativeFile(error)) throw error; });
  return withNativeLock(file, { protectInterrupted: true }, async () => {
    if (retireMemory) {
      // Migrate only a verified, existing session owner, under this same lock.
      // Retirement never acquires another session lock or blocks ordinary usage.
      try {
        const session = await readSession(home, projectId);
        if (session && await retireNativeRoleMemory(home, session)) await queueNativeMemoryBackup(home);
      } catch { /* The action retains its own session validation and error contract. */ }
    }
    return action();
  });
}


/** Call after original-thread reply confirmation, outside provider/session locks.
 * A retry completes the local receipt only: never replay a reply or provider turn.
 */
export async function recordNativeOutcome(input: {
  home: string; projectId: string; eventId: string; worker: boolean; projectCreated: boolean;
}): Promise<void> {
  if (typeof input.projectId !== 'string' || typeof input.eventId !== 'string' || !input.eventId.trim()
    || input.eventId.length > 256 || /[\p{C}]/u.test(input.eventId)
    || typeof input.worker !== 'boolean' || typeof input.projectCreated !== 'boolean') {
    throw new NativeError('invalid-outcome', 'A delivery outcome requires a project, an opaque event key and boolean outcome flags.');
  }
  validateProjectId(input.projectId);
  // Only this digest is persisted. The internal delivery request ID is never written or echoed.
  const key = createHash('sha256').update(JSON.stringify(['native-outcome-v1', input.projectId, input.eventId])).digest('hex');
  await withSessionLock(input.home, input.projectId, async () => {
    const pm = await readSession(input.home, input.projectId);
    if (!pm) throw new NativeError('setup-required', 'The project PM must exist before recording an outcome.');
    const folder = join(input.home, 'native', 'outcomes');
    await nativeDirectory(folder, true, true);
    const receipt = join(folder, `${key}.json`);
    const metadata = { version: 1, worker: input.worker, projectCreated: input.projectCreated };
    const pending = JSON.stringify({ ...metadata, completed: false });
    const completed = JSON.stringify({ ...metadata, completed: true });
    try {
      const previous = (await readNativeFile(receipt, 1024, true)).toString('utf8');
      if (previous === completed) return;
      if (previous !== pending) throw new NativeError('invalid-outcome', 'The saved receipt conflicts with this delivery outcome.');
    } catch (error) { if (!missingNativeFile(error)) throw error; }
    // Finish legacy pending receipts too, without replaying their Markdown writes.
    // One atomic local receipt now owns completion; curated memory is untouched.
    await writeNativeFile(receipt, completed);
  });
  // Retry capture even for a deduped event: an earlier local queue attempt may have failed.
  await queueNativeMemoryBackup(input.home);
}
