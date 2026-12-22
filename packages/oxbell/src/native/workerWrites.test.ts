import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeSession } from './store.js';
import { setWorkerWrites, workerWriteContext, snapshotWorkerFiles, applyWorkerProposal, writeFilesSchema } from './workerWrites.js';
import { startCodexWorker, startClaudeWorker, reviseCodexWorker, reviseClaudeWorker } from './happyherdWorker.js';
const engine = vi.hoisted(() => ({ run: vi.fn(), resume: vi.fn() }));
// Worker fixtures use deterministic capacity. Resource tests exercise the host thresholds.
vi.mock('./resource.js', () => ({ guardNativeLaunch: vi.fn(async () => undefined) }));
vi.mock('./codex.js', () => ({ runCodexWorker: engine.run, resumeCodexWorker: engine.resume }));
vi.mock('./claude.js', () => ({ runClaudeWorker: engine.run, resumeClaudeWorker: engine.resume }));
vi.mock('../google/hub.js', () => ({ readHub: async () => ({ id: 'fixture-hub', account: 'owner@example.test', filled: true }) }));
vi.mock('../google/ownerIdentity.js', () => ({ readOwnerIdentity: async () => ({ user: 'users/123', account: 'owner@example.test' }) }));
let root: string, home: string, cwd: string;
const threadId = '00000000-0000-0000-0000-000000000003';
const pm = () => ({ schemaVersion: 1 as const, role: 'pm' as const, projectId: 'project', path: cwd,
  threadId: '00000000-0000-0000-0000-000000000001', provider: 'codex' as const, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
const input = () => ({ home, projectId: 'project', taskId: 'task', brief: 'Change the selected file.', writeFiles: ['note.txt'], writeContext: () => workerWriteContext(home) });
const proposal = (content: string, path = 'note.txt') => JSON.stringify({ summary: 'Updated selected file.', changes: [{ path, content }] });
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'oxbell-write-test-')); home = join(root, 'state'); cwd = join(root, 'workspace');
  await mkdir(home); await mkdir(cwd); await writeFile(join(cwd, 'note.txt'), 'before');
  await writeSession(home, pm());
  await writeSession(home, { ...pm(), role: 'oldblue', projectId: null, path: home, threadId: '00000000-0000-0000-0000-000000000002' });
  engine.run.mockReset().mockResolvedValue({ threadId, text: proposal('after') });
  engine.resume.mockReset().mockResolvedValue({ threadId, text: proposal('revised') });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
