/** Bounded durable maintenance receipts and explicit local-owner recovery. */
import { randomUUID } from 'node:crypto';
import { lstat, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { ArchiveDiscussion } from '../archive/index.js';
import { withNativeLock } from '../native/lock.js';
import { missingNativeFile, nativeDirectory, nativeRegular, readNativeFile, writeNativeFile } from '../native/nativeMemoryFiles.js';
import { recordOwnedPage, recordPointProof } from './evidence.js';
import { noSecretsInMemoryEvidence, topicError, verifiedPagePoints } from './topics.js';

export const JOURNAL_LIMIT = 8 * 1024 * 1024;
export function checkJournalSize(value: unknown, reserve = 2048): void {
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > JOURNAL_LIMIT - reserve) throw topicError('memory-plan-too-large', 'The maintenance evidence exceeds its safe size limit. Reduce the planned work before retrying.');
}
export interface Journal {
  (value: unknown): Promise<void>;
  mutate<T>(action: () => Promise<T>): Promise<T>;
  changed(): void;
}
const RUN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const folder = (home: string) => join(home, 'native', 'memory-archive');
const readJson = async (path: string, limit: number) => JSON.parse((await readNativeFile(path, limit)).toString('utf8')) as Record<string, unknown>;

/** Before deleting an old archive journal, retain only its archived-point proof. */
async function preserveProof(home: string, value: Record<string, unknown>): Promise<void> {
  if (value.operation !== 'archive' || value.state !== 'complete' || typeof value.repository !== 'string'
    || !Array.isArray(value.pages) || !Array.isArray(value.topics)) return;
  for (const item of value.pages as { page: number; title: string }[]) {
    const topic = (value.topics as { title: string; body: string; label: string }[]).find(topic => topic.title === item.title);
    if (!topic || !Number.isSafeInteger(item.page) || item.page <= 0) throw topicError('memory-journal-invalid', 'An archive journal cannot be safely compacted. It was retained.');
    const page = { number: item.page, title: topic.title, body: topic.body, labels: [topic.label], closed: false } as ArchiveDiscussion;
    const proof = await verifiedPagePoints(home, value.repository, page);
    if (proof) await recordPointProof(home, value.repository, page, proof.label, proof.points);
    else await recordOwnedPage(home, value.repository, page);
  }
}
export async function pruneMemoryJournals(home: string): Promise<void> {
  const root = folder(home);
  const names = (await readdir(root)).filter(name => name.endsWith('.json') && RUN.test(name.slice(0, -5)));
  const files = await Promise.all(names.map(async name => {
    const path = join(root, name); await nativeRegular(path);
    return { path, mtime: (await lstat(path)).mtimeMs };
  }));
  files.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path));
  for (const file of files.slice(10)) {
    const value = await readJson(file.path, JOURNAL_LIMIT);
    if (!['complete', 'failed-before-write', 'cleared'].includes(value.state as string)) continue;
    await preserveProof(home, value);
    await nativeRegular(file.path);
    await unlink(file.path);
  }
}
export async function inspectMemoryRun(home: string): Promise<Record<string, unknown>> {
  let current;
  try { current = await readJson(join(folder(home), 'current.json'), 4096); }
  catch (error) { if (missingNativeFile(error)) return { state: 'idle' }; throw error; }
  if (typeof current.run !== 'string' || !RUN.test(current.run) || !['pending', 'complete'].includes(current.state as string)) {
    throw topicError('memory-journal-invalid', 'The maintenance receipt is invalid. It was kept unchanged.');
  }
  const value = await readJson(join(folder(home), `${current.run}.json`), JOURNAL_LIMIT);
  return { state: current.state, run: current.run, operation: value.operation, repository: value.repository,
    journal: `native/memory-archive/${current.run}.json`, failure: value.failure,
    pages: Array.isArray(value.pages) ? value.pages.map(page => (page as { page?: number }).page).filter(Number.isSafeInteger) : [] };
}
/** This acknowledgement never replays a provider or mutation, or edits memory. */
export async function clearMemoryRun(home: string, reviewedRun: string): Promise<Record<string, unknown>> {
  if (!RUN.test(reviewedRun)) throw topicError('memory-review-required', 'Supply the exact reviewed run ID from memory archive inspect.');
  await nativeDirectory(folder(home));
  const reviewed = await inspectMemoryRun(home);
  if (reviewed.state !== 'pending' || reviewed.run !== reviewedRun) throw topicError('memory-review-required', 'Only the currently held, explicitly reviewed run can be cleared.');
  // A reviewed clear may reclaim a provably dead owner. The kernel guard still
  // refuses live owners; the run ID is checked again while holding the lock.
  return withNativeLock(join(folder(home), 'operation.lock'), { protectInterrupted: false }, async () => {
    const current = await inspectMemoryRun(home);
    if (current.state !== 'pending' || current.run !== reviewedRun) throw topicError('memory-review-required', 'Only the currently held, explicitly reviewed run can be cleared.');
    const path = join(folder(home), `${reviewedRun}.json`);
    const value = await readJson(path, JOURNAL_LIMIT);
    await writeNativeFile(path, JSON.stringify({ ...value, state: 'cleared', reviewedRun }));
    await writeNativeFile(join(folder(home), 'current.json'), JSON.stringify({ state: 'complete', run: reviewedRun }));
    await pruneMemoryJournals(home);
    return { state: 'cleared', run: reviewedRun, replayed: false };
  });
}
export async function maintenance<T>(home: string, action: (journal: Journal, run: string) => Promise<T>): Promise<T> {
  const root = folder(home);
  await nativeDirectory(root, true, true);
  return withNativeLock(join(root, 'operation.lock'), { protectInterrupted: true }, async () => {
    const current = join(root, 'current.json');
    try {
      const prior = await readJson(current, 4096);
      if (prior.state !== 'complete') throw topicError('memory-uncertain', 'A prior memory run is held. Run oxbell memory archive inspect; after reviewing its pages and local files, clear only that run with --reviewed-run. Nothing was replayed.');
    } catch (error) { if (!missingNativeFile(error)) throw error; }
    const run = randomUUID(), path = join(root, `${run}.json`);
    let started = false, changed = false, last: unknown;
    const journal = (async (value: unknown) => {
      noSecretsInMemoryEvidence(value);
      const text = `${JSON.stringify(value)}\n`;
      if (Buffer.byteLength(text) > JOURNAL_LIMIT) throw topicError('memory-plan-too-large', 'The maintenance journal exceeds its safe size limit.');
      await writeNativeFile(path, text); last = value;
      if (!started) { await writeNativeFile(current, JSON.stringify({ state: 'pending', run })); started = true; }
    }) as Journal;
    journal.changed = () => { changed = true; };
    journal.mutate = async <R>(call: () => Promise<R>): Promise<R> => {
      const earlier = changed;
      changed = true;
      try { return await call(); }
      catch (error) {
        if (!earlier && (error as { mutationAttempted?: boolean }).mutationAttempted === false) changed = false;
        throw error;
      }
    };
    try {
      const result = await action(journal, run);
      if (started) await writeNativeFile(current, JSON.stringify({ state: 'complete', run }));
      await pruneMemoryJournals(home);
      return result;
    } catch (error) {
      if (started && !changed && (error as { code?: string }).code !== 'memory-rollback-failed') {
        await journal({ ...(last as Record<string, unknown>), state: 'failed-before-write' });
        await writeNativeFile(current, JSON.stringify({ state: 'complete', run }));
        await pruneMemoryJournals(home);
      } else if (started) {
        const detail = error as { code?: unknown; mutationAttempted?: unknown; pageNumber?: unknown };
        const failure = {
          code: typeof detail.code === 'string' && /^[a-z-]{1,80}$/.test(detail.code) ? detail.code : 'memory-operation-failed',
          mutationAttempted: detail.mutationAttempted === true || changed,
          ...(Number.isSafeInteger(detail.pageNumber) && Number(detail.pageNumber) > 0 ? { pageNumber: detail.pageNumber } : {}),
        };
        await journal({ ...(last as Record<string, unknown>), state: 'held', failure });
      }
      throw error;
    }
  });
}
