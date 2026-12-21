import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import type { DecryptedSession } from 'happyherd-control-agent/control';
import { handleTerminalSetupCommand } from './command';
import { handleProjectCommand } from '../commands/project';
import { handleSessionCommand, type MachineCommandDependencies, type MachineControlClient } from '../commands/machine';
import { handleResumeCommand } from '../resume/handleResumeCommand';
import { readLocalHappyHerdAgentCredentials } from '../resume/localHappyHerdAgentAuth';

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), spawn: vi.fn() }));
vi.mock('axios', () => ({ default: { post: vi.fn() } }));
vi.mock('@/utils/spawnHappyHerdCLI', () => ({ spawnHappyHerdCLI: mocks.spawn }));
// Setup's steps after the account (Drive, Hub, OldBlue) are proven in firstRun.test.ts.
vi.mock('./firstRun', () => ({ runFirstRun: vi.fn(async () => 0) }));
vi.mock('@/resume/localResumeStore', () => ({
  LocalResumeSessionError: class extends Error {}, resolveLocalReconnectableSession: mocks.resolve,
}));
vi.mock('@/agentContext/commanderContext', () => ({ prepareCommanderContext: async () => ({}), contextEnvironment: () => ({}) }));
vi.mock('@/utils/detectCLI', () => ({ detectCLIAvailability: () => ({ codex: true, detectedAt: 1 }) }));
vi.mock('@/capabilities/agentCapabilities', () => ({ detectAgentCapabilities: async () => ({ capabilities: { codex: {
  detectedAt: 1, sources: { models: 'fixture', effortLevels: 'fixture', permissionModes: 'fixture' },
  models: [{ code: 'fixture-model', value: 'Fixture model', isDefault: true }],
  effortLevels: [{ code: 'low', value: 'Low', isDefault: true }],
  permissionModes: [{ code: 'read-only', value: 'Read only', isDefault: true }],
} } }) }));

