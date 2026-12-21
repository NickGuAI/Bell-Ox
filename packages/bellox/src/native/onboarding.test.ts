import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupIndependent, sendOldBlue } from './sessions.js';
import { ensureNativeRoleMemory } from './roleMemory.js';

// Keep the real admission policy independent of host load in this unit fixture.
vi.mock('./resourceSampler.js', () => ({ sampleNativeResources: vi.fn(async () => ({
  status: 'ok', sampledAt: '2026-01-01T00:00:00Z', cpu: { busyPercent: 10, sampleWindowMs: 250 },
  memory: { usedBytes: 20, totalBytes: 100 },
})) }));

let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'bellox-onboarding-')); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe('native onboarding context (execution deferred by owner)', () => {
  it('loads the native handover contract on creation and resume while retaining curated memory', async () => {
    const run = vi.fn(async (input: { threadId?: string; context?: string }) => ({ threadId: input.threadId ?? 'native-oldblue', text: 'Ready' }));
    const first = await setupIndependent({ home, provider: 'claude' }, run);
    const paths = await ensureNativeRoleMemory(home, first.oldblue.session);
    await writeFile(paths.longTerm, 'Keep the approved project scope.');
    const originalRole = await readFile(paths.roleFile, 'utf8');
    const repeated = await setupIndependent({ home }, run);
    expect(repeated.oldblue).toMatchObject({ created: false, session: { provider: 'claude', threadId: 'native-oldblue' } });
    expect(run).toHaveBeenCalledOnce();
    await sendOldBlue({ home, prompt: 'Help me start a project.' }, run);
    for (const [input] of run.mock.calls) {
      expect(input.context).toContain('## Native BellOx handover');
      expect(input.context).toContain('handoverOnly');
      expect(input.context).toContain('Comments cannot choose or replace a filesystem path');
      expect(input.context).toContain('new authorized human reply');
      expect(input.context).toContain('controller adds the label and posts once');
      expect(input.context).not.toContain('bellox pm create');
      expect(input.context).not.toContain('bellox oldblue ensure');
    }
    expect(run.mock.calls[1]![0]).toMatchObject({ threadId: 'native-oldblue' });
    expect(run.mock.calls[1]![0].context).toContain('Keep the approved project scope.');
    expect(await readFile(paths.longTerm, 'utf8')).toBe('Keep the approved project scope.');
    expect(await readFile(paths.roleFile, 'utf8')).toBe(originalRole);
  });
});
