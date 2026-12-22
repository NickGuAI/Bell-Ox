import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MEMORY_LOAD_LIMIT_BYTES } from '../memory/roles.js';
import { queueNativeMemoryBackup } from './memoryBackup.js';
import { ensureNativeRoleMemory } from './roleMemory.js';
import { readSession, recordNativeOutcome, sessionPath, withSessionLock, writeSession, type NativeSession } from './store.js';

vi.mock('./memoryBackup.js', () => ({ queueNativeMemoryBackup: vi.fn(async () => ({ state: 'skipped', reason: 'setup-required' })) }));
let home: string, pm: NativeSession, oldblue: NativeSession;
const outcome = (eventId = 'fixture-event-001') => ({ home, projectId: 'example', eventId, worker: true, projectCreated: false });
const receiptPath = (input = outcome()) => join(home, 'native', 'outcomes',
  `${createHash('sha256').update(JSON.stringify(['native-outcome-v1', input.projectId, input.eventId])).digest('hex')}.json`);
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bellox-native-outcome-'));
  const at = '2026-01-01T00:00:00.000Z';
  pm = { schemaVersion: 1, role: 'pm', projectId: 'example', path: home, threadId: 'private-pm-thread', createdAt: at, updatedAt: at };
  oldblue = { ...pm, role: 'oldblue', projectId: null, threadId: 'private-coordinator-thread' };
  await writeSession(home, oldblue);
  await writeSession(home, pm);
  vi.mocked(queueNativeMemoryBackup).mockClear();
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe('native outcome recording (owner deferred execution)', () => {
  it('records only safe local metadata and preserves all role notes and session identity', async () => {
    const paths = await ensureNativeRoleMemory(home, pm);
    const coordinator = await ensureNativeRoleMemory(home, oldblue);
    const beforeSession = await readSession(home, 'example');
    await writeFile(paths.working, '# My notes\nKeep this decision exactly.\n');
    const files = [paths.roleFile, paths.working, paths.longTerm, paths.observations,
      coordinator.roleFile, coordinator.working, coordinator.longTerm, coordinator.observations];
    const before = await Promise.all(files.map(path => readFile(path, 'utf8')));
    await recordNativeOutcome(outcome());
    const once = await readFile(receiptPath(), 'utf8');
    expect(JSON.parse(once)).toEqual({ version: 1, worker: true, projectCreated: false, completed: true });
    expect(once).not.toContain(outcome().eventId);
    expect(once).not.toContain(pm.threadId);
    await recordNativeOutcome(outcome());
    expect(await readFile(receiptPath(), 'utf8')).toBe(once);
    expect(await Promise.all(files.map(path => readFile(path, 'utf8')))).toEqual(before);
    expect(await readSession(home, 'example')).toEqual(beforeSession);
    expect(queueNativeMemoryBackup).toHaveBeenCalledTimes(2);
  });

  it('records project creation locally without depending on or changing coordinator memory', async () => {
    const paths = await ensureNativeRoleMemory(home, pm);
    const coordinator = await ensureNativeRoleMemory(home, oldblue);
    const before = await readFile(paths.working, 'utf8');
    const large = 'x'.repeat(MEMORY_LOAD_LIMIT_BYTES + 1);
    await writeFile(coordinator.working, large);
    await rm(sessionPath(home));
    const input = { ...outcome(), projectCreated: true, worker: false };
    await recordNativeOutcome(input);
    expect(JSON.parse(await readFile(receiptPath(input), 'utf8')))
      .toEqual({ version: 1, worker: false, projectCreated: true, completed: true });
    expect(await readFile(paths.working, 'utf8')).toBe(before);
    expect(await readFile(coordinator.working, 'utf8')).toBe(large);
    const later = `${before}\n## My later note\nKeep this too.\n`;
    await writeFile(paths.working, later);
    await recordNativeOutcome(outcome('fixture-event-002'));
    expect(await readFile(paths.working, 'utf8')).toBe(later);
  });

  it('records project creation while the coordinator session lock is held', async () => {
    await withSessionLock(home, undefined, async () => {
      await expect(recordNativeOutcome({ ...outcome(), projectCreated: true })).resolves.toBeUndefined();
    });
    expect(JSON.parse(await readFile(receiptPath(), 'utf8')).completed).toBe(true);
  });

  it('dedupes old events locally without growing Markdown across repeated deliveries', async () => {
    const paths = await ensureNativeRoleMemory(home, pm);
    const before = await readFile(paths.working, 'utf8');
    for (let i = 0; i < 40; i++) await recordNativeOutcome(outcome(`fixture-${i}`));
    const first = await readFile(receiptPath(outcome('fixture-0')), 'utf8');
    await recordNativeOutcome(outcome('fixture-0'));
    expect(await readdir(join(home, 'native', 'outcomes'))).toHaveLength(40);
    expect(await readFile(receiptPath(outcome('fixture-0')), 'utf8')).toBe(first);
    expect(await readFile(paths.working, 'utf8')).toBe(before);
  });

  it.each([false, true])('finishes legacy pending receipts without touching partial or edited activity (%s)', async projectCreated => {
    const paths = await ensureNativeRoleMemory(home, pm);
    const edited = '# Notes\n<!-- bellox:project-activity:v1 -->\n## My own heading\nKeep this.\n';
    await writeFile(paths.working, edited);
    const input = { ...outcome(), projectCreated };
    await mkdir(join(home, 'native', 'outcomes'));
    await writeFile(receiptPath(input), JSON.stringify({ version: 1, worker: true, projectCreated, completed: false }));
    await recordNativeOutcome(input);
    expect(JSON.parse(await readFile(receiptPath(input), 'utf8'))).toEqual({ version: 1, worker: true, projectCreated, completed: true });
    expect(await readFile(paths.working, 'utf8')).toBe(edited);
  });

  it('leaves linked memory alone while refusing unsafe receipts and busy PMs', async () => {
    const paths = await ensureNativeRoleMemory(home, pm);
    const target = join(home, 'linked-note');
    const before = await readFile(paths.working, 'utf8');
    await link(paths.working, target);
    await recordNativeOutcome(outcome());
    expect(await readFile(target, 'utf8')).toBe(before);
    await withSessionLock(home, 'example', async () => {
      await expect(recordNativeOutcome(outcome())).rejects.toMatchObject({ code: 'busy' });
    });
    const receipt = await readFile(receiptPath(), 'utf8');
    await link(receiptPath(), join(home, 'linked-receipt'));
    await expect(recordNativeOutcome(outcome())).rejects.toMatchObject({ code: 'unsafe-path' });
    expect(await readFile(receiptPath(), 'utf8')).toBe(receipt);
  });

  it('retries backup capture for a completed receipt after an earlier queue failure', async () => {
    vi.mocked(queueNativeMemoryBackup).mockRejectedValueOnce(new Error('synthetic capture failure'));
    await expect(recordNativeOutcome(outcome())).rejects.toThrow('synthetic capture failure');
    const receipt = await readFile(receiptPath(), 'utf8');
    await recordNativeOutcome(outcome());
    expect(await readFile(receiptPath(), 'utf8')).toBe(receipt);
    expect(queueNativeMemoryBackup).toHaveBeenCalledTimes(2);
  });

  it('rejects mismatched retries, malformed receipts and missing PMs without replacing evidence', async () => {
    await recordNativeOutcome(outcome());
    await expect(recordNativeOutcome({ ...outcome(), worker: false })).rejects.toMatchObject({ code: 'invalid-outcome' });
    await expect(recordNativeOutcome({ ...outcome(), projectCreated: true })).rejects.toMatchObject({ code: 'invalid-outcome' });
    await expect(recordNativeOutcome({ ...outcome(), projectId: 'absent' })).rejects.toMatchObject({ code: 'setup-required' });
    await writeFile(receiptPath(), '{damaged');
    await expect(recordNativeOutcome(outcome())).rejects.toMatchObject({ code: 'invalid-outcome' });
    expect(await readFile(receiptPath(), 'utf8')).toBe('{damaged');
  });
});
