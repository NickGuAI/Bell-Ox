import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  projectManagerPath, readProjectManager, readProjectManagers,
  withProjectManagerLock, writeProjectManager, type ProjectManagerRecord,
} from './records';

describe('project manager shared records', () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'bellox-pm-records-')); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  const complete = (home: string, id = 'project-example'): Extract<ProjectManagerRecord, { status: 'active' }> => ({
    schemaVersion: 1, id, projectId: id, projectName: 'Example Project',
    sessionId: 'session-example', provider: 'codex', path: home, memoryRoleId: id,
    hubAccount: 'fixture@example.test', hubDocumentId: 'document-example', hubTabId: 'tab-example', hubTabUrl: 'https://example.com/hub#tab-example',
    status: 'active', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  });

  it('treats a missing roster and record as empty without creating files', async () => {
    expect(await readProjectManagers(home)).toEqual([]);
    expect(await readProjectManager(home, 'project-example')).toBeUndefined();
    expect(await readdir(home)).toEqual([]);
  });

  it('round-trips records and gives the watcher only active managers in ID order', async () => {
    const activeA = complete(home, 'project-a');
    const activeZ = complete(home, 'project-z');
    await writeProjectManager(home, activeZ);
    await writeProjectManager(home, { ...complete(home, 'project-removed'), status: 'removed' });
    await writeProjectManager(home, { ...complete(home, 'project-removing'), status: 'removing' });
    await writeProjectManager(home, { ...complete(home, 'project-creating'), status: 'creating', sessionId: null,
      hubAccount: null, hubDocumentId: null, hubTabId: null, hubTabUrl: null });
    await writeProjectManager(home, activeA);
    expect(await readProjectManagers(home)).toEqual([activeA, activeZ]);
    expect((await readProjectManager(home, 'project-creating'))?.sessionId).toBeNull();
    expect((await readdir(join(home, 'pm'))).every((name) => name.endsWith('.json'))).toBe(true);
  });

  it('retains the removed record and leaves its memory byte-for-byte intact', async () => {
    const memory = join(home, 'commanders', 'project-example', 'agentcontext', 'memory');
    await mkdir(memory, { recursive: true });
    const file = join(memory, '1-working-memory.md');
    await writeFile(file, 'Keep this memory.\n');
    await writeProjectManager(home, complete(home));
    await writeProjectManager(home, { ...complete(home), status: 'removed' });
    expect(await readProjectManagers(home)).toEqual([]);
    expect((await readProjectManager(home, 'project-example'))?.status).toBe('removed');
    expect(await readFile(file, 'utf8')).toBe('Keep this memory.\n');
  });

  it('preserves an interrupted session before its tab has been created', async () => {
    const partial: ProjectManagerRecord = { ...complete(home), status: 'creating', hubTabId: null, hubTabUrl: null };
    await writeProjectManager(home, partial);
    expect(await readProjectManager(home, partial.id)).toEqual(partial);
    expect(await readProjectManagers(home)).toEqual([]);
  });

  it('retains removal of an incomplete creation without inventing a session or tab', async () => {
    const partial: ProjectManagerRecord = { ...complete(home), status: 'removing', sessionId: null,
      hubAccount: null, hubDocumentId: null, hubTabId: null, hubTabUrl: null };
    await writeProjectManager(home, partial);
    await writeProjectManager(home, { ...partial, status: 'removed' });
    expect((await readProjectManager(home, partial.id))?.status).toBe('removed');
    expect(await readProjectManagers(home)).toEqual([]);
  });

  it.each(['../outside', '/outside', 'oldblue', '', 'project/child'])('rejects unsafe or reserved IDs: %s', async (id) => {
    expect(() => projectManagerPath(home, id)).toThrow(/Project ID/);
    await expect(readProjectManager(home, id)).rejects.toThrow(/Project ID/);
    await expect(withProjectManagerLock(home, id, async () => undefined)).rejects.toThrow(/Project ID/);
  });

  it.each([
    { projectId: 'another-project' }, { memoryRoleId: 'oldblue' }, { status: 'unknown' },
    { sessionId: null }, { path: 'relative/path' }, { updatedAt: 'not a time' }, { hubTabUrl: '' },
  ])('rejects incomplete or mismatched records before replacing the valid record: %j', async (change) => {
    const valid = complete(home);
    await writeProjectManager(home, valid);
    await expect(writeProjectManager(home, { ...valid, ...change } as ProjectManagerRecord)).rejects.toThrow(/not a valid/);
    expect(await readProjectManager(home, valid.id)).toEqual(valid);
  });

  it('fails loudly on damaged JSON without hiding or replacing the record', async () => {
    await mkdir(join(home, 'pm'));
    const file = projectManagerPath(home, 'project-example');
    await writeFile(file, '{broken');
    await expect(readProjectManagers(home)).rejects.toThrow(/not valid JSON/);
    expect(await readFile(file, 'utf8')).toBe('{broken');
  });

  it('refuses a symlinked records folder without reading or writing its target', async () => {
    const target = join(home, 'outside');
    await mkdir(target);
    await writeFile(join(target, 'project-example.json'), JSON.stringify(complete(home)));
    await symlink(target, join(home, 'pm'), 'junction');
    await expect(readProjectManagers(home)).rejects.toThrow(/is a link/);
    await expect(writeProjectManager(home, complete(home))).rejects.toThrow(/is a link/);
    await expect(withProjectManagerLock(home, 'project-example', async () => undefined)).rejects.toThrow(/is a link/);
    expect(await readdir(target)).toEqual(['project-example.json']);
  });

  it('refuses a second command while locked and releases the lock when the first finishes', async () => {
    await withProjectManagerLock(home, 'project-example', async () => {
      await expect(withProjectManagerLock(home, 'project-example', async () => 'second')).rejects.toThrow(/locked/);
      await writeProjectManager(home, complete(home));
    });
    expect(await withProjectManagerLock(home, 'project-example', async () => 'next')).toBe('next');
    expect(await readdir(join(home, 'pm'))).toEqual(['project-example.json']);
  });

  it('releases its own lock when the operation fails, and does not reclaim an abandoned lock', async () => {
    await expect(withProjectManagerLock(home, 'project-example', async () => { throw new Error('operation failed'); }))
      .rejects.toThrow('operation failed');
    expect(await readdir(join(home, 'pm'))).toEqual([]);
    const lock = `${projectManagerPath(home, 'project-example')}.lock`;
    await writeFile(lock, 'already owned');
    await expect(withProjectManagerLock(home, 'project-example', async () => undefined)).rejects.toThrow(/locked/);
    expect(await readFile(lock, 'utf8')).toBe('already owned');
  });
});
