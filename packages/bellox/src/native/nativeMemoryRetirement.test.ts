import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_LOAD_LIMIT_BYTES } from '../memory/roles.js';
import { ensureNativeRoleMemory, loadNativeRoleMemory } from './roleMemory.js';
import { withSessionLock, writeSession, type NativeSession } from './store.js';
import * as files from './nativeMemoryFiles.js';

vi.mock('./memoryBackup.js', () => ({ queueNativeMemoryBackup: vi.fn(async () => ({ state: 'skipped', reason: 'setup-required' })) }));
let home: string, session: NativeSession;
const key = 'a'.repeat(64);
const entry = `- 2026-01-01T00:00:00.000Z — Project \`example\`: worker result delivered to the original thread. <!-- activity:${key} -->`;
const block = `<!-- bellox:project-activity:v1 -->\n## Project activity (managed by BellOx)\n${entry}\n<!-- /bellox:project-activity:v1 -->`;
const oldWorking = 'After a completed step, record the current goal, accepted decisions, result references, unresolved blockers and the next action. Do not infer completion from a plan or a worker summary.';
const oldLongTerm = 'Keep verified decisions and their reasons here, with dated evidence references. Keep temporary progress and blockers in working memory; observations remain on demand.';
const oldRole = 'Keep curated project facts, decisions and handoffs in the working and long-term Markdown files.';
const retired = () => join(home, 'native', 'retired-activity');
const retirementReceipts = () => join(home, 'native', 'retired-memory');
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bellox-retirement-test-'));
  const at = '2026-01-01T00:00:00.000Z';
  session = { schemaVersion: 1, role: 'pm', projectId: 'example', path: home,
    threadId: 'fixture-thread', createdAt: at, updatedAt: at };
  await writeSession(home, session);
});
afterEach(async () => { vi.restoreAllMocks(); await rm(home, { recursive: true, force: true }); });
const enter = () => withSessionLock(home, 'example', async () => 'ordinary action', { retireMemory: true });
async function outcomeReceipt(value: string) {
  await mkdir(join(home, 'native', 'outcomes'), { recursive: true });
  await writeFile(join(home, 'native', 'outcomes', `${key}.json`), value);
}

