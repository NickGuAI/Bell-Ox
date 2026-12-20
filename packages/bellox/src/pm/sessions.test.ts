import { describe, expect, it, vi } from 'vitest';
import { HAPPYHERD_MACHINE_SESSION_PROVIDERS, ResourceGuardError } from '@happyherd/wire';
import { decideResourceGuard } from '../resourceGuard/index';
import type { MachineControlClient } from '../commands/machine';
import type { LocalSessionInspectReceipt } from '../daemon/localSessionClient';
import {
  archiveProjectManagerSession,
  createProjectManagerSession,
  inspectProjectManagerSession,
  resolveProjectManagerProject,
  ProjectManagerSessionError,
} from './sessions';

function fixture() {
  const project = { id: 'fixture-project', name: 'Fixture Project', kind: 'work' };
  let session = {
    id: 'fixture-session', active: true, projectId: project.id,
    metadata: {
      machineId: 'fixture-machine', path: '/work/fixture-project',
      commanderId: project.id, commanderName: `${project.name} PM`,
      commanderPath: '/work/bellox/commanders/fixture-project/COMMANDER.md',
      commanderWorkspace: '/work/fixture-project',
      commanderAgentContextPath: '/work/bellox/commanders/fixture-project/agentcontext',
      lifecycleState: 'running', isSuperSession: true,
    },
  };
  const events: string[] = [];
  const client = {
    resolveProject: vi.fn(async () => project),
    setSessionProject: vi.fn(async () => session),
    resolveSession: vi.fn(async () => session),
    resolveMachine: vi.fn(async () => ({ id: 'fixture-machine', active: true, metadata: {} })),
    callMachineRpc: vi.fn(async () => {
      events.push('close-workers');
      return {
        type: 'side-chat-close-all', action: 'close-all', success: true,
        parentSessionId: session.id, total: 0, closed: 0, failed: 0, children: [],
      };
    }),
    killSession: vi.fn(async () => {
      events.push('stop-provider');
      session = { ...session, active: false, metadata: { ...session.metadata, lifecycleState: 'archived' } };
      return { success: true };
    }),
    deactivateSession: vi.fn(async () => { session = { ...session, active: false }; }),
    updateSessionMetadata: vi.fn(async (_selected: unknown, updater: (metadata: unknown) => unknown) => {
      session = { ...session, metadata: updater(session.metadata) as typeof session.metadata };
      return session;
    }),
  };
  const createLocalSession = vi.fn(async () => ({
    success: true as const, sessionId: session.id,
    machine: { id: 'fixture-machine', host: 'fixture', platform: 'linux' },
    path: '/work/fixture-project',
    settings: { provider: 'codex' as const, model: null, effort: null, permission: null },
    commander: null, superSession: true as const,
  }));
  return {
    project, client, events, createLocalSession, session: () => session,
    dependencies: {
      createClient: async () => client as unknown as MachineControlClient,
      createLocalSession,
    },
  };
}

