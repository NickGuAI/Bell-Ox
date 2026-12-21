import { createBackupQueue } from '../backup/queue.js';
import { readBackupSelection } from '../backup/selection.js';
import { createGwscli } from '../google/gwscli.js';
import { readGoogleSelection } from '../google/managedFolder.js';

export type NativeMemoryBackupResult =
  | { state: 'queued'; snapshotId: string }
  | { state: 'skipped'; reason: 'setup-required' | 'other-store' }
  | { state: 'failed' };

/**
 * Capture only into the existing local queue. No provider, account, credential,
 * Drive or GitHub operation is performed here. `backup now` uploads/retries;
 * setup and completed turns never require the legacy daemon to persist memory.
 */
export async function queueNativeMemoryBackup(home: string): Promise<NativeMemoryBackupResult> {
  let queue: ReturnType<typeof createBackupQueue> | undefined;
  try {
    const store = await readBackupSelection(home);
    // GitHub preparation can fetch credentials or discover a branch. Leave it to
    // the explicit backup CLI rather than doing that during session persistence.
    if (store.store !== 'drive') return { state: 'skipped', reason: 'other-store' };
    const selection = await readGoogleSelection(home);
    if (!selection.ok) return selection.error.kind === 'not-set-up'
      ? { state: 'skipped', reason: 'setup-required' } : { state: 'failed' };
    queue = createBackupQueue({ home, gwscli: createGwscli({ account: selection.value.account }) });
    return { state: 'queued', snapshotId: await queue.enqueue() };
  } catch {
    // Queue capture failures are available through backup status. Do not turn a
    // completed provider turn into a retry of the user's work, or print its data.
    return { state: 'failed' };
  } finally { await queue?.stop(); }
}
