import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runRemoteAgent, REMOTE_COMMAND } from './remoteTransport.js';
import { agentIdentity, type RemoteTarget } from './remoteConfig.js';
import type { RemoteRequest } from './remoteAgent.js';
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
const target: RemoteTarget = { sshHost: 'example.invalid', hostname: 'remote-host', user: 'operator',
  path: '/work/space;$(literal)', agentId: 'worker', provider: 'codex', threadId: '00000000-0000-0000-0000-000000000003' };
const request: RemoteRequest = { schemaVersion: 1, requestId: 'request', projectId: 'project', taskId: 'task',
  pmThreadId: '00000000-0000-0000-0000-000000000001', agent: agentIdentity(target), brief: '`literal` $(literal) 中文' };
let stdin: string;
let response: unknown;
let exitCode: number;
beforeEach(() => {
  vi.clearAllMocks(); stdin = ''; exitCode = 0;
  response = { ...request, type: 'remote-worker-result', threadId: target.threadId, text: 'Result.' };
  vi.mocked(spawn).mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    child.stdin.on('data', chunk => { stdin += String(chunk); });
    child.stdin.on('finish', () => queueMicrotask(() => {
      child.stdout.write(typeof response === 'string' ? response : JSON.stringify(response));
      child.emit('close', exitCode, null);
    }));
    return child as unknown as ReturnType<typeof spawn>;
  });
});
describe('SSH transport with no real connections', () => {
  it('uses constant remote command, bounded stdin and strict existing SSH trust', async () => {
    expect(await runRemoteAgent(target, request, '/work')).toMatchObject({ text: 'Result.' });
    const [command, args, options] = vi.mocked(spawn).mock.calls[0];
    expect(command).toBe('ssh'); expect(args).toContain(REMOTE_COMMAND);
    expect(args).toEqual(expect.arrayContaining(['-F', '/dev/null', 'BatchMode=yes', 'StrictHostKeyChecking=yes', 'ForwardAgent=no', 'ClearAllForwardings=yes']));
    expect(JSON.stringify(args)).not.toContain(request.brief); expect(JSON.stringify(args)).not.toContain(target.path);
    expect(options).toMatchObject({ shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    expect(JSON.parse(stdin)).toEqual(request);
  });
  it.each(['-oProxyCommand=bad', 'host;bad', 'host\nbad'])('rejects executable-like hosts %s', async sshHost => {
    await expect(runRemoteAgent({ ...target, sshHost }, request, '/work')).rejects.toMatchObject({ code: 'remote-config' });
    expect(spawn).not.toHaveBeenCalled();
  });
  it.each(['pmThreadId', 'taskId', 'requestId', 'threadId'])('rejects a foreign receipt %s', async field => {
    response = { ...(response as object), [field]: 'different' };
    await expect(runRemoteAgent(target, request, '/work')).rejects.toMatchObject({ code: 'remote-uncertain' });
  });
  it('never treats arbitrary output or a failed SSH exit as a result', async () => {
    response = 'private diagnostics'; exitCode = 255;
    await expect(runRemoteAgent(target, request, '/work')).rejects.toMatchObject({ code: 'remote-uncertain' });
  });
  it('only accepts a bound pre-execution refusal as retry safe', async () => {
    response = { schemaVersion: 1, type: 'remote-worker-refused', requestId: request.requestId, code: 'remote-busy', retrySafe: true }; exitCode = 1;
    await expect(runRemoteAgent(target, request, '/work')).rejects.toMatchObject({ code: 'remote-busy', retrySafe: true });
  });
});
