import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmod, link, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSession, sessionPath, withSessionLock, writeSession, type NativeSession } from './store.js';

let root: string, home: string;
let session: NativeSession;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bellox-memory-store-'));
  home = join(root, 'home');
  const at = '2026-01-01T00:00:00.000Z';
  session = { schemaVersion: 1, role: 'pm', projectId: 'example', path: root, threadId: 'fixture-thread', createdAt: at, updatedAt: at };
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('native session storage (owner deferred execution)', () => {
  it.each(['codex', 'claude'] as const)('persists and binds %s to its native record', async provider => {
    await writeSession(home, { ...session, provider });
    expect(await readSession(home, 'example')).toEqual({ ...session, provider });
    await expect(writeSession(home, { ...session, provider: provider === 'codex' ? 'claude' : 'codex' }))
      .rejects.toMatchObject({ code: 'provider-mismatch' });
    expect((await readSession(home, 'example'))?.provider).toBe(provider);
  });

  it('keeps old records readable and binds their next write to Codex', async () => {
    await mkdir(join(home, 'native'), { recursive: true });
    await writeFile(sessionPath(home, 'example'), JSON.stringify(session));
    expect(await readSession(home, 'example')).toEqual(session);
    await expect(writeSession(home, { ...session, provider: 'claude' })).rejects.toMatchObject({ code: 'provider-mismatch' });
    await writeSession(home, session);
    expect((await readSession(home, 'example'))?.provider).toBe('codex');
  });

  it.each([null, '', 'other', 1, {}])('refuses invalid provider metadata (%j)', async provider => {
    await mkdir(join(home, 'native'), { recursive: true });
    await writeFile(sessionPath(home, 'example'), JSON.stringify({ ...session, provider }));
    await expect(readSession(home, 'example')).rejects.toMatchObject({ code: 'invalid-record' });
    await expect(writeSession(home, { ...session, provider } as NativeSession)).rejects.toMatchObject({ code: 'invalid-record' });
  });

  it('refuses cross-project records and extra raw prompt fields', async () => {
    await mkdir(join(home, 'native'), { recursive: true });
    await writeFile(sessionPath(home, 'example'), JSON.stringify({ ...session, projectId: 'other' }));
    await expect(readSession(home, 'example')).rejects.toMatchObject({ code: 'invalid-record' });
    await expect(writeSession(home, { ...session, prompt: 'Do not persist this turn' } as NativeSession))
      .rejects.toMatchObject({ code: 'invalid-record' });
  });

  it.each(['symlink', 'hardlink'])('refuses %s records and locks without changing the target', async kind => {
    await mkdir(join(home, 'native'), { recursive: true });
    const target = join(root, 'unrelated');
    await writeFile(target, JSON.stringify(session), { mode: 0o644 });
    // Creation modes are filtered by umask; exercise an actually public target.
    await chmod(target, 0o644);
    const attach = kind === 'symlink' ? symlink : link;
    await attach(target, sessionPath(home, 'example'));
    await expect(readSession(home, 'example')).rejects.toMatchObject({ code: 'unsafe-path' });
    await expect(writeSession(home, session)).rejects.toMatchObject({ code: 'unsafe-path' });
    await attach(target, `${sessionPath(home, 'example')}.lock`);
    await expect(withSessionLock(home, 'example', async () => {})).rejects.toMatchObject({ code: 'unsafe-path' });
    expect(await readFile(target, 'utf8')).toBe(JSON.stringify(session));
    expect((await stat(target)).mode & 0o777).toBe(0o644);
  });

  it('refuses a linked home or native directory', async () => {
    const target = join(root, 'target');
    await mkdir(target);
    await symlink(target, home);
    await expect(writeSession(home, session)).rejects.toMatchObject({ code: 'unsafe-path' });
    await rm(home);
    await mkdir(home);
    await symlink(target, join(home, 'native'));
    await expect(readSession(home, 'example')).rejects.toMatchObject({ code: 'unsafe-path' });
    await expect(writeSession(home, session)).rejects.toMatchObject({ code: 'unsafe-path' });
  });

  it('restricts owned records while leaving home and unrelated permissions alone', async () => {
    await mkdir(home, { mode: 0o755 });
    await chmod(home, 0o755);
    const unrelated = join(home, 'unrelated');
    await writeFile(unrelated, 'keep', { mode: 0o644 });
    await chmod(unrelated, 0o644);
    await writeSession(home, session);
    const file = sessionPath(home, 'example');
    await chmod(file, 0o644);
    await readSession(home, 'example');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(home, 'native'))).mode & 0o777).toBe(0o700);
    expect((await stat(home)).mode & 0o777).toBe(0o755);
    expect((await stat(unrelated)).mode & 0o777).toBe(0o644);
  });
});
