import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MEMORY_LOAD_LIMIT_BYTES } from '../memory/roles.js';
import { queueNativeMemoryBackup } from './memoryBackup.js';
import { ensureNativeRoleMemory } from './roleMemory.js';
import { readSession, recordNativeOutcome, withSessionLock, writeSession, type NativeSession } from './store.js';

vi.mock('./memoryBackup.js', () => ({ queueNativeMemoryBackup: vi.fn(async () => ({ state: 'skipped', reason: 'setup-required' })) }));
let home: string, pm: NativeSession, oldblue: NativeSession;
const outcome = (eventId = 'fixture-event-001') => ({ home, projectId: 'example', eventId, worker: true, projectCreated: false });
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
  it('records only safe metadata in the correct PM and preserves all user notes and session identity', async () => {
    const paths = await ensureNativeRoleMemory(home, pm);
    const coordinator = await ensureNativeRoleMemory(home, oldblue);
    const beforeCoordinator = await readFile(coordinator.working, 'utf8');
    const beforeSession = await readSession(home, 'example');
    await writeFile(paths.working, '# My notes\nKeep this decision exactly.\n');
    await recordNativeOutcome(outcome());
    const once = await readFile(paths.working, 'utf8');
    expect(once.startsWith('# My notes\nKeep this decision exactly.\n')).toBe(true);
    expect(once).toContain('Project `example`: worker result delivered to the original thread.');
    expect(once).not.toContain(outcome().eventId);
    expect(once).not.toContain(pm.threadId);
    expect(await readFile(coordinator.working, 'utf8')).toBe(beforeCoordinator);
    await recordNativeOutcome(outcome());
    expect(await readFile(paths.working, 'utf8')).toBe(once);
    expect(await readSession(home, 'example')).toEqual(beforeSession);
    expect(queueNativeMemoryBackup).toHaveBeenCalledTimes(2);
  });

  it('records project creation in both roles and keeps notes after the managed block', async () => {
    const paths = await ensureNativeRoleMemory(home, pm);
    const coordinator = await ensureNativeRoleMemory(home, oldblue);
    await recordNativeOutcome({ ...outcome(), projectCreated: true, worker: false });
    for (const path of [paths.working, coordinator.working]) {
      expect(await readFile(path, 'utf8')).toContain('Project `example`: project created; PM response delivered to the original thread.');
    }
    const text = await readFile(paths.working, 'utf8');
    await writeFile(paths.working, `${text}\n## My later note\nKeep this too.\n`);
    await recordNativeOutcome(outcome('fixture-event-002'));
    expect((await readFile(paths.working, 'utf8')).endsWith('\n## My later note\nKeep this too.\n')).toBe(true);
  });

  it('bounds retained activity and still dedupes evicted events through local receipts', async () => {
    const paths = await ensureNativeRoleMemory(home, pm);
    for (let i = 0; i < 40; i++) await recordNativeOutcome(outcome(`fixture-${i}`));
    const before = await readFile(paths.working, 'utf8');
    expect((before.match(/<!-- activity:/g) ?? []).length).toBeLessThanOrEqual(32);
    expect(Buffer.byteLength(before)).toBeLessThanOrEqual(MEMORY_LOAD_LIMIT_BYTES);
    await recordNativeOutcome(outcome('fixture-0'));
    expect(await readFile(paths.working, 'utf8')).toBe(before);
  });

  it('retries a partial project creation without duplicating the PM entry', async () => {
    const paths = await ensureNativeRoleMemory(home, pm);
    const coordinator = await ensureNativeRoleMemory(home, oldblue);
    const prior = await readFile(coordinator.working, 'utf8');
    const large = 'x'.repeat(MEMORY_LOAD_LIMIT_BYTES + 1);
    await writeFile(coordinator.working, large);
    const input = { ...outcome(), projectCreated: true };
    await expect(recordNativeOutcome(input)).rejects.toMatchObject({ code: 'unsafe-path' });
    const first = await readFile(paths.working, 'utf8');
    expect(first).toContain('project created');
    expect(await readFile(coordinator.working, 'utf8')).toBe(large);
    await writeFile(coordinator.working, prior);
    await recordNativeOutcome(input);
    expect(await readFile(paths.working, 'utf8')).toBe(first);
    expect(await readFile(coordinator.working, 'utf8')).toContain('project created');
  });

  it('refuses unsafe files, edited managed blocks, and busy roles without deleting notes', async () => {
    const paths = await ensureNativeRoleMemory(home, pm);
    const target = join(home, 'linked-note');
    await link(paths.working, target);
    await expect(recordNativeOutcome(outcome())).rejects.toMatchObject({ code: 'unsafe-path' });
    await rm(target);
    await withSessionLock(home, 'example', async () => {
      await expect(recordNativeOutcome(outcome())).rejects.toMatchObject({ code: 'busy' });
    });
    await recordNativeOutcome(outcome());
    const edited = (await readFile(paths.working, 'utf8')).replace('## Project activity (managed by BellOx)', '## My own heading');
    await writeFile(paths.working, edited);
    await expect(recordNativeOutcome(outcome('fixture-next'))).rejects.toMatchObject({ code: 'unsafe-path' });
    expect(await readFile(paths.working, 'utf8')).toBe(edited);
  });

  it('rejects mismatched retries and missing PMs instead of inventing project ownership', async () => {
    await recordNativeOutcome(outcome());
    await expect(recordNativeOutcome({ ...outcome(), worker: false })).rejects.toMatchObject({ code: 'invalid-outcome' });
    await expect(recordNativeOutcome({ ...outcome(), projectId: 'absent' })).rejects.toMatchObject({ code: 'setup-required' });
  });
});
