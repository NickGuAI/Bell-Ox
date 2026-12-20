import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isRoleId, OLDBLUE_ROLE_ID } from '../memory/roles.js';

interface ProjectManagerBase {
  schemaVersion: 1;
  /** One manager per Project. Its record and memory use the Project ID. */
  id: string;
  projectId: string;
  projectName: string;
  provider: string;
  path: string;
  memoryRoleId: string;
  createdAt: string;
  updatedAt: string;
}

/** Partial creation is saved so an interrupted command does not lose its session. */
export type ProjectManagerRecord = ProjectManagerBase & (
  | {
    status: 'creating' | 'removing' | 'removed';
    sessionId: string | null;
    hubAccount: string | null;
    hubDocumentId: string | null;
    hubTabId: string | null;
    hubTabUrl: string | null;
  }
  | {
    status: 'active';
    sessionId: string;
    hubAccount: string;
    hubDocumentId: string;
    hubTabId: string;
    hubTabUrl: string;
  }
);

export type ActiveProjectManagerRecord = Extract<ProjectManagerRecord, { status: 'active' }>;

export class ProjectManagerRecordError extends Error {
  constructor(readonly code: 'invalid' | 'unsafe-path' | 'busy', message: string) {
    super(message);
    this.name = 'ProjectManagerRecordError';
  }
}

export function projectManagerPath(home: string, id: string): string {
  if (!isRoleId(id) || id === OLDBLUE_ROLE_ID) {
    throw new ProjectManagerRecordError('invalid', 'A project manager ID must be a Project ID (letters, digits, dot, dash or underscore), not oldblue.');
  }
  return join(home, 'pm', `${id}.json`);
}

const oneLine = (value: unknown): value is string => typeof value === 'string'
  && value.trim().length > 0 && !/[\r\n\0]/.test(value);
const timestamp = (value: unknown): value is string => oneLine(value) && Number.isFinite(Date.parse(value));

function validate(value: unknown, file: string, id: string): ProjectManagerRecord {
  const record = value as Partial<ProjectManagerRecord> | null;
  const invalid = () => new ProjectManagerRecordError('invalid', `${file} is not a valid BellOx project manager record. Fix or move it, then try again.`);
  if (!record || typeof record !== 'object' || Array.isArray(record)
    || record.schemaVersion !== 1 || record.id !== id || record.projectId !== id || record.memoryRoleId !== id
    || !oneLine(record.projectName) || !oneLine(record.provider)
    || !oneLine(record.path) || !isAbsolute(record.path)
    || !timestamp(record.createdAt) || !timestamp(record.updatedAt)
    || !['creating', 'active', 'removing', 'removed'].includes(record.status ?? '')) throw invalid();
  for (const field of ['sessionId', 'hubAccount', 'hubDocumentId', 'hubTabId', 'hubTabUrl'] as const) {
    if (!(record.status !== 'active' && record[field] === null) && !oneLine(record[field])) throw invalid();
  }
  return record as ProjectManagerRecord;
}

async function refuseLink(path: string): Promise<void> {
  try {
    if ((await lstat(path)).isSymbolicLink()) {
      throw new ProjectManagerRecordError('unsafe-path', `${path} is a link. Project manager records must use real folders and files.`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function ensureFolder(home: string): Promise<string> {
  const folder = join(home, 'pm');
  await refuseLink(folder);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await refuseLink(folder);
  return folder;
}

/** Reads one record, including a removed or interrupted manager. Missing is undefined. */
export async function readProjectManager(home: string, id: string): Promise<ProjectManagerRecord | undefined> {
  const file = projectManagerPath(home, id);
  await refuseLink(join(home, 'pm'));
  await refuseLink(file);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProjectManagerRecordError('invalid', `${file} is not valid JSON. Fix or move it, then try again.`);
  }
  return validate(parsed, file, id);
}

/** The shared watcher roster: only fully created, active managers, in Project ID order. */
export async function readProjectManagers(home: string): Promise<ActiveProjectManagerRecord[]> {
  const folder = join(home, 'pm');
  await refuseLink(folder);
  let names: string[];
  try {
    names = await readdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const records: ActiveProjectManagerRecord[] = [];
  for (const name of names.filter((name) => name.endsWith('.json')).sort()) {
    const record = await readProjectManager(home, name.slice(0, -5));
    if (record?.status === 'active') records.push(record);
  }
  return records;
}

/** Atomic replacement. Callers use the per-manager lock around a whole lifecycle change. */
export async function writeProjectManager(home: string, record: ProjectManagerRecord): Promise<void> {
  const file = projectManagerPath(home, record.id);
  validate(record, file, record.id);
  await ensureFolder(home);
  await refuseLink(file);
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await refuseLink(join(home, 'pm'));
    await refuseLink(file);
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

/** Refuses concurrent lifecycle commands. An abandoned lock is reported, never silently reclaimed. */
export async function withProjectManagerLock<T>(home: string, id: string, action: () => Promise<T>): Promise<T> {
  const lock = `${projectManagerPath(home, id)}.lock`;
  await ensureFolder(home);
  await refuseLink(lock);
  const handle = await open(lock, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST') {
      throw new ProjectManagerRecordError('busy', `Project manager ${id} is locked by another command. If no command is running, inspect and remove ${lock} before trying again.`);
    }
    throw error;
  });
  try {
    return await action();
  } finally {
    await handle.close();
    await unlink(lock);
  }
}
