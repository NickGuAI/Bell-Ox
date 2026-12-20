import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createBackupQueue } from '../../dist/backup/queue.js';
import { startBackupWorker } from '../../dist/backup/worker.js';
import { fakeDrive } from './testing/fake-drive.mjs';

async function home(t) {
  const root = await mkdtemp(join(tmpdir(), 'bellox-worker-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'artifacts'));
  await writeFile(join(root, 'artifacts', 'artifacts.json'), '{"version":1,"artifacts":[]}\n');
  return root;
}

test('without a saved Google account the worker makes no adapter and creates nothing', async (t) => {
  const dir = await home(t);
  const accounts = [];
  const worker = startBackupWorker({ home: dir, gwscliFor: (account) => { accounts.push(account); throw new Error('no adapter expected'); } });
  await worker.runOnce();
  await worker.stop();
  assert.deepEqual(accounts, []);
  assert.deepEqual(await readdir(dir), ['artifacts']);
});

test('on its timer the worker uploads queued snapshots as the saved account, and stop ends it', async (t) => {
  const dir = await home(t);
  const drive = fakeDrive();
  // A snapshot queued while Drive was out of reach, and the selection that setup saves.
  const queue = createBackupQueue({ home: dir, gwscli: drive.gwscli });
  const snapshotId = await queue.enqueue();
  await queue.stop();
  const folder = drive.add('BellOx', 'root');
  await mkdir(join(dir, 'google'), { recursive: true });
  await writeFile(join(dir, 'google', 'drive-folder.json'), JSON.stringify({ account: 'owner@example.com', id: folder.id, name: 'BellOx' }));

  const accounts = [];
  const worker = startBackupWorker({ home: dir, intervalMs: 5, gwscliFor: (account) => { accounts.push(account); return drive.gwscli; } });
  t.after(() => worker.stop());
  for (let attempt = 0; attempt < 400 && drive.uploads === 0; attempt++) await delay(5);
  await worker.stop();
  assert.equal(drive.uploads, 1);
  assert.ok(accounts.length > 0 && accounts.every((account) => account === 'owner@example.com'), accounts.join());
  const calls = drive.calls.length;
  await delay(30);
  assert.equal(drive.calls.length, calls, 'no pass runs after stop');

  const status = await createBackupQueue({ home: dir, gwscli: drive.gwscli }).status();
  assert.equal(status.pending, 0);
  assert.equal(status.lastSuccess.snapshotId, snapshotId);
});
