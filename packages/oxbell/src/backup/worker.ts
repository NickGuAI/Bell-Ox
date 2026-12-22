import { createGwscli, type Gwscli } from '../google/gwscli.js';
import { readGoogleSelection } from '../google/managedFolder.js';
import { selectedGitHubStore, type GitHubDependencies } from './githubSelection.js';
import { readBackupSelection } from './selection.js';
import { createBackupQueue, type BackupQueueOptions } from './queue.js';

export interface BackupWorkerOptions extends Pick<GitHubDependencies, 'credentials' | 'fetch'> {
  home: string;
  env?: NodeJS.ProcessEnv;
  /** Time between upload passes; one minute by default. */
  intervalMs?: number;
  /** Tests replace the Google adapter that is made for the saved account. */
  gwscliFor?: (account: string) => Gwscli;
  /** Tests pass a clock and retry timing through to the queue. */
  queue?: Pick<BackupQueueOptions, 'now' | 'retryMs' | 'maxRetryMs'>;
}

/**
 * A backup upload worker. Every interval it reads the selected store and
 * makes one upload pass for that destination, so a snapshot that
 * `oxbell backup now` could not upload is retried with the queue's backoff.
 * The pass holds the queue's upload lock, so it never uploads at the same time
 * as `oxbell backup now` in another process. Without a saved account it does
 * nothing; the commands report that. No command starts it since the HappyHerd
 * daemon was removed: `oxbell backup now` and `archive` make their own pass,
 * and each Hub check pass makes one for queued Drive snapshots.
 */
export function startBackupWorker(options: BackupWorkerOptions) {
  const gwscliFor = options.gwscliFor ?? ((account: string) => createGwscli({ account, env: options.env }));
  let pass: Promise<void> | undefined, stopped = false;

  async function upload() {
    const store = await readBackupSelection(options.home);
    let queue: ReturnType<typeof createBackupQueue>;
    if (store.store === 'github') {
      queue = createBackupQueue({ ...options.queue, home: options.home, store: await selectedGitHubStore(store, options) });
    } else {
      const selection = await readGoogleSelection(options.home);
      if (!selection.ok) return;
      queue = createBackupQueue({ ...options.queue, home: options.home, gwscli: gwscliFor(selection.value.account) });
    }
    try { await queue.runOnce(); } finally { await queue.stop(); }
  }
  function runOnce(): Promise<void> {
    if (stopped) return pass ?? Promise.resolve();
    // The queue records upload failures for status; nothing else here can fail usefully.
    pass ??= upload().catch(() => {}).finally(() => { pass = undefined; });
    return pass;
  }

  const timer = setInterval(() => { void runOnce(); }, options.intervalMs ?? 60_000);
  timer.unref();
  return {
    runOnce,
    /** Ends the timer and waits for a pass in progress, so the lock is released. */
    async stop() {
      stopped = true;
      clearInterval(timer);
      await pass;
    },
  };
}
