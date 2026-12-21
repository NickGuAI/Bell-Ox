import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { link, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withNativeLock } from './lock.js';
import { sessionPath, withSessionLock } from './store.js';
import { withDeliveryStore } from './deliveryStore.js';

// Deliberately uses actual local files + the finite Python flock helper, with
// no providers/accounts. This source has not been run (owner deferred testing).
describe.skipIf(!['linux', 'darwin'].includes(process.platform))('native lock ownership', () => {
  let home: string, file: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'bellox-lock-'));
    file = join(home, 'operation.lock');
  });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  async function ownerRecord() {
    return withNativeLock(file, {}, async () => JSON.parse(await readFile(file, 'utf8')));
  }
  async function exitedPid() {
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    await once(child, 'close');
    return child.pid!;
  }

  it('keeps one owner and a permanent guard inode across normal acquisitions', async () => {
    let guardInode: number | undefined;
    await withNativeLock(file, {}, async () => {
      const before = await readFile(file, 'utf8');
      guardInode = (await lstat(`${file}.guard`)).ino;
      const action = vi.fn();
      await expect(withNativeLock(file, {}, action)).rejects.toMatchObject({ code: 'busy' });
      expect(action).not.toHaveBeenCalled();
      expect(await readFile(file, 'utf8')).toBe(before);
    });
    await expect(lstat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await withNativeLock(file, {}, async () => {
      expect((await lstat(`${file}.guard`)).ino).toBe(guardInode);
    });
  });

  it('does not reclaim an alive owner even if its kernel guard is no longer held', async () => {
    const record = await ownerRecord();
    await writeFile(file, JSON.stringify(record), { mode: 0o600 });
    const action = vi.fn();
    await expect(withNativeLock(file, {}, action)).rejects.toMatchObject({ code: 'busy' });
    expect(action).not.toHaveBeenCalled();
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(record);
  });

  it.each(['boot', 'birth'])('reclaims a proven obsolete %s identity without relying on age', async field => {
    const record = await ownerRecord();
    record[field] = `obsolete-${record[field]}`;
    await writeFile(file, JSON.stringify(record), { mode: 0o600 });
    await expect(withNativeLock(file, {}, async () => 'entered')).resolves.toBe('entered');
  });

  it('keeps a foreign-host owner and malformed files untouched', async () => {
    const record = await ownerRecord();
    for (const contents of [JSON.stringify({ ...record, host: 'another-host' }), '', '{', 'stale', '{"pid":0}']) {
      await writeFile(file, contents, { mode: 0o600 });
      const action = vi.fn();
      await expect(withNativeLock(file, {}, action)).rejects.toMatchObject({ code: 'busy' });
      expect(action).not.toHaveBeenCalled();
      expect(await readFile(file, 'utf8')).toBe(contents);
    }
  });

  it('reclaims legacy same-host files only when the PID is definitely absent', async () => {
    const pid = await exitedPid();
    for (const record of [{ pid }, { pid, at: new Date().toISOString() }, { pid, startedAt: new Date().toISOString() }]) {
      await writeFile(file, JSON.stringify(record), { mode: 0o600 });
      await expect(withNativeLock(file, {}, async () => 1)).resolves.toBe(1);
    }
    await writeFile(file, JSON.stringify({ pid: process.pid }), { mode: 0o600 });
    await expect(withNativeLock(file, {}, async () => 1)).rejects.toMatchObject({ code: 'busy' });
  });

  it.each(['symlink', 'hardlink'])('refuses a %s owner without touching its target', async kind => {
    const target = join(home, 'target');
    await writeFile(target, JSON.stringify({ pid: await exitedPid() }), { mode: 0o600 });
    const original = await readFile(target, 'utf8');
    await (kind === 'symlink' ? symlink(target, file) : link(target, file));
    await expect(withNativeLock(file, {}, async () => 1)).rejects.toBeDefined();
    expect(await readFile(target, 'utf8')).toBe(original);
  });

  it('releases on an ordinary exception and retains the original error', async () => {
    const error = new Error('action failed');
    await expect(withNativeLock(file, {}, async () => { throw error; })).rejects.toBe(error);
    await expect(withNativeLock(file, {}, async () => 1)).resolves.toBe(1);
  });

  it('moves a dead session lock to durable uncertainty and never calls a replacement turn', async () => {
    await mkdir(join(home, 'native'), { mode: 0o700 });
    const lock = `${sessionPath(home, 'sample')}.lock`;
    const original = JSON.stringify({ pid: await exitedPid(), startedAt: new Date().toISOString() });
    await writeFile(lock, original, { mode: 0o600 });
    const action = vi.fn();
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(withSessionLock(home, 'sample', action)).rejects.toMatchObject({ code: 'session-interrupted' });
      expect(await readFile(`${lock}.interrupted`, 'utf8')).toBe(original);
      await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(action).not.toHaveBeenCalled();
  });

  it('recovers the watch lock without resetting a pending reply or any stored receipt', async () => {
    const state = { version: 1 as const, hubId: 'hub', account: 'owner@example.com', routes: [], requests: [{
      id: 'd571ff1a-93fb-42b1-ab15-a546d30be6f2', commentId: 'comment', postId: 'post', tabId: 'tab',
      content: 'request', threadId: 'thread', pending: 'reply', reply: 'already attempted',
    }] };
    await withDeliveryStore(home, store => store.save(state));
    const path = join(home, 'native', 'docs-watch.json');
    const before = await readFile(path, 'utf8');
    await writeFile(join(home, 'native', 'docs-watch.lock'), JSON.stringify({ pid: await exitedPid() }), { mode: 0o600 });
    await withDeliveryStore(home, async store => {
      expect(await store.read(state.hubId, state.account)).toEqual(state);
      await expect(withDeliveryStore(home, async () => {})).rejects.toMatchObject({ code: 'watch-busy' });
    });
    expect(await readFile(path, 'utf8')).toBe(before);
  });
});
