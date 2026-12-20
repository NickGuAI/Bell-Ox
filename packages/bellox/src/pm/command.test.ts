import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEnvelope, HAPPYHERD_MACHINE_SESSION_PROVIDERS } from '@happyherd/wire';
import { rolePaths } from '../memory/roles.js';
import { handleProjectManagerCommand } from './command';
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
  it.each([...HAPPYHERD_MACHINE_SESSION_PROVIDERS.filter(provider => !['codex', 'claude'].includes(provider)), 'not-a-provider'])(
    'refuses %s before writing a home or calling account, provider or Google', async (provider) => {
      const f = await fixture();
      expect(await f.run(['create', '--project', projectId, '--path', f.workspace, '--provider', provider]))
        .toMatchObject({ code: 1, receipt: { code: 'unsupported-provider', error: expect.stringContaining('codex or --provider claude') } });
      await expect(stat(f.home)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(f.readHub).not.toHaveBeenCalled();
      expect(f.createClient).not.toHaveBeenCalled();
      expect(f.createLocalSession).not.toHaveBeenCalled();
      expect(await f.googleCalls()).toEqual([]);
    });

  it.each(['codex', 'claude'])('preserves supported PM provider %s', async (provider) => {
    const f = await fixture();
    expect(await f.run(['create', '--project', projectId, '--path', f.workspace, '--provider', provider]))
      .toMatchObject({ code: 0, receipt: { projectManager: { provider, status: 'active' } } });
    expect(f.createLocalSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agent: provider, commanderId: projectId }));
  });
  async function createUsingSavedHub(f: Awaited<ReturnType<typeof fixture>>) {
    const output: string[] = [];
    const code = await handleProjectManagerCommand([
      'create', '--project', projectId, '--path', f.workspace, '--json',
    ], { ...f.io, readHub: undefined, print: text => output.push(text), error: text => output.push(text) });
    expect(output).toHaveLength(1);
    expect(f.readHub).not.toHaveBeenCalled();
    return { code, receipt: JSON.parse(output[0]) as Record<string, unknown> };
  }

  it('creates from the real saved Hub record without an injected reader', async () => {
    const f = await fixture();
    const google = join(f.home, 'google');
    await mkdir(google, { recursive: true });
    const file = join(google, 'hub.json');
    const saved = `${JSON.stringify({ account: 'owner@example.com', id: 'fixture-hub', filled: true })}\n`;
    await writeFile(file, saved);
    expect(await createUsingSavedHub(f)).toMatchObject({ code: 0, receipt: {
      type: 'pm-created', created: true,
      projectManager: { status: 'active', hubAccount: 'owner@example.com', hubDocumentId: 'fixture-hub', hubTabId: tabId },
    } });
    expect(f.createLocalSession).toHaveBeenCalledOnce();
    expect(await readFile(file, 'utf8')).toBe(saved);
    expect((await f.googleCalls()).some(args => args.includes('--documentId=fixture-hub'))).toBe(true);
  });

  it.each(['missing', 'incomplete'])('refuses a %s saved Hub before launching a session or calling Google', async (state) => {
    const f = await fixture();
    if (state === 'incomplete') {
      const google = join(f.home, 'google');
      await mkdir(google, { recursive: true });
      await writeFile(join(google, 'hub.json'), JSON.stringify({ account: 'owner@example.com', id: 'fixture-hub', filled: false }));
    }
    expect(await createUsingSavedHub(f)).toMatchObject({ code: 1, receipt: { code: 'setup-required' } });
    expect(f.createClient).not.toHaveBeenCalled();
    expect(f.createLocalSession).not.toHaveBeenCalled();
    expect(await f.googleCalls()).toEqual([]);
    expect(await readProjectManager(f.home, projectId)).toBeUndefined();
  });

  it('reports damaged saved Hub JSON without replacing it or launching anything', async () => {
    const f = await fixture();
    const google = join(f.home, 'google');
    await mkdir(google, { recursive: true });
    const file = join(google, 'hub.json');
    const damaged = '{"account":';
    await writeFile(file, damaged);
    const result = await createUsingSavedHub(f);
    expect(result).toMatchObject({ code: 1, receipt: {
      code: 'damaged-record', error: expect.any(String), hint: expect.any(String),
    } });
    expect(await readFile(file, 'utf8')).toBe(damaged);
    expect(f.createClient).not.toHaveBeenCalled();
    expect(f.createLocalSession).not.toHaveBeenCalled();
    expect(await f.googleCalls()).toEqual([]);
    expect(await readProjectManager(f.home, projectId)).toBeUndefined();
  });

  it.each(['missing', 'incomplete'])('rejects the owner reader\'s %s Hub result before external effects', async (state) => {
    const f = await fixture();
    f.readHub.mockResolvedValueOnce(state === 'missing' ? undefined
      : { account: 'owner@example.com', id: 'fixture-hub', filled: false });
    expect(await f.run(['create', '--project', projectId, '--path', f.workspace]))
      .toMatchObject({ code: 1, receipt: { code: 'setup-required' } });
    expect(f.readHub).toHaveBeenCalledExactlyOnceWith(f.home);
    expect(f.createClient).not.toHaveBeenCalled();
    expect(f.createLocalSession).not.toHaveBeenCalled();
    expect(await f.googleCalls()).toEqual([]);
    expect(await readProjectManager(f.home, projectId)).toBeUndefined();
  });

  it('keeps the owner reader\'s damaged-record code and repair hint in JSON and text', async () => {
    const f = await fixture();
    const message = 'The saved Hub record is damaged.';
    const hint = 'Repair the saved Hub record before creating a project manager.';
    f.readHub.mockRejectedValue(Object.assign(new Error(message), { kind: 'damaged-record', hint }));
    const args = ['create', '--project', projectId, '--path', f.workspace];
    expect(await f.run(args)).toMatchObject({ code: 1, receipt: {
      code: 'damaged-record', error: expect.stringContaining(message), hint,
    } });
    const output: string[] = [];
    const errors: string[] = [];
    expect(await handleProjectManagerCommand(args, { ...f.io,
      print: text => output.push(text), error: text => errors.push(text),
    })).toBe(1);
    expect(output).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(message);
    expect(errors[0]).toContain(hint);
    expect(f.createClient).not.toHaveBeenCalled();
    expect(f.createLocalSession).not.toHaveBeenCalled();
    expect(await f.googleCalls()).toEqual([]);
    expect(await readProjectManager(f.home, projectId)).toBeUndefined();
  });

  it('creates, lists, shows and removes one PM, preserving memory bytes and the shared roster contract', async () => {
    const f = await fixture();
    const created = await f.run(['create', '--project', projectId, '--path', f.workspace]);
    expect(created).toMatchObject({ code: 0, receipt: { type: 'pm-created', created: true,
      projectManager: { id: projectId, projectId, status: 'active', sessionId: 'fixture-session',
        hubAccount: 'owner@example.com', hubDocumentId: 'fixture-hub', hubTabId: tabId } } });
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
    expect(await readFile(paths.roleFile, 'utf8')).toContain('Your exact reply label is "Fixture-Project-PM-agent:".');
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

  it('shows the latest actual user task without treating an internal continuation or agent answer as work', async () => {
    const f = await fixture();
    expect((await f.run(['create', '--project', projectId, '--path', f.workspace])).code).toBe(0);
    const inspected = await f.inspect();
    f.inspect.mockResolvedValue({ ...inspected, messages: [
      { seq: 8, localId: 'fixture-user', createdAt: 8, content: { role: 'session',
        content: createEnvelope('user', { t: 'text', text: 'Review the new plan.' }) } },
      { seq: 9, localId: 'fixture-continuation', createdAt: 9, content: { role: 'user',
        content: { type: 'text', text: 'Internal continuation.' }, meta: { providerContinuationHandoff: true } } },
      { seq: 10, localId: 'fixture-agent', createdAt: 10, content: { role: 'session',
        content: createEnvelope('agent', { t: 'text', text: 'Fixture-Project-PM-agent: Reviewing.' }) } },
    ] });
    expect(await f.run(['show', projectId])).toMatchObject({ code: 0, receipt: {
      lastTask: { seq: 8, createdAt: 8, text: 'Review the new plan.' },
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
      ['create', '--project', projectId, '--project', projectId, '--path', f.workspace],
      ['list', '--project', projectId], ['show'], ['remove'], ['missing'],
    ]) expect((await f.run(args)).code).toBe(2);
    expect(f.createClient).not.toHaveBeenCalled();
    expect(f.createLocalSession).not.toHaveBeenCalled();
    expect(f.readHub).not.toHaveBeenCalled();
    expect(await f.googleCalls()).toEqual([]);
  });
});