describe('opt-in scoped worker proposals', () => {
  it.each(['codex', 'claude'])('applies %s proposals and resumes the original worker without replay', async via => {
    await setWorkerWrites(home, 'project', true);
    const start = via === 'claude' ? startClaudeWorker : startCodexWorker;
    const revise = via === 'claude' ? reviseClaudeWorker : reviseCodexWorker;
    expect(await start(input())).toMatchObject({ status: 'ready' });
    expect(await readFile(join(cwd, 'note.txt'), 'utf8')).toBe('after');
    expect(engine.run.mock.calls[0][0].prompt).toContain('Original file snapshots:');
    await start(input()); expect(engine.run).toHaveBeenCalledTimes(1);
    const correction = { home, projectId: 'project', taskId: 'task', brief: 'Correct wording', revisionId: 'r1', writeContext: () => workerWriteContext(home) };
    await revise(correction); await revise(correction);
    expect(engine.resume).toHaveBeenCalledTimes(1);
    expect(engine.resume.mock.calls[0][0].threadId).toBe(threadId);
    expect(await readFile(join(cwd, 'note.txt'), 'utf8')).toBe('revised');
  });
  it('requires explicit grant and authenticated handoff before starting', async () => {
    await expect(startCodexWorker(input())).rejects.toMatchObject({ code: 'write-denied' });
    await setWorkerWrites(home, 'project', true);
    await expect(startCodexWorker({ ...input(), writeContext: undefined })).rejects.toMatchObject({ code: 'write-denied' });
    await expect(startCodexWorker({ ...input(), writeContext: async () => ({ hubId: 'fixture-hub', account: 'guest@example.test', user: 'users/124' }) })).rejects.toMatchObject({ code: 'write-denied' });
    expect(engine.run).not.toHaveBeenCalled();
  });
  it('never upgrades an existing readonly task or archive task', async () => {
    engine.run.mockResolvedValue({ threadId, text: 'Read-only result' });
    await startCodexWorker({ ...input(), writeFiles: undefined });
    await setWorkerWrites(home, 'project', true);
    await expect(startCodexWorker(input())).rejects.toMatchObject({ code: 'worker-mismatch' });
    await expect(startCodexWorker({ ...input(), taskId: 'archive', archiveFieldsOnly: true })).rejects.toMatchObject({ code: 'write-denied' });
  });
  it('rechecks revocation after execution and never replays the uncertain apply', async () => {
    await setWorkerWrites(home, 'project', true);
    engine.run.mockImplementation(async () => { await setWorkerWrites(home, 'project', false); return { threadId, text: proposal('after') }; });
    await expect(startCodexWorker(input())).rejects.toMatchObject({ code: 'create-uncertain' });
    expect(await readFile(join(cwd, 'note.txt'), 'utf8')).toBe('before');
    await setWorkerWrites(home, 'project', true);
    await expect(startCodexWorker(input())).rejects.toMatchObject({ code: 'create-uncertain' });
    expect(engine.run).toHaveBeenCalledTimes(1);
  });
  it('rejects output outside selection and symlink traversal', async () => {
    await setWorkerWrites(home, 'project', true);
    engine.run.mockResolvedValue({ threadId, text: proposal('escape', '../outside') });
    await expect(startCodexWorker(input())).rejects.toMatchObject({ code: 'create-uncertain' });
    expect(await readFile(join(cwd, 'note.txt'), 'utf8')).toBe('before');
    await symlink(root, join(cwd, 'linked'));
    await expect(snapshotWorkerFiles(cwd, ['linked/escape.txt'])).rejects.toMatchObject({ code: 'write-denied' });
    await symlink(join(cwd, 'note.txt'), join(cwd, 'link.txt'));
    await expect(snapshotWorkerFiles(cwd, ['link.txt'])).rejects.toMatchObject({ code: 'write-denied' });
    await link(join(cwd, 'note.txt'), join(cwd, 'hard.txt'));
    await expect(snapshotWorkerFiles(cwd, ['hard.txt'])).rejects.toMatchObject({ code: 'write-denied' });
    for (const path of ['/tmp/escape', '../escape', '.git/config', 'dir/../escape', 'dir\\escape']) expect(writeFilesSchema.safeParse([path]).success).toBe(false);
  });
  it('checks preconditions before any mutation and creates selected new files', async () => {
    await setWorkerWrites(home, 'project', true);
    const snapshot = await snapshotWorkerFiles(cwd, ['note.txt', 'new.txt']);
    await writeFile(join(cwd, 'note.txt'), 'other writer');
    const args = { home, pm: pm(), snapshot, raw: proposal('after'), journal: vi.fn(), authorize: () => workerWriteContext(home) };
    await expect(applyWorkerProposal(args)).rejects.toMatchObject({ code: 'write-conflict' });
    expect(args.journal).not.toHaveBeenCalled();
    await applyWorkerProposal({ ...args, raw: proposal('new content', 'new.txt') });
    expect(await readFile(join(cwd, 'new.txt'), 'utf8')).toBe('new content');
  });
  it('waits for the journal and refuses changed content before commit', async () => {
    await setWorkerWrites(home, 'project', true);
    const snapshot = await snapshotWorkerFiles(cwd, ['note.txt']);
    const journal = vi.fn(async () => {
      expect(await readFile(join(cwd, 'note.txt'), 'utf8')).toBe('before');
      await writeFile(join(cwd, 'note.txt'), 'concurrent edit');
    });
    await expect(applyWorkerProposal({ home, pm: pm(), snapshot, raw: proposal('after'), journal,
      authorize: () => workerWriteContext(home) })).rejects.toMatchObject({ code: 'write-conflict' });
    expect(journal).toHaveBeenCalledTimes(1);
    expect(await readFile(join(cwd, 'note.txt'), 'utf8')).toBe('concurrent edit');
  });
  it('performs no writes if the journal fails', async () => {
    await setWorkerWrites(home, 'project', true);
    const snapshot = await snapshotWorkerFiles(cwd, ['note.txt']);
    await expect(applyWorkerProposal({ home, pm: pm(), snapshot, raw: proposal('after'),
      journal: async () => { throw new Error('fixture journal failure'); },
      authorize: () => workerWriteContext(home) })).rejects.toMatchObject({ code: 'write-journal-failed' });
    expect(await readFile(join(cwd, 'note.txt'), 'utf8')).toBe('before');
  });

});
