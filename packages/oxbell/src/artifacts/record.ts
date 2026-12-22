import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** One published artifact, as OxBell keeps it on this machine. */
export interface ArtifactRecord {
  /** Short name, unique in the record. The Vercel project is `project.name`. */
  name: string;
  /** Absolute path of the published file or folder. */
  source: string;
  kind: 'file' | 'folder';
  /** The link to open: the latest preview deployment. */
  url: string;
  /** Vercel deployment ID of that preview, or its host when `vercel` printed no ID. */
  deployment: string;
  project: { id: string; orgId: string; name: string };
  /** ISO 8601 time of the latest publish. */
  publishedAt: string;
  /** Message IDs per comment thread that OxBell has already returned as new, or written itself. */
  seen: Record<string, string[]>;
  /** The latest check of the artifact's open comment threads. */
  checked?: { at: string; openThreads: number };
}

export type ArtifactErrorCode = 'not-found' | 'invalid';

/** A problem with the input or the local record, with a message to show as is. */
export class ArtifactError extends Error {
  readonly code: ArtifactErrorCode;

  constructor(code: ArtifactErrorCode, message: string) {
    super(message);
    this.name = 'ArtifactError';
    this.code = code;
  }
}

/** OxBell's home: `OXBELL_HOME_DIR` when set (a leading `~` is the user's home), else `~/.oxbell`. */
export function oxbellHome(env: NodeJS.ProcessEnv = process.env): string {
  // Never adopt data from the earlier BellOx name: its credential and cron identities differ.
  const configured = env.OXBELL_HOME_DIR?.trim();
  if (!configured) return join(homedir(), '.oxbell');
  return configured === '~' || /^~[\\/]/.test(configured)
    ? join(homedir(), configured.slice(1))
    : resolve(configured);
}

export function recordPath(home: string): string {
  return join(home, 'artifacts', 'artifacts.json');
}

function isRecord(value: unknown): value is ArtifactRecord {
  const item = value as Partial<ArtifactRecord> | null;
  return typeof item === 'object' && item !== null
    && typeof item.name === 'string' && typeof item.source === 'string'
    && typeof item.url === 'string' && typeof item.project?.id === 'string'
    && typeof item.seen === 'object' && item.seen !== null;
}

/** Reads the record. A missing file is an empty record; a damaged one is an error, never reset. */
export async function readRecord(home: string): Promise<ArtifactRecord[]> {
  const file = recordPath(home);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ArtifactError('invalid', `${file} is not valid JSON. Fix or move it, then try again.`);
  }
  const artifacts = (parsed as { artifacts?: unknown }).artifacts;
  if (!Array.isArray(artifacts) || !artifacts.every(isRecord)) {
    throw new ArtifactError('invalid', `${file} is not a OxBell artifact record. Fix or move it, then try again.`);
  }
  return artifacts;
}

/** Replaces the record in one step, so a reader never sees half a file. */
export async function writeRecord(home: string, artifacts: readonly ArtifactRecord[]): Promise<void> {
  const file = recordPath(home);
  await mkdir(join(home, 'artifacts'), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ version: 1, artifacts }, null, 2)}\n`);
  await rename(temporary, file);
}

/** Finds an artifact by name, link or source path. */
export function findArtifact(
  artifacts: readonly ArtifactRecord[],
  reference: string,
  cwd: string = process.cwd(),
): ArtifactRecord {
  const link = reference.replace(/\/+$/, '');
  const found = artifacts.find((artifact) => artifact.name === reference)
    ?? artifacts.find((artifact) => artifact.url.replace(/\/+$/, '') === link)
    ?? artifacts.find((artifact) => artifact.source === resolve(cwd, reference));
  if (found === undefined) {
    throw new ArtifactError('not-found', `No published artifact "${reference}". Run \`oxbell artifact list\` to see their names.`);
  }
  return found;
}

/** Published artifacts, the latest publish first. */
export async function listArtifacts(home: string): Promise<ArtifactRecord[]> {
  const artifacts = await readRecord(home);
  return artifacts.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}
