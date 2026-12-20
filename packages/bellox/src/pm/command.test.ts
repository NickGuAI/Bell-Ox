import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rolePaths } from '../memory/roles.js';
import { readProjectManager, readProjectManagers } from './records.js';
import * as pmRecords from './records.js';
import { cleanupFixtures, fixture, hubDocument, projectId, tabId } from './testing';

vi.mock('node:crypto', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:crypto')>(),
  randomUUID: () => ['00000000', '0000', '4000', '8000', '000000000000'].join('-'),
}));


afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupFixtures();
});

describe('PM command handler with session and gwscli stand-ins', () => {
  it('creates, lists, shows and removes one PM, preserving memory bytes and the shared roster contract', async () => {
    const f = await fixture();
    const created = await f.run(['create', '--project', projectId, '--path', f.workspace]);
    expect(created).toMatchObject({ code: 0, receipt: { type: 'pm-created', created: true,
      projectManager: { id: projectId, projectId, status: 'active', sessionId: 'fixture-session', hubTabId: tabId } } });
    expect(f.createLocalSession).toHaveBeenCalledExactlyOnceWith({
      directory: f.workspace, agent: 'codex', approvedNewDirectoryCreation: false,
      commanderId: projectId, isSuperSession: true,
    });
    const roster = await readProjectManagers(f.home);
    expect(roster).toHaveLength(1);
    const listed = await f.run(['list']);
    expect(listed.receipt.projectManagers).toEqual(roster);
    expect(listed.receipt).toMatchObject({ type: 'pm-list', projectManagers: [
      { id: projectId, projectName: 'Fixture Project', sessionId: 'fixture-session', hubTabId: tabId },
    ] });
    const paths = rolePaths(f.home, projectId);
    const working = Buffer.from('Working memory: retain this decision.\n');
    const longTerm = Buffer.from('Long-term memory: retained lesson.\n');
    await writeFile(paths.working, working);
    await writeFile(paths.longTerm, longTerm);
    expect(await f.run(['show', projectId])).toMatchObject({ code: 0, receipt: {
      type: 'pm-show', projectManager: { status: 'active' },
      memory: { working: { text: working.toString() }, longTerm: { text: longTerm.toString() } },
      lastTask: { seq: 7, text: 'Review this Project.' }, lastTaskWindow: 100,
    } });
    expect(await f.run(['remove', projectId])).toMatchObject({ code: 0, receipt: {
      type: 'pm-removed', memoryKept: true, projectManager: { status: 'removed' },
    } });
    expect(f.lifecycle).toEqual(['close-workers', 'stop-provider']);
    expect(f.session()).toMatchObject({ active: false, metadata: { lifecycleState: 'archived' } });
    expect(await readFile(paths.working)).toEqual(working);
    expect(await readFile(paths.longTerm)).toEqual(longTerm);
    expect(await readProjectManagers(f.home)).toEqual([]);
    expect((await f.run(['list'])).receipt.projectManagers).toEqual([]);
    expect(await readProjectManager(f.home, projectId)).toMatchObject({ status: 'removed', sessionId: 'fixture-session' });
    expect((await f.googleCalls()).filter(call => call[1] === 'update_doc')).toHaveLength(2);
    expect(await f.run(['show', projectId])).toMatchObject({ code: 0, receipt: {
      projectManager: { status: 'removed' }, memory: { working: { text: working.toString() }, longTerm: { text: longTerm.toString() } },
    } });
    const callsAfterRemoval = await f.googleCalls();
    expect((await f.run(['remove', projectId])).code).toBe(0);
    expect(f.client.killSession).toHaveBeenCalledOnce();
    expect(await f.googleCalls()).toEqual(callsAfterRemoval);
  });

  it('reuses the same active PM without launching a provider or touching Google again', async () => {
    const f = await fixture();
    const args = ['create', '--project', projectId, '--path', f.workspace];
    expect((await f.run(args)).code).toBe(0);
    const before = await f.googleCalls();
    expect(await f.run(args)).toMatchObject({ code: 0, receipt: { created: false, projectManager: { sessionId: 'fixture-session' } } });
    expect(f.createLocalSession).toHaveBeenCalledOnce();
    expect(await f.googleCalls()).toEqual(before);
    expect(f.readHub).toHaveBeenCalledOnce();
  });

  it('retains an interrupted tab creation and permits removal to clean up its same session', async () => {
    const f = await fixture({
      'docs read_doc': { stdout: hubDocument() },
      'docs update_doc': { code: 1, stderr: 'Error: PERMISSION_DENIED' },
    });
    const args = ['create', '--project', projectId, '--path', f.workspace];
    expect(await f.run(args)).toMatchObject({ code: 1, receipt: { code: 'incomplete' } });
    expect(await readProjectManager(f.home, projectId)).toMatchObject({ status: 'creating', sessionId: 'fixture-session', hubTabId: tabId });
    expect(await readProjectManagers(f.home)).toEqual([]);
    expect(await f.run(args)).toMatchObject({ code: 1, receipt: { code: 'incomplete' } });
    expect(f.createLocalSession).toHaveBeenCalledOnce();
    const paths = rolePaths(f.home, projectId);
    await writeFile(paths.working, 'Keep partial-setup memory.\n');
    expect((await f.run(['remove', projectId])).code).toBe(0);
    expect(f.lifecycle).toEqual(['close-workers', 'stop-provider']);
    expect(await readFile(paths.working, 'utf8')).toBe('Keep partial-setup memory.\n');
    expect(await readProjectManager(f.home, projectId)).toMatchObject({ status: 'removed' });
  });

  it('keeps a failed removal out of the watcher roster until the same removal succeeds', async () => {
    const f = await fixture();
    expect((await f.run(['create', '--project', projectId, '--path', f.workspace])).code).toBe(0);
    f.client.callMachineRpc.mockRejectedValueOnce(new Error('Synthetic worker closure failure'));
    expect((await f.run(['remove', projectId])).code).toBe(1);
    expect(await readProjectManagers(f.home)).toEqual([]);
    expect(await readProjectManager(f.home, projectId)).toMatchObject({ status: 'removing', sessionId: 'fixture-session' });
    expect(f.client.killSession).not.toHaveBeenCalled();
    expect((await f.run(['remove', projectId])).code).toBe(0);
    expect(f.client.killSession).toHaveBeenCalledOnce();
    expect(await readProjectManager(f.home, projectId)).toMatchObject({ status: 'removed' });
  });

  it('shows saved memory when the daemon is unavailable', async () => {
    const f = await fixture();
    expect((await f.run(['create', '--project', projectId, '--path', f.workspace])).code).toBe(0);
    await writeFile(rolePaths(f.home, projectId).working, 'Local evidence stays available.\n');
    f.inspect.mockRejectedValueOnce(new Error('Synthetic daemon offline'));
    expect(await f.run(['show', projectId])).toMatchObject({ code: 0, receipt: {
      session: { id: 'fixture-session', available: false, error: 'Synthetic daemon offline' },
      memory: { working: { text: 'Local evidence stays available.\n' } }, lastTask: null,
    } });
  });

  it('refuses a replacement workspace that disagrees with the preserved memory role before launching it', async () => {
    const f = await fixture();
    expect((await f.run(['create', '--project', projectId, '--path', f.workspace])).code).toBe(0);
    const paths = rolePaths(f.home, projectId);
    const role = `${await readFile(paths.roleFile, 'utf8')}\nKeep these custom instructions.\n`;
    await writeFile(paths.roleFile, role);
    await writeFile(paths.working, 'Preserved working memory.\n');
    await writeFile(paths.longTerm, 'Preserved long-term memory.\n');
    expect((await f.run(['remove', projectId])).code).toBe(0);
    const nextWorkspace = join(f.workspace, 'replacement');
    await mkdir(nextWorkspace);
    const before = await f.googleCalls();
    expect(await f.run(['create', '--project', projectId, '--path', nextWorkspace]))
      .toMatchObject({ code: 1, receipt: { code: 'workspace-mismatch' } });
    expect(f.createLocalSession).toHaveBeenCalledOnce();
    expect(await f.googleCalls()).toEqual(before);
    expect(await readFile(paths.roleFile, 'utf8')).toBe(role);
    expect(await readFile(paths.working, 'utf8')).toBe('Preserved working memory.\n');
    expect(await readFile(paths.longTerm, 'utf8')).toBe('Preserved long-term memory.\n');
  });

  it('retains the created session identity when the first record update fails', async () => {
    const f = await fixture();
    const original = pmRecords.writeProjectManager;
    vi.spyOn(pmRecords, 'writeProjectManager')
      .mockImplementation(original)
      .mockImplementationOnce(original)
      .mockRejectedValueOnce(new Error('Synthetic storage interruption'));
    expect(await f.run(['create', '--project', projectId, '--path', f.workspace]))
      .toMatchObject({ code: 1, receipt: { code: 'incomplete' } });
    expect(f.createLocalSession).toHaveBeenCalledOnce();
    expect(await readProjectManager(f.home, projectId)).toMatchObject({ status: 'creating', sessionId: 'fixture-session' });
    expect(await f.googleCalls()).toEqual([]);
  });

  it('names the actual session to archive when storage still fails after creation', async () => {
    const f = await fixture();
    const original = pmRecords.writeProjectManager;
    vi.spyOn(pmRecords, 'writeProjectManager').mockImplementation(async (home, pm) => {
      if (pm.sessionId) throw new Error('Synthetic storage unavailable');
      await original(home, pm);
    });
    const result = await f.run(['create', '--project', projectId, '--path', f.workspace]);
    expect(result).toMatchObject({ code: 1, receipt: { code: 'record-write-failed' } });
    expect(result.receipt.error).toContain('bellox session archive fixture-session');
    expect(result.receipt.error).toContain(tabId);
    expect(f.createLocalSession).toHaveBeenCalledOnce();
    expect(await f.googleCalls()).toEqual([]);
  });

  it('rejects invalid arguments before any session or Google call', async () => {
    const f = await fixture();
    for (const args of [
      ['create', '--path', f.workspace],
      ['create', '--project', projectId, '--path', 'relative/path'],
      ['create', '--project', projectId, '--path', f.workspace, '--provider', 'not-a-provider'],
      ['create', '--project', projectId, '--project', projectId, '--path', f.workspace],
      ['list', '--project', projectId], ['show'], ['remove'], ['missing'],
    ]) expect((await f.run(args)).code).toBe(2);
    expect(f.createClient).not.toHaveBeenCalled();
    expect(f.createLocalSession).not.toHaveBeenCalled();
    expect(f.readHub).not.toHaveBeenCalled();
    expect(await f.googleCalls()).toEqual([]);
  });
});
