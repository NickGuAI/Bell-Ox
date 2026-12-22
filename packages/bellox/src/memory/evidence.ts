/** Minimal local ownership and source proof survive pruning full run journals. */
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isRetiredDiscussion, type ArchiveDiscussion } from '../archive/index.js';
import { checkText } from '../backup/snapshot.js';
import { missingNativeFile, nativeDirectory, readNativeFile, writeNativeFile } from '../native/nativeMemoryFiles.js';
import type { TopicPoint } from './topics.js';

const key = (repository: string) => createHash('sha256').update(repository.toLowerCase()).digest('hex');
export const pageDigest = (title: string, body: string) => createHash('sha256').update(JSON.stringify([title, body])).digest('hex');
const folder = (home: string) => join(home, 'native', 'memory-archive', 'proofs');
const pathFor = (home: string, repository: string, number: number) => join(folder(home), `${key(repository)}-${number}.json`);
interface PageProof {
  version: 1; repository: string; number: number; digest: string; retired?: boolean; label?: string; points?: TopicPoint[];
}
async function readProof(home: string, repository: string, number: number): Promise<PageProof | undefined> {
  try {
    const bytes = await readNativeFile(pathFor(home, repository, number), 2 * 1024 * 1024);
    checkText(bytes);
    const value = JSON.parse(bytes.toString('utf8')) as PageProof;
    return value.version === 1 && value.repository.toLowerCase() === repository.toLowerCase() && value.number === number
      && typeof value.digest === 'string' ? value : undefined;
  } catch (error) { if (missingNativeFile(error)) return undefined; throw error; }
}
/** Call only after the newly created page has been read back exactly. */
export async function recordOwnedPage(home: string, repository: string, page: Pick<ArchiveDiscussion, 'number' | 'title' | 'body'>): Promise<void> {
  if (!Number.isSafeInteger(page.number) || page.number <= 0) throw new Error('Invalid memory page receipt.');
  await nativeDirectory(folder(home), true, true);
  const previous = await readProof(home, repository, page.number);
  const digest = pageDigest(page.title, page.body);
  if (previous?.digest === digest) return;
  await writeNativeFile(pathFor(home, repository, page.number), JSON.stringify({ version: 1, repository, number: page.number, digest, ...(previous?.retired ? { retired: true } : {}) }));
}
/** A compact proof contains only the archived points, never the rest of a seat's memory. */
export async function recordPointProof(home: string, repository: string, page: Pick<ArchiveDiscussion, 'number' | 'title' | 'body'>, label: string, points: TopicPoint[]): Promise<void> {
  await recordOwnedPage(home, repository, page);
  const previous = await readProof(home, repository, page.number);
  const value = { version: 1, repository, number: page.number, digest: pageDigest(page.title, page.body), ...(previous?.retired ? { retired: true } : {}), label, points: points.map(({ id, source, role, label, file, line, text, shareable }) => ({ id, source, role, label, file, line, text, shareable })) };
  const text = JSON.stringify(value); checkText(Buffer.from(text));
  await writeNativeFile(pathFor(home, repository, page.number), text);
}
export async function compactPageProof(home: string, repository: string, page: Pick<ArchiveDiscussion, 'number' | 'title' | 'body'>): Promise<{ label: string; points: TopicPoint[] } | undefined> {
  const proof = await readProof(home, repository, page.number);
  if (proof?.digest !== pageDigest(page.title, page.body) || typeof proof.label !== 'string' || !Array.isArray(proof.points)) return undefined;
  return { label: proof.label, points: proof.points };
}
export async function ownedPageNumbers(home: string, repository: string, options: { includeRetired?: boolean } = {}): Promise<Set<number>> {
  let entries: string[];
  try { entries = await readdir(folder(home)); } catch (error) { if (missingNativeFile(error)) return new Set(); throw error; }
  const prefix = `${key(repository)}-`, result = new Set<number>();
  for (const name of entries) {
    if (!name.startsWith(prefix) || !/^[1-9]\d*\.json$/.test(name.slice(prefix.length))) continue;
    const number = Number(name.slice(prefix.length, -5));
    if (!Number.isSafeInteger(number)) continue;
    const proof = await readProof(home, repository, number);
    if (proof && (!proof.retired || options.includeRetired)) result.add(number);
  }
  return result;
}
export async function ownsPage(home: string, repository: string, number: number): Promise<boolean> { return Boolean(await readProof(home, repository, number)); }

/** Call only after a preserved-body retirement is read back from the archive. */
export async function recordRetiredPage(home: string, repository: string, page: ArchiveDiscussion): Promise<void> {
  if (!isRetiredDiscussion(page) || !Number.isSafeInteger(page.number) || page.number <= 0) throw new Error('A verified retired page is required.');
  await nativeDirectory(folder(home), true, true);
  const previous = await readProof(home, repository, page.number);
  // Preserve the original digest and points as historical source evidence.
  // Pruning a full journal must not reactivate this ownership entry.
  await writeNativeFile(pathFor(home, repository, page.number), JSON.stringify({
    ...(previous ?? { version: 1, repository, number: page.number, digest: pageDigest(page.title, page.body) }), retired: true,
  }));
}