const homes: string[] = [];
afterEach(async () => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(homes.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

/** Real command/identity handlers; server, daemon, catalog and provider are offline fakes. */
describe('app-free first-run command workflow', () => {
  it('links a second machine only after approval and retains the approved account', async () => {
    const first = await mkdtemp(join(tmpdir(), 'terminal-owner-'));
    const second = await mkdtemp(join(tmpdir(), 'terminal-linked-'));
    homes.push(first, second);
    const serverUrl = 'https://server.example';
    const accountKeys: string[] = [];
    vi.mocked(axios.post).mockImplementation(async (url, data) => {
      const body = data as { publicKey: string };
      expect(url).toBe(`${serverUrl}/v1/auth`);
      accountKeys.push(body.publicKey);
      return { data: { success: true, token: 'fixture-account-token' } };
    });
    const ready = async () => true;
    const output = vi.fn();
    await handleTerminalSetupCommand(['--server', serverUrl], { homeDir: first, ready, output });
    const approved = JSON.parse(await readFile(join(first, 'agent.key'), 'utf8'));
    let approve!: () => void;
    let entered!: () => void;
    const approval = new Promise<void>(resolve => { approve = resolve; });
    const requested = new Promise<void>(resolve => { entered = resolve; });
    const login = vi.fn(async (config) => {
      expect(config).toEqual({ homeDir: second, serverUrl, credentialPath: join(second, 'agent.key') });
      entered();
      await approval;
      await writeFile(config.credentialPath, JSON.stringify(approved));
    });
    const pending = handleTerminalSetupCommand(['--server', serverUrl, '--link-account'], { homeDir: second, login, ready, output });
    await requested;
    expect(axios.post).toHaveBeenCalledTimes(1);
    for (const file of ['agent.key', 'access.key', 'account-recovery.json']) {
      await expect(readFile(join(second, file))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    approve();
    await pending;
    expect(login).toHaveBeenCalledWith(expect.any(Object), { approveCommand: 'bellox machine auth approve' });
    expect(accountKeys).toHaveLength(2);
    expect(accountKeys[1]).toBe(accountKeys[0]);
    const linked = JSON.parse(await readFile(join(second, 'agent.key'), 'utf8'));
    expect(linked).toEqual(approved);
    expect(JSON.parse(await readFile(join(second, 'account-recovery.json'), 'utf8')).secret).toBe(approved.secret);
    const originalMachine = JSON.parse(await readFile(join(first, 'access.key'), 'utf8'));
    const linkedMachine = JSON.parse(await readFile(join(second, 'access.key'), 'utf8'));
    expect(linkedMachine.encryption.publicKey).toBe(originalMachine.encryption.publicKey);
    expect(linkedMachine.encryption.machineKey).not.toBe(originalMachine.encryption.machineKey);
  });

  it('does not create an identity when account approval is refused', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'terminal-refused-'));
    homes.push(homeDir);
    const login = vi.fn(async () => { throw new Error('Fixture approval refused'); });
    await expect(handleTerminalSetupCommand(['--server', 'https://server.example', '--link-account'], {
      homeDir, login, ready: async () => true, output: vi.fn(),
    })).rejects.toThrow('Fixture approval refused');
    expect(axios.post).not.toHaveBeenCalled();
    for (const file of ['agent.key', 'access.key', 'account-recovery.json', 'settings.json']) {
      await expect(readFile(join(homeDir, file))).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  it('sets up a fresh home then creates, sends, inspects, resumes and archives one Project session', async () => {
    const home = await mkdtemp(join(tmpdir(), 'terminal-workflow-'));
    homes.push(home);
    vi.stubEnv('HAPPYHERD_SERVER_URL', undefined);
    const steps: string[] = [];
    let serverRunning = false;
    const output = vi.fn();
    const setExitCode = vi.fn();
    const project = { id: 'fixture-project', name: 'Fixture project', kind: null };
    const machine = { id: 'fixture-machine', host: 'fixture-host', platform: 'fixture' };
    const settings = { provider: 'codex' as const, model: 'fixture-model', effort: 'low', permission: 'read-only' };
    const metadata = {
      path: home, host: machine.host, machineId: machine.id, flavor: 'codex',
      homeDir: home, happyHomeDir: home, happyLibDir: home, happyToolsDir: home,
      codexHome: join(home, 'fake-provider'), codexThreadId: 'fixture-provider-thread', spawnSettings: settings,
      lifecycleState: 'active',
    };
    let session: DecryptedSession;
    const messages: { seq: number; localId: string; createdAt: number; content: unknown }[] = [];
    const token = 'fixture-account-token';
    vi.mocked(axios.post).mockImplementation(async (url, data) => {
      const body = data as { challenge: string; signature: string; publicKey: string };
      expect(serverRunning).toBe(true);
      expect(url).toBe('http://127.0.0.1:3005/v1/auth');
      expect(tweetnacl.sign.detached.verify(
        Buffer.from(body.challenge, 'base64'), Buffer.from(body.signature, 'base64'), Buffer.from(body.publicKey, 'base64'),
      )).toBe(true);
      steps.push('signed-account-auth');
      return { data: { success: true, token } };
    });
    const server = vi.fn(async (_args, onReady) => {
      steps.push('bundled-server-start'); serverRunning = true;
      await onReady('http://127.0.0.1:3005', new AbortController().signal);
    });
    await handleTerminalSetupCommand([], { homeDir: home, ready: async () => serverRunning, server, output });
    expect(server.mock.calls[0][0]).toEqual(['--host', '127.0.0.1', '--port', '3005', '--no-persist']);
    expect(readLocalHappyHerdAgentCredentials(home)?.token).toBe(token);
    const machineCredentials = JSON.parse(await readFile(join(home, 'access.key'), 'utf8'));
    expect(machineCredentials.token).toBe(token);
    expect(machineCredentials.encryption.machineKey).toBeTruthy();
    expect(JSON.parse(await readFile(join(home, 'account-recovery.json'), 'utf8')).version).toBe(1);

    const client = {
      createProject: async (name: string) => { steps.push('project-create'); expect(name).toBe(project.name); return project; },
      resolveProject: async (id: string) => { expect(id).toBe(project.id); return project; },
      setSessionProject: async (id: string, projectId: string) => {
        expect(id).toBe(session.id); session.projectId = projectId; return session;
      },
      resolveSession: async (id: string) => { expect(id).toBe(session.id); return session; },
      resolveMachine: async (id: string) => { expect(id).toBe(machine.id); return machine; },
      callMachineRpc: async (_machine: unknown, method: string, params: { parentSessionId: string }) => {
        expect(method).toBe('happyherd-side-chat-close-all');
        expect(params.parentSessionId).toBe(session.id); steps.push('close-side-chats');
        return { type: 'side-chat-close-all', action: 'close-all', parentSessionId: session.id, success: true, failed: 0, closed: 0, total: 0, children: [] };
      },
      killSession: async () => {
        steps.push('archive-stop'); session.active = false; metadata.lifecycleState = 'archived';
        return { success: true };
      },
    } as unknown as MachineControlClient;
    const createClient = async () => {
      expect(readLocalHappyHerdAgentCredentials(home)?.token).toBe(token);
      return client;
    };
    const latest = () => JSON.parse(output.mock.calls.at(-1)![0]);
    await handleProjectCommand(['create', '--name', project.name, '--json'], { createClient, output });
    expect(latest().project).toEqual(project);
    const dependencies: MachineCommandDependencies = {
      createClient, output, setExitCode,
      createLocalSession: async (request) => {
        expect(request.directory).toBe(home); expect(request.agent).toBe('codex');
        steps.push('session-create');
        session = { id: 'fixture-session', active: true, seq: 0, projectId: null, metadata } as DecryptedSession;
        return { success: true, sessionId: session.id, machine, path: home, settings, commander: null };
      },
      localSession: {
        send: async (request) => {
          expect(request.sessionId).toBe(session.id); steps.push('session-send');
          const prior = messages.find(message => message.localId === request.messageId);
          if (!prior) messages.push({ seq: ++session.seq, localId: request.messageId, createdAt: 1, content: request.text });
          return { schemaVersion: 1, type: 'session-message', success: true, status: 'queued', sessionId: session.id, messageId: request.messageId, seq: prior?.seq ?? session.seq };
        },
        inspect: async ({ sessionId, limit }) => {
          expect(sessionId).toBe(session.id); steps.push('session-inspect');
          return { schemaVersion: 1, type: 'session-inspection', recent: true, limit, messages,
            session: { id: session.id, active: session.active, providerRunning: true, projectId: session.projectId, seq: session.seq, metadata } };
        },
      },
    };
    await handleSessionCommand(['create', '--local', '--path', home, '--provider', 'codex', '--project', project.id, '--json'], dependencies);
    const sessionId = latest().sessionId;
    expect(latest().project.id).toBe(project.id);
    const prompt = join(home, 'task.txt'); await writeFile(prompt, 'Fixture task');
    await handleSessionCommand(['send', sessionId, '--text-file', prompt, '--message-id', 'fixture-message', '--json'], dependencies);
    expect(latest()).toMatchObject({ sessionId, status: 'queued', seq: 1 });
    await handleSessionCommand(['inspect', sessionId, '--json'], dependencies);
    expect(latest().messages[0]).toMatchObject({ localId: 'fixture-message', content: 'Fixture task' });
    session!.active = false;
    mocks.resolve.mockImplementation(async (id) => {
      expect(id).toBe(sessionId);
      return { ...session, metadata, seq: session!.seq, metadataVersion: 1, agentStateVersion: 1, encryptionKey: new Uint8Array(32), encryptionVariant: 'dataKey' };
    });
    mocks.spawn.mockImplementation((args, options) => {
      steps.push('session-resume');
      expect(args).toEqual(expect.arrayContaining(['codex', '--resume', 'fixture-provider-thread']));
      expect(options.cwd).toBe(home);
      expect(options.env.HAPPYHERD_RECONNECT_SESSION_ID).toBe(sessionId);
      expect(options.env.CODEX_HOME).toBe(metadata.codexHome);
      session!.active = true;
      return { once: (event: string, callback: (...args: unknown[]) => void) => { if (event === 'exit') queueMicrotask(() => callback(0, null)); } };
    });
    await handleResumeCommand([sessionId]);
    await handleSessionCommand(['archive', sessionId, '--json'], dependencies);
    expect(latest()).toMatchObject({ type: 'session-archived', sessionId, active: false, archivedThrough: 'session-host' });
    expect(session!.projectId).toBe(project.id);
    expect(messages).toHaveLength(1);
    expect(setExitCode).not.toHaveBeenCalled();
    expect(steps).toEqual(['bundled-server-start', 'signed-account-auth', 'project-create', 'session-create', 'session-send', 'session-inspect', 'session-resume', 'close-side-chats', 'archive-stop']);
  });
});