describe('one-time native memory retirement (execution deferred)', () => {
  it.each(['missing', 'pending', 'completed'])('preserves exact activity before removing it at the lock boundary (%s receipt)', async receiptState => {
    const paths = await ensureNativeRoleMemory(home, session);
    const original = `${oldWorking}\nUser rule.\n${block}\nUser pointer.\n`;
    await writeFile(paths.working, original);
    if (receiptState !== 'missing') await outcomeReceipt(JSON.stringify({ version: 1, worker: true,
      projectCreated: false, completed: receiptState === 'completed' }));
    expect((await loadNativeRoleMemory(home, session)).context).not.toContain(block);
    expect(await readFile(paths.working, 'utf8')).toBe(original); // Loading alone never retires.
    // A controller that snapshots before locking must compare those same bytes.
    await withSessionLock(home, 'example', async () => {
      expect(await readFile(paths.working, 'utf8')).toBe(original);
      await expect(stat(retired())).rejects.toMatchObject({ code: 'ENOENT' });
    });
    await expect(enter()).resolves.toBe('ordinary action');
    expect(await readFile(paths.working, 'utf8')).toBe(`${oldWorking}\nUser rule.\n\nUser pointer.\n`);
    const names = await readdir(retired());
    expect(names).toEqual([`${paths.id}.md`]);
    const preservedPath = join(retired(), names[0]!);
    const preserved = await readFile(preservedPath, 'utf8');
    expect(preserved).toBe(block);
    expect(preserved.endsWith('\n')).toBe(false);
    const receipts = await readdir(retirementReceipts());
    const metadata = JSON.parse(await readFile(join(retirementReceipts(), receipts[0]!), 'utf8'));
    expect(metadata).toMatchObject({ roleId: paths.id, source: 'working',
      sourceHash: hash(original), activityHash: hash(block), defaults: [], completed: true });
    expect(metadata.activity).toBeUndefined();
    expect(metadata.owner).toBe(hash(JSON.stringify([paths.id, 'example', 'codex', 'fixture-thread', home])));
    expect((await stat(preservedPath)).mode & 0o777).toBe(0o600);
    expect((await stat(retired())).mode & 0o777).toBe(0o700);
    await enter();
    expect(await readFile(preservedPath, 'utf8')).toBe(preserved);
    expect(await readFile(paths.working, 'utf8')).toBe(`${oldWorking}\nUser rule.\n\nUser pointer.\n`);
    // A completed retirement does not remove text subsequently put back by a user.
    await writeFile(paths.working, original);
    await enter();
    expect(await readFile(paths.working, 'utf8')).toBe(original);
  });

  it('retires coordinator activity only under its own lock and leaves the PM untouched', async () => {
    const coordinator: NativeSession = { ...session, role: 'oldblue', projectId: null, threadId: 'fixture-coordinator' };
    await writeSession(home, coordinator);
    const paths = await ensureNativeRoleMemory(home, coordinator);
    const pmPaths = await ensureNativeRoleMemory(home, session);
    const created = block.replace(': worker result', ': project created; worker result');
    await writeFile(paths.working, created);
    await writeFile(pmPaths.working, block);
    await withSessionLock(home, undefined, async () => {}, { retireMemory: true });
    expect(await readFile(paths.working, 'utf8')).toBe('');
    expect(await readFile(pmPaths.working, 'utf8')).toBe(block);
    const names = await readdir(retired());
    expect(names).toEqual(['oldblue.md']);
    expect(await readFile(join(retired(), 'oldblue.md'), 'utf8')).toBe(created);
  });

  it('can retire a complete block from L2 larger than the normal turn load limit', async () => {
    const paths = await ensureNativeRoleMemory(home, session);
    const notes = 'x'.repeat(MEMORY_LOAD_LIMIT_BYTES);
    await writeFile(paths.working, `${notes}\n${block}\n`);
    await enter();
    expect(await readFile(paths.working, 'utf8')).toBe(`${notes}\n\n`);
  });

  it.each(['flags', 'malformed', 'edited', 'incomplete', 'other-project'])('keeps doubtful legacy evidence and still enters the action (%s)', async kind => {
    const paths = await ensureNativeRoleMemory(home, session);
    let text = `${oldWorking}\n${block}\n`;
    if (kind === 'flags') await outcomeReceipt(JSON.stringify({ version: 1, worker: false, projectCreated: false, completed: true }));
    if (kind === 'malformed') await outcomeReceipt('{damaged');
    if (kind === 'edited') text = text.replace(entry, `${entry}\nKeep this annotation.`);
    if (kind === 'incomplete') text = text.replace('<!-- /bellox:project-activity:v1 -->', '');
    if (kind === 'other-project') text = text.replace('`example`', '`other`');
    await writeFile(paths.working, text);
    await expect(enter()).resolves.toBe('ordinary action');
    expect(await readFile(paths.working, 'utf8')).toBe(text);
    expect((await loadNativeRoleMemory(home, session)).context).toContain(text);
  });

  it('keeps the source when durable preservation fails', async () => {
    const paths = await ensureNativeRoleMemory(home, session);
    await writeFile(paths.working, block);
    vi.spyOn(files, 'writeNativeFile').mockRejectedValueOnce(new Error('synthetic preservation failure'));
    await expect(enter()).resolves.toBe('ordinary action');
    expect(await readFile(paths.working, 'utf8')).toBe(block);
  });

  it('reuses a preserved pending record after an interrupted source write', async () => {
    const paths = await ensureNativeRoleMemory(home, session);
    await writeFile(paths.working, `${block}\nKeep.`);
    const write = files.writeNativeFile;
    vi.spyOn(files, 'writeNativeFile').mockImplementation(async (path, text) => {
      if (path === paths.working) throw new Error('synthetic source failure');
      await write(path, text);
    });
    await enter();
    expect(await readFile(paths.working, 'utf8')).toBe(`${block}\nKeep.`);
    expect(await readFile(join(retired(), `${paths.id}.md`), 'utf8')).toBe(block);
    const names = await readdir(retirementReceipts());
    expect(names).toHaveLength(1);
    const receipt = join(retirementReceipts(), names[0]!);
    expect(JSON.parse(await readFile(receipt, 'utf8')).completed).toBe(false);
    vi.restoreAllMocks();
    await enter();
    expect(await readFile(paths.working, 'utf8')).toBe('\nKeep.');
    expect(JSON.parse(await readFile(receipt, 'utf8')).completed).toBe(true);
  });

  it('keeps concurrent edits after preservation and never replaces conflicting retirement evidence', async () => {
    const paths = await ensureNativeRoleMemory(home, session);
    await writeFile(paths.working, block);
    const write = files.writeNativeFile;
    vi.spyOn(files, 'writeNativeFile').mockImplementation(async (path, text) => {
      await write(path, text);
      if (path.startsWith(retirementReceipts())) await writeFile(paths.working, 'A new user note.');
    });
    await enter();
    expect(await readFile(paths.working, 'utf8')).toBe('A new user note.');
    vi.restoreAllMocks();
    const receipt = join(retired(), `${paths.id}.md`);
    await writeFile(receipt, 'Different preserved bytes.');
    await writeFile(paths.working, block);
    await enter();
    expect(await readFile(paths.working, 'utf8')).toBe(block);
    expect(await readFile(receipt, 'utf8')).toBe('Different preserved bytes.');
  });

  it('replaces only exact retired default lines and leaves edited versions intact', async () => {
    const paths = await ensureNativeRoleMemory(home, session);
    const role = await readFile(paths.roleFile, 'utf8');
    await writeFile(paths.working, `${oldWorking}\n${oldWorking} User addition.\n`);
    await writeFile(paths.longTerm, `${oldLongTerm}\nUser pattern.\n`);
    await writeFile(paths.roleFile, `${role}\n${oldRole}\n${oldRole} User addition.\n`);
    const protectedFiles = [paths.working, paths.longTerm, paths.roleFile];
    const snapshot = await Promise.all(protectedFiles.map(path => readFile(path, 'utf8')));
    await withSessionLock(home, 'example', async () => {
      expect(await Promise.all(protectedFiles.map(path => readFile(path, 'utf8')))).toEqual(snapshot);
    });
    await enter();
    const working = await readFile(paths.working, 'utf8');
    expect(working).toContain('L2 holds current project rules and topic pointers.');
    expect(working).toContain(`${oldWorking} User addition.`);
    expect(await readFile(paths.longTerm, 'utf8')).toContain('Current project rules and topic pointers belong in L2');
    expect(await readFile(paths.roleFile, 'utf8')).toContain('Native turns are read-only; scheduled memory jobs own ordinary updates.');
    expect(await readFile(paths.roleFile, 'utf8')).toContain(`${oldRole} User addition.`);
    expect(await readdir(retirementReceipts())).toHaveLength(3);
  });
});