describe('project manager session lifecycle adapter', () => {
  it.each([...HAPPYHERD_MACHINE_SESSION_PROVIDERS.filter(provider => !['codex', 'claude'].includes(provider)), 'unknown'])(
    'also refuses unsupported %s at the session boundary before any client call', async (provider) => {
      const f = fixture();
      const createClient = vi.fn(f.dependencies.createClient);
      await expect(createProjectManagerSession({ projectId: f.project.id, path: '/work/fixture-project', provider },
        { ...f.dependencies, createClient })).rejects.toMatchObject({ code: 'unsupported-provider' });
      expect(createClient).not.toHaveBeenCalled();
      expect(f.createLocalSession).not.toHaveBeenCalled();
    });
  it('resolves the exact account Project name without launching a provider', async () => {
    const f = fixture();
    await expect(resolveProjectManagerProject(f.project.id, f.dependencies))
      .resolves.toEqual({ id: f.project.id, name: f.project.name });
    expect(f.client.resolveProject).toHaveBeenCalledExactlyOnceWith(f.project.id);
    expect(f.createLocalSession).not.toHaveBeenCalled();
    expect(f.client.setSessionProject).not.toHaveBeenCalled();
  });

  it('rejects a different account Project before preparing its role', async () => {
    const f = fixture();
    f.client.resolveProject.mockResolvedValueOnce({ ...f.project, id: 'another-project' });
    await expect(resolveProjectManagerProject(f.project.id, f.dependencies)).rejects.toThrow('different Project');
    expect(f.createLocalSession).not.toHaveBeenCalled();
  });

  it.each(['', ' Project', 'Project ', 'Project\nName', 'Project\0Name'])(
    'rejects a Project name that cannot be used as its exact role name: %j', async (name) => {
      const f = fixture();
      f.client.resolveProject.mockResolvedValueOnce({ ...f.project, name });
      await expect(resolveProjectManagerProject(f.project.id, f.dependencies)).rejects.toThrow();
      expect(f.createLocalSession).not.toHaveBeenCalled();
    },
  );

  it('preserves a valid Project name with commas during preflight', async () => {
    const f = fixture();
    f.client.resolveProject.mockResolvedValueOnce({ ...f.project, name: 'Docs, Sheets and Drive' });
    await expect(resolveProjectManagerProject(f.project.id, f.dependencies))
      .resolves.toEqual({ id: f.project.id, name: 'Docs, Sheets and Drive' });
  });

  it('reports a Project lookup failure without preparing or launching a session', async () => {
    const f = fixture();
    f.client.resolveProject.mockRejectedValueOnce(new Error('Project not found'));
    await expect(resolveProjectManagerProject(f.project.id, f.dependencies)).rejects.toThrow('Project not found');
    expect(f.createLocalSession).not.toHaveBeenCalled();
  });

  it('creates a pinned local session with its Project and memory role through the existing command', async () => {
    const f = fixture();
    await expect(createProjectManagerSession({ projectId: f.project.id, path: '/work/fixture-project' }, f.dependencies))
      .resolves.toEqual({ sessionId: 'fixture-session', projectName: f.project.name });
    expect(f.client.resolveProject).toHaveBeenCalledExactlyOnceWith(f.project.id);
    expect(f.createLocalSession).toHaveBeenCalledExactlyOnceWith({
      directory: '/work/fixture-project', agent: 'codex',
      approvedNewDirectoryCreation: false, commanderId: f.project.id, isSuperSession: true,
    });
    expect(f.client.setSessionProject).toHaveBeenCalledExactlyOnceWith('fixture-session', f.project.id);
  });

  it('retains the created session ID if the Project name changed after role preflight', async () => {
    const f = fixture();
    const selected = await resolveProjectManagerProject(f.project.id, f.dependencies);
    f.client.resolveProject.mockResolvedValueOnce({ ...f.project, name: 'Renamed Project' });
    const failure = await createProjectManagerSession({ projectId: selected.id, path: '/work/fixture-project',
      expectedProjectName: selected.name }, f.dependencies).catch(error => error);
    expect(failure).toBeInstanceOf(ProjectManagerSessionError);
    expect(failure).toMatchObject({ sessionId: 'fixture-session', message: expect.stringContaining('name changed'),
      receipt: { type: 'session-created', project: { name: 'Renamed Project' } } });
    expect(f.createLocalSession).toHaveBeenCalledOnce();
  });

  it('retains the session ID when the persisted role name is not the canonical PM name', async () => {
    const f = fixture();
    f.session().metadata.commanderName = 'Custom manager';
    const failure = await createProjectManagerSession({ projectId: f.project.id, path: '/work/fixture-project' }, f.dependencies)
      .catch(error => error);
    expect(failure).toBeInstanceOf(ProjectManagerSessionError);
    expect(failure).toMatchObject({ sessionId: 'fixture-session', message: expect.stringContaining('canonical Project PM name') });
  });

  it('passes the requested provider without launching a second session', async () => {
    const f = fixture();
    await createProjectManagerSession({ projectId: f.project.id, path: '/work/fixture-project', provider: 'claude' }, f.dependencies);
    expect(f.createLocalSession).toHaveBeenCalledOnce();
    expect(f.createLocalSession).toHaveBeenCalledWith(expect.objectContaining({ agent: 'claude' }));
  });

  it('does not launch a provider when the account cannot resolve the Project', async () => {
    const f = fixture();
    f.client.resolveProject.mockRejectedValueOnce(new Error('Project not found'));
    await expect(createProjectManagerSession({ projectId: 'missing', path: '/work/fixture-project' }, f.dependencies))
      .rejects.toThrow('Project not found');
    expect(f.createLocalSession).not.toHaveBeenCalled();
  });

  it('retains a real created session identity when Project assignment fails', async () => {
    const f = fixture();
    f.client.setSessionProject.mockRejectedValueOnce(new Error('Project assignment failed'));
    const oldExitCode = process.exitCode;
    const failure = await createProjectManagerSession({ projectId: f.project.id, path: '/work/fixture-project' }, f.dependencies)
      .catch(error => error);
    expect(failure).toBeInstanceOf(ProjectManagerSessionError);
    expect(failure).toMatchObject({
      message: 'Project assignment failed', sessionId: 'fixture-session',
      receipt: { type: 'session-created-partial', success: false },
    });
    expect(process.exitCode).toBe(oldExitCode);
    expect(f.createLocalSession).toHaveBeenCalledOnce();
  });

  it('preserves an admission refusal without overriding it or assigning a Project', async () => {
    const f = fixture();
    const refusal = decideResourceGuard({
      status: 'partial', sampledAt: '2026-01-01T00:00:00Z',
      cpu: { busyPercent: 99, sampleWindowMs: 250 }, memory: { usedBytes: 40, totalBytes: 100 },
    }, { platform: 'linux' });
    if (refusal.allowed) throw new Error('Fixture must refuse');
    f.createLocalSession.mockRejectedValueOnce(new ResourceGuardError(refusal));
    const failure = await createProjectManagerSession({ projectId: f.project.id, path: '/work/fixture-project' }, f.dependencies)
      .catch(error => error);
    expect(failure).toMatchObject({ message: refusal.message, sessionId: undefined,
      receipt: { type: 'session-refused', code: 'RESOURCE_LIMIT_EXCEEDED', retryable: true } });
    expect(f.client.setSessionProject).not.toHaveBeenCalled();
    expect(f.createLocalSession.mock.calls[0]).toEqual([expect.not.objectContaining({ overrideResourceGuard: true })]);
  });

  it('closes workers, stops the provider and checks archived state without deleting the session', async () => {
    const f = fixture();
    await archiveProjectManagerSession('fixture-session', f.dependencies);
    expect(f.events).toEqual(['close-workers', 'stop-provider']);
    expect(f.client.resolveSession).toHaveBeenCalledTimes(2);
    expect(f.client.deactivateSession).not.toHaveBeenCalled();
    expect(f.session()).toMatchObject({
      id: 'fixture-session', projectId: 'fixture-project', active: false,
      metadata: { commanderId: 'fixture-project', lifecycleState: 'archived' },
    });
  });

  it('preserves the session when its workers did not close', async () => {
    const f = fixture();
    f.client.callMachineRpc.mockRejectedValueOnce(new Error('Worker closure failed'));
    await expect(archiveProjectManagerSession('fixture-session', f.dependencies)).rejects.toThrow('Worker closure failed');
    expect(f.client.killSession).not.toHaveBeenCalled();
    expect(f.session().active).toBe(true);
  });

  it.each([true, false])('checks the actual provider after server-only archival, running=%s', async (providerRunning) => {
    const f = fixture();
    f.client.killSession.mockRejectedValueOnce(new Error('Session host did not answer'));
    const inspect = vi.fn(async (): Promise<LocalSessionInspectReceipt> => ({
      schemaVersion: 1, type: 'session-inspection', recent: true, limit: 100,
      session: { id: 'fixture-session', active: false, providerRunning, seq: 0,
        metadata: { path: '/work/fixture-project', lifecycleState: 'archived' } },
      messages: [],
    }));
    const removal = archiveProjectManagerSession('fixture-session', { ...f.dependencies, localSession: { inspect } });
    if (providerRunning) await expect(removal).rejects.toThrow('provider is still running');
    else await expect(removal).resolves.toBeUndefined();
    expect(f.client.deactivateSession).toHaveBeenCalledExactlyOnceWith('fixture-session');
    expect(f.client.updateSessionMetadata).toHaveBeenCalledOnce();
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ sessionId: 'fixture-session', limit: 100 });
  });

  it('does not claim a stopped provider when server-only archival cannot be inspected', async () => {
    const f = fixture();
    f.client.killSession.mockRejectedValueOnce(new Error('Session host did not answer'));
    const inspect = vi.fn(async () => { throw new Error('Daemon unavailable'); });
    await expect(archiveProjectManagerSession('fixture-session', { ...f.dependencies, localSession: { inspect } }))
      .rejects.toThrow('Daemon unavailable');
    expect(f.session()).toMatchObject({ active: false, metadata: { lifecycleState: 'archived' } });
    expect(inspect).toHaveBeenCalledOnce();
  });

  it('reads actual recent session messages and rejects another session receipt', async () => {
    const receipt: LocalSessionInspectReceipt = {
      schemaVersion: 1, type: 'session-inspection', recent: true, limit: 100,
      session: { id: 'fixture-session', active: true, providerRunning: true, seq: 3, metadata: { path: '/work/fixture-project' } },
      messages: [{ seq: 3, localId: 'fixture-message', createdAt: 1, content: { role: 'user', content: 'Review the change.' } }],
    };
    const inspect = vi.fn(async () => receipt);
    await expect(inspectProjectManagerSession('fixture-session', { localSession: { inspect } })).resolves.toEqual(receipt);
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ sessionId: 'fixture-session', limit: 100 });
    await expect(inspectProjectManagerSession('another-session', { localSession: { inspect } }))
      .rejects.toThrow('another project manager session');
  });
});
