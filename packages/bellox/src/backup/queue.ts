import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Gwscli } from '../google/gwscli.js';
import { ensureManagedFolder, fileStore } from '../google/managedFolder.js';
import { createWorkspace, FOLDER_MIME_TYPE, quote, type DriveFile } from '../google/workspace.js';
import { packSnapshot, verifySnapshot } from './snapshot.js';
import { findBackupFolder } from './restore.js';
import type { PreparedArchive } from './archive.js';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_JOB_BYTES = 128 * 1024 * 1024;
const MIME = 'application/gzip';
/** The upload lock's holder refreshes it while it works; a lock left by a process that died is taken over at this age. */
const LOCK_REFRESH_MS = 30_000, LOCK_STALE_MS = 120_000;
export interface BackupReceipt {
  snapshotId: string; fileId: string; folderId: string; createdAt: string; at: number;
  /** Only a successful create response proves this worker created the remote file. */
  owned: boolean;
  /** A completed retention action; upload history remains available to status. */
  trashed?: boolean;
}
export interface BackupFailure { at: number; kind: string; message: string; snapshotId?: string }
interface Job {
  version: 1; id: string; account: string; createdAt: string; attempts: number; nextAttemptAt: number;
  archive?: string; receipt?: BackupReceipt; failure?: BackupFailure;
  work?: Omit<PreparedArchive, 'bytes'>;
}
export interface BackupQueueOptions {
  home: string; gwscli: Gwscli; now?: () => number; retryMs?: number; maxRetryMs?: number; pollMs?: number; maxPending?: number;
  /** Successful snapshots created by this home to retain; defaults to 10. */
  keepLast?: number;
}
class QueueError extends Error {
  constructor(readonly kind: string, message: string) { super(message); }
}
function result<T>(value: { ok: true; value: T } | { ok: false; error: { kind: string; message?: string } }): T {
  if (!value.ok) throw new QueueError(value.error.kind, `Google backup operation failed (${value.error.kind}): ${(value.error.message ?? 'No details returned.').slice(0, 500)}`);
  return value.value;
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/**
 * One daemon worker per BellOx home. Other processes may enqueue unique jobs;
 * their concurrent enqueues can exceed the per-instance pending-count limit.
 * Local writers call request(); explicit commands await enqueue() for durability.
 * Neither path waits for Google. start() resumes persisted jobs after a restart.
 * Uploads hold a lock file in the queue folder, so processes that share a home,
 * such as `bellox backup now` and the daemon's worker, never upload at once.
 * Await stop() before releasing the home: it drains accepted work and its writes.
 */
export function createBackupQueue(options: BackupQueueOptions) {
  const home = resolve(options.home), directory = join(home, 'backup', 'queue');
  const google = createWorkspace(options.gwscli), now = options.now ?? Date.now;
  const maxPending = options.maxPending ?? 10, keepLast = options.keepLast ?? 10;
  if (!Number.isSafeInteger(keepLast) || keepLast < 1) throw new Error('Backup keepLast must be a positive integer.');
  const retryMs = options.retryMs ?? 60_000, maxRetryMs = options.maxRetryMs ?? 3_600_000, pollMs = options.pollMs ?? 1_000;
  if (![retryMs, maxRetryMs, pollMs, maxPending].every((n) => Number.isSafeInteger(n) && n > 0) || maxRetryMs < retryMs) {
    throw new Error('Backup retry and polling intervals must be positive integers, with maximum retry at least the initial retry.');
  }
  let timer: ReturnType<typeof setTimeout> | undefined, running = false, active: Promise<void> | undefined;
  let capturing: Promise<void> | undefined, volatileFailure: BackupFailure | undefined;
  let stopped = false, stopping: Promise<void> | undefined;
  let nextRetentionAt = 0;
  let enqueueTail: Promise<void> = Promise.resolve(), requestedAgain = false;
  const account = () => options.gwscli.account?.trim().toLowerCase() ?? '';
  const jobPath = (id: string) => join(directory, `${id}.json`);

  async function folder(path: string, create = true) {
    if (create) {
      try { await mkdir(path, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    if (!(await lstat(path)).isDirectory()) throw new QueueError('unsafe-path', 'Backup state folders must be real directories.');
  }
  async function initialize() {
    if (!(await lstat(home)).isDirectory()) throw new QueueError('unsafe-path', 'BellOx home must be a real directory.');
    await folder(join(home, 'backup')); await folder(directory); await folder(join(home, 'google'));
    try {
      const info = await lstat(join(home, 'google', 'drive-folder.json'));
      if (!info.isFile() || info.nlink !== 1) throw new QueueError('unsafe-path', 'The saved Drive folder must be a regular, unlinked file.');
    } catch (error) { if (!missing(error)) throw error; }
  }
  async function atomic(path: string, value: unknown) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }).catch(() => {}); }
  }
  async function readSafe(path: string, maximum = MAX_JOB_BYTES) {
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > maximum) throw new QueueError('invalid-state', 'Backup state file is linked, oversized or not a regular file.');
    return readFile(path);
  }
  async function readJob(id: string): Promise<Job> {
    const job = JSON.parse((await readSafe(jobPath(id))).toString('utf8')) as Job;
    if (job?.version !== 1 || job.id !== id || typeof job.account !== 'string' || !job.account
      || typeof job.createdAt !== 'string' || !Number.isFinite(Date.parse(job.createdAt))
      || !Number.isSafeInteger(job.attempts) || job.attempts < 0 || !Number.isFinite(job.nextAttemptAt)
      || (!job.receipt && typeof job.archive !== 'string')) throw new QueueError('invalid-state', 'Saved backup job is invalid.');
    if (job.failure && (!Number.isFinite(job.failure.at) || typeof job.failure.kind !== 'string' || typeof job.failure.message !== 'string'
      || (job.failure.snapshotId !== undefined && job.failure.snapshotId !== id))) throw new QueueError('invalid-state', 'Saved backup failure is invalid.');
    if (job.receipt && (job.receipt.snapshotId !== id || job.receipt.createdAt !== job.createdAt || typeof job.receipt.fileId !== 'string' || !job.receipt.fileId
      || typeof job.receipt.folderId !== 'string' || !job.receipt.folderId || !Number.isFinite(job.receipt.at) || typeof job.receipt.owned !== 'boolean'
      || (job.receipt.trashed !== undefined && typeof job.receipt.trashed !== 'boolean'))) {
      throw new QueueError('invalid-state', 'Saved backup receipt is invalid.');
    }
    if (job.work !== undefined) {
      const work = job.work;
      if (!work || typeof work.name !== 'string' || !work.name
        || !['file', 'directory'].includes(work.kind) || !/^[a-f0-9]{64}$/.test(work.digest)
        || typeof work.title !== 'string' || !work.title || /[/\\\p{C}]/u.test(work.title)
        || !['application/octet-stream', MIME].includes(work.mimeType)
        || (work.project !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(work.project))) {
        throw new QueueError('invalid-state', 'Saved finished-work archive metadata is invalid.');
      }
    }
    return job;
  }
  async function ids(create = true) {
    if (create) await initialize();
    else for (const path of [home, join(home, 'backup'), directory]) await folder(path, false);
    return (await readdir(directory)).filter((name) => name.endsWith('.json') && ID.test(name.slice(0, -5))).map((name) => name.slice(0, -5)).sort();
  }
  function failure(error: unknown, snapshotId?: string): BackupFailure {
    return { at: now(), kind: error instanceof QueueError ? error.kind : 'local-failure',
      message: error instanceof SyntaxError ? 'Saved backup state is not valid JSON.'
        : error instanceof Error ? error.message.slice(0, 600) : 'Could not pack, read or save backup state.', ...(snapshotId ? { snapshotId } : {}) };
  }
  async function recordFailure(error: unknown, snapshotId?: string) {
    volatileFailure = failure(error, snapshotId);
    try { await initialize(); await atomic(join(directory, 'failure.json'), volatileFailure); } catch { /* status still exposes the error if disk writes fail */ }
  }

  async function capture(): Promise<string> {
    if (!account()) throw new QueueError('no-account', 'Select a Google account before queueing a backup.');
    const selectedAccount = account();
    let pending = 0;
    for (const id of await ids()) {
      try { if (!(await readJob(id)).receipt) pending++; } catch { pending++; }
    }
    if (pending >= maxPending) throw new QueueError('queue-full', 'Pending backup limit reached; waiting for uploads to succeed.');
    const { manifest, archive } = await packSnapshot(home, { now: new Date(now()) });
    const job: Job = { version: 1, id: manifest.id, account: selectedAccount, createdAt: manifest.createdAt,
      attempts: 0, nextAttemptAt: now(), archive: archive.toString('base64') };
    await atomic(jobPath(job.id), job);
    return job.id;
  }
  function acceptEnqueue(): Promise<string> {
    const next = enqueueTail.then(capture).catch(async (error: unknown) => { await recordFailure(error); throw error; });
    enqueueTail = next.then(() => {}, () => {});
    return next;
  }
  function enqueue(): Promise<string> {
    if (stopped) return Promise.reject(new QueueError('stopped', 'Backup queue is stopped. Start it before enqueueing.'));
    return acceptEnqueue();
  }
  /** Admit a whole request before writing jobs; retries never reread user files. */
  function enqueueArchives(prepared: readonly PreparedArchive[]): Promise<string[]> {
    if (stopped) return Promise.reject(new QueueError('stopped', 'Backup queue is stopped. Start it before enqueueing.'));
    const next = enqueueTail.then(async () => {
      const selectedAccount = account();
      if (!selectedAccount) throw new QueueError('no-account', 'Select a Google account before queueing an archive.');
      const key = (work: NonNullable<Job['work']>) => JSON.stringify([work.name, work.kind, work.project, work.digest]);
      const known = new Map<string, string>();
      let pending = 0;
      for (const id of await ids()) {
        try {
          const job = await readJob(id);
          if (job.account === selectedAccount && job.work) known.set(key(job.work), id);
          if (!job.receipt) pending++;
        } catch { pending++; }
      }
      const jobs: Job[] = [];
      const accepted = prepared.map(({ bytes, ...work }) => {
        const previous = known.get(key(work));
        if (previous) return previous;
        const id = randomUUID();
        jobs.push({ version: 1, id, account: selectedAccount, createdAt: new Date(now()).toISOString(),
          attempts: 0, nextAttemptAt: now(), archive: bytes.toString('base64'), work });
        known.set(key(work), id);
        return id;
      });
      if (jobs.length && pending + jobs.length > maxPending) throw new QueueError('queue-full', 'Pending backup limit reached; waiting for uploads to succeed.');
      for (const job of jobs) await atomic(jobPath(job.id), job);
      return accepted;
    }).catch(async (error: unknown) => { await recordFailure(error); throw error; });
    enqueueTail = next.then(() => {}, () => {});
    return next;
  }
  function matches(file: DriveFile, parentId: string, title: string, mimeType: string) {
    return file.id && file.title === title && file.mimeType === mimeType && !file.trashed
      && (file.parentId === undefined || file.parentId === parentId)
      && (file.owner === undefined || file.owner.toLowerCase() === account());
  }
  async function childFolder(title: string, parentId: string) {
    const query = `title = ${quote(title)} and parentId = ${quote(parentId)} and mimeType = ${quote(FOLDER_MIME_TYPE)} and owner = 'me' and trashed = false`;
    const found = result(await google.drive.find(query));
    if (found.length > 1) throw new QueueError('duplicate-folders', 'More than one matching folder exists inside the managed BellOx folder.');
    const file = found[0] ?? result(await google.drive.createFolder(title, parentId));
    if (!matches(file, parentId, title, FOLDER_MIME_TYPE)) throw new QueueError('invalid-remote', 'Google returned an unexpected backup folder.');
    return file.id;
  }
  async function uploadFolder(work?: Job['work']) {
    const managed = result(await ensureManagedFolder(options.gwscli, fileStore(join(home, 'google', 'drive-folder.json'))));
    const area = await childFolder(work ? 'archive' : 'backups', managed.folder.id);
    return work?.project ? childFolder(work.project, area) : area;
  }
  async function upload(job: Job): Promise<BackupReceipt> {
    if (job.account !== account()) throw new QueueError('wrong-account', 'Pending backup belongs to a different Google account.');
    const bytes = Buffer.from(job.archive!, 'base64');
    if (bytes.toString('base64') !== job.archive) throw new QueueError('invalid-state', 'Saved backup bytes are invalid.');
    if (job.work) {
      if (createHash('sha256').update(bytes).digest('hex') !== job.work.digest) throw new QueueError('invalid-state', 'Saved finished-work bytes do not match their digest.');
    } else {
      const checked = await verifySnapshot(bytes);
      if (checked.manifest.id !== job.id || checked.manifest.createdAt !== job.createdAt) throw new QueueError('invalid-state', 'Saved backup manifest does not match its queue entry.');
    }
    const folderId = await uploadFolder(job.work), title = job.work?.title ?? `bellox-${job.id}.json.gz`;
    const mimeType = job.work?.mimeType ?? MIME;
    const found = result(await google.drive.find(`title = ${quote(title)} and parentId = ${quote(folderId)} and owner = 'me' and trashed = false`));
    if (found.length > 1) throw new QueueError('duplicate-snapshots', 'More than one remote file matches this snapshot.');
    const temporary = join(directory, `${job.id}.${randomUUID()}.transfer`);
    try {
      let file = found[0];
      const owned = !file;
      if (file) {
        if (!matches(file, folderId, title, mimeType)) throw new QueueError('invalid-remote', 'Remote backup metadata does not match.');
        await writeFile(temporary, '', { flag: 'wx', mode: 0o600 });
        result(await google.drive.download(file.id, temporary));
        if (!(await readSafe(temporary)).equals(bytes)) throw new QueueError('invalid-remote', 'Remote snapshot bytes do not match the queued snapshot.');
      } else {
        await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
        file = result(await google.drive.upload(temporary, { title, parentId: folderId, contentMimeType: mimeType }));
        if (!matches(file, folderId, title, mimeType)) throw new QueueError('invalid-remote', 'Uploaded backup metadata does not match.');
      }
      return { snapshotId: job.id, fileId: file.id, folderId, createdAt: job.createdAt, at: now(), owned };
    } finally { await rm(temporary, { force: true }).catch(() => {}); }
  }
  async function retain() {
    if (now() < nextRetentionAt) return;
    nextRetentionAt = now() + retryMs;
    try {
      const owned: Job[] = [];
      for (const id of await ids(false)) {
        try {
          const job = await readJob(id);
          if (!job.work && job.account === account() && job.receipt?.owned && !job.receipt.trashed) owned.push(job);
        } catch { /* work() already reports malformed jobs */ }
      }
      if (owned.length <= keepLast) return;
      const folder = await findBackupFolder({ home, gwscli: options.gwscli });
      if (!folder) return;
      async function current(job: Job) {
        const receipt = job.receipt!;
        if (receipt.folderId !== folder!.id) return undefined;
        const found = await google.drive.get(receipt.fileId);
        if (!found.ok && found.error.kind === 'not-found') return undefined;
        const file = result(found);
        // Deletion needs complete metadata; name matching alone never grants ownership.
        return file.id === receipt.fileId && file.title === `bellox-${job.id}.json.gz` && file.mimeType === MIME
          && file.parentId === receipt.folderId && file.owner?.toLowerCase() === account() ? file : undefined;
      }
      async function retired(job: Job) {
        job.receipt!.trashed = true;
        await atomic(jobPath(job.id), job);
      }
      const live: Job[] = [];
      for (const job of owned) {
        const file = await current(job);
        if (file?.trashed) await retired(job);
        else if (file) live.push(job);
      }
      live.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id));
      for (const job of live.slice(keepLast)) {
        const file = await current(job); // Recheck immediately before the adapter mutation.
        if (!file) continue;
        if (!file.trashed) result(await google.drive.trash(file.id));
        await retired(job);
      }
    } catch (error) {
      await recordFailure(new QueueError('retention-failure', `Backup retention failed: ${error instanceof Error ? error.message : 'Could not remove old snapshots.'}`));
    }
  }
  /**
   * One uploader per home across processes. Undefined while another process
   * holds a fresh lock; that process uploads the due jobs it finds.
   */
  async function lockUploads(): Promise<(() => Promise<void>) | undefined> {
    const path = join(directory, 'upload.lock');
    const take = async () => {
      try { return await open(path, 'wx', 0o600); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined;
        throw error;
      }
    };
    let handle = await take();
    if (!handle) {
      try { if (Date.now() - (await lstat(path)).mtimeMs <= LOCK_STALE_MS) return undefined; } catch (error) { if (!missing(error)) throw error; }
      await rm(path, { force: true });
      handle = await take();
      if (!handle) return undefined;
    }
    const held = handle;
    const refresh = setInterval(() => { const at = new Date(); void utimes(path, at, at).catch(() => {}); }, LOCK_REFRESH_MS);
    refresh.unref();
    return async () => {
      clearInterval(refresh);
      await held.close().catch(() => {});
      await rm(path, { force: true });
    };
  }
  async function work() {
    await initialize();
    const release = await lockUploads();
    if (!release) return;
    try { await uploadDue(); } finally { await release(); }
  }
  async function uploadDue() {
    for (const id of await ids()) {
      let job: Job;
      try { job = await readJob(id); } catch (error) { await recordFailure(error, id); continue; }
      if (job.receipt) continue;
      if (job.account !== account()) {
        await recordFailure(new QueueError('wrong-account', 'Pending backup belongs to a different Google account.'), id);
        continue;
      }
      if (job.nextAttemptAt > now()) continue;
      try {
        const receipt = await upload(job);
        await atomic(jobPath(id), { ...job, archive: undefined, receipt });
        nextRetentionAt = 0;
      } catch (error) {
        job.attempts += 1;
        job.nextAttemptAt = now() + Math.min(maxRetryMs, retryMs * 2 ** Math.min(job.attempts - 1, 30));
        job.failure = failure(error, id);
        await atomic(jobPath(id), job);
        await recordFailure(error, id);
      }
    }
    await retain();
  }
  /** One queued snapshot: uploaded, or still pending with the failure of its last attempt. */
  async function snapshot(id: string): Promise<{ uploaded: boolean; receipt?: BackupReceipt; failure?: BackupFailure }> {
    if (!ID.test(id)) throw new QueueError('invalid-state', 'Unknown backup snapshot ID.');
    const job = await readJob(id);
    return job.receipt ? { uploaded: true, receipt: job.receipt } : { uploaded: false, ...(job.failure ? { failure: job.failure } : {}) };
  }
  function runOnce(): Promise<void> {
    if (stopped) return active ?? Promise.resolve();
    if (!active) active = work().catch((error: unknown) => recordFailure(error)).finally(() => { active = undefined; });
    return active;
  }
  function schedule() {
    if (!running || timer) return;
    timer = setTimeout(() => { timer = undefined; void runOnce().finally(schedule); }, pollMs);
    timer.unref();
  }
  function captureRequested(): void {
    capturing = acceptEnqueue().then(() => {}, () => {}).finally(() => {
      capturing = undefined;
      if (requestedAgain) { requestedAgain = false; captureRequested(); }
    });
  }
  function request(): void {
    if (stopped) return;
    if (capturing) { requestedAgain = true; return; }
    captureRequested();
  }
  function stop(): Promise<void> {
    stopped = true;
    running = false;
    if (timer) clearTimeout(timer);
    timer = undefined;
    stopping ??= (async () => {
      // A notification accepted during capture can append one more capture.
      // Drain until that chain and any upload/failure bookkeeping have settled.
      for (;;) {
        const tail = enqueueTail;
        await Promise.all([tail, capturing, active]);
        if (tail === enqueueTail && !capturing && !active) return;
      }
    })().finally(() => { stopping = undefined; });
    return stopping;
  }
  async function status() {
    const status: { pending: number; lastSuccess?: BackupReceipt; lastFailure?: BackupFailure } = { pending: 0 };
    let jobs: string[];
    try { jobs = await ids(false); } catch (error) {
      return { ...status, lastFailure: volatileFailure ?? (missing(error) ? undefined : failure(error)) };
    }
    try {
      const saved = JSON.parse((await readSafe(join(directory, 'failure.json'), 16_384)).toString('utf8')) as BackupFailure;
      if (typeof saved.kind === 'string' && typeof saved.message === 'string' && Number.isFinite(saved.at)) status.lastFailure = saved;
    } catch (error) { if (!missing(error)) status.lastFailure = failure(error); }
    for (const id of jobs) {
      try {
        const job = await readJob(id);
        if (!job.receipt) status.pending++;
        else if (!status.lastSuccess || job.receipt.at >= status.lastSuccess.at) status.lastSuccess = job.receipt;
        if (job.failure && (!status.lastFailure || job.failure.at > status.lastFailure.at)) status.lastFailure = job.failure;
      } catch (error) { status.pending++; status.lastFailure = failure(error, id); }
    }
    if (volatileFailure && (!status.lastFailure || volatileFailure.at >= status.lastFailure.at)) status.lastFailure = volatileFailure;
    return status;
  }
  return { enqueue, enqueueArchives, request, runOnce, snapshot, status, stop,
    start() {
      if (stopping) throw new QueueError('stopping', 'Wait for backup shutdown before restarting.');
      stopped = false; running = true; schedule();
    },
  };
}
