import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createBackupQueue } from '../backup/queue.js';
import { readBackupSelection } from '../backup/selection.js';
import { packSnapshot, verifySnapshot, type SnapshotManifest } from '../backup/snapshot.js';
import { createGwscli } from '../google/gwscli.js';
import { readGoogleSelection } from '../google/managedFolder.js';
import { withNativeLock } from './lock.js';
import { missingNativeFile, nativeDirectory, readNativeFile, writeNativeFile } from './nativeMemoryFiles.js';

export type NativeMemoryBackupResult =
  | { state: 'queued'; snapshotId: string }
  | { state: 'skipped'; reason: 'setup-required' | 'other-store' | 'unchanged' | 'busy' }
  | { state: 'failed' };

const fingerprint = (manifest: SnapshotManifest): string => createHash('sha256').update(JSON.stringify(manifest.files)).digest('hex');
const jobPath = (home: string, id: string) => join(home, 'backup', 'queue', `${id}.json`);
const snapshotId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);

async function selection(home: string) {
  // Inspect local settings before the existing selectors open them. Never open credentials.
  for (const [folder, name] of [['backup', 'store.json'], ['google', 'drive-folder.json']]) {
    try { await readNativeFile(join(home, folder!, name!), 32_768); }
    catch (error) { if (!missingNativeFile(error)) throw error; }
  }
  const store = await readBackupSelection(home);
  if (store.store !== 'drive') return { state: 'skipped', reason: 'other-store' } as const;
  const google = await readGoogleSelection(home);
  if (!google.ok) return google.error.kind === 'not-set-up'
    ? { state: 'skipped', reason: 'setup-required' } as const : { state: 'failed' } as const;
  return { state: 'ready', account: google.value.account } as const;
}

/** Local capture only. Snapshot allowlists exclude native records, prompts and provider auth. */
export async function queueNativeMemoryBackup(home: string): Promise<NativeMemoryBackupResult> {
  const lockPath = join(home, 'native', 'memory-backup.lock');
  try {
    const selected = await selection(home);
    if (selected.state !== 'ready') return selected;
    await nativeDirectory(join(home, 'native'), true, true);
    // The shared lock recovers identifiable abandoned owners and keeps uncertain
    // records. Hold it through deduplication, enqueue, marker write and queue stop.
    return await withNativeLock<NativeMemoryBackupResult>(lockPath, { busyCode: 'memory-backup-busy' }, async () => {
      let queue: ReturnType<typeof createBackupQueue> | undefined;
      try {
        const account = selected.account.trim().toLowerCase();
        // The digest excludes timestamps, session IDs and backup IDs. Credential checks
        // and the existing curated-memory allowlist run before any queue job is written.
        const { manifest } = await packSnapshot(home);
        const digest = fingerprint(manifest), marker = join(home, 'native', 'memory-backup-state.json');
        try {
          const previous = JSON.parse((await readNativeFile(marker, 4096)).toString('utf8'));
          if (previous.version === 1 && previous.account === account && previous.digest === digest && snapshotId(previous.snapshotId)) {
            const job = JSON.parse((await readNativeFile(jobPath(home, previous.snapshotId), 128 * 1024 * 1024)).toString('utf8'));
            if (job.id === previous.snapshotId && job.account === account && (job.store ?? 'drive') === 'drive' && !job.receipt?.trashed) {
              return { state: 'skipped', reason: 'unchanged' };
            }
          }
        } catch (error) { if (!missingNativeFile(error)) throw error; }
        queue = createBackupQueue({ home, gwscli: createGwscli({ account: selected.account }) });
        const id = await queue.enqueue();
        // enqueue captures once more under its own contract. Record its actual contents,
        // not the earlier view, so a concurrent curated-memory edit is never lost.
        const job = JSON.parse((await readNativeFile(jobPath(home, id), 128 * 1024 * 1024)).toString('utf8'));
        const captured = await verifySnapshot(Buffer.from(job.archive, 'base64'));
        await writeNativeFile(marker, JSON.stringify({ version: 1, account, snapshotId: id, digest: fingerprint(captured.manifest) }));
        return { state: 'queued', snapshotId: id };
      } finally {
        await queue?.stop();
      }
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'memory-backup-busy') {
      return { state: 'skipped', reason: 'busy' };
    }
    // Never convert a completed provider turn into a replay or expose private data.
    return { state: 'failed' };
  }
}

/** Scheduled watcher hook: upload due Drive jobs already captured by session writes. */
export async function flushNativeMemoryBackup(home: string): Promise<void> {
  const selected = await selection(home);
  if (selected.state === 'failed') throw new Error('Native memory backup settings are invalid.');
  if (selected.state !== 'ready') return;
  const worker = createBackupQueue({ home, gwscli: createGwscli({ account: selected.account }) });
  try { await worker.runOnce(); }
  finally { await worker.stop(); }
}
