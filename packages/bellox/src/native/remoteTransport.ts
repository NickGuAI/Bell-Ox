import { spawn } from 'node:child_process';
import { NativeError } from './store.js';
import { agentIdentity, record, REMOTE_LIMIT, type RemoteTarget } from './remoteConfig.js';
import { validateRemoteReceipt, validateRemoteRequest, type RemoteRequest, type RemoteReceipt } from './remoteAgent.js';

// SSH's remote command is shell-parsed. Keep it constant: all variable data goes to stdin.
export const REMOTE_COMMAND = 'bellox worker remote-run --json';
export function remoteArguments(target: RemoteTarget): string[] {
  return ['-F', '/dev/null', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none', '-o', 'PermitLocalCommand=no', '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2',
    '-l', target.user, '--', target.sshHost, REMOTE_COMMAND];
}
export class RemotePreflightError extends NativeError { readonly retrySafe = true; }

/** Existing OpenSSH trust and login only; no host-key acceptance, forwarding or credential export. */
export async function runRemoteAgent(target: RemoteTarget, request: RemoteRequest, cwd: string): Promise<RemoteReceipt> {
  validateRemoteRequest(request);
  const { validateRemoteAgent, sameAgent } = await import('./remoteConfig.js');
  validateRemoteAgent(target, true);
  if (!sameAgent(agentIdentity(target), request.agent)) throw new NativeError('remote-identity', 'Request does not match the selected target.');
  const payload = JSON.stringify(request);
  if (Buffer.byteLength(payload) > REMOTE_LIMIT) throw new NativeError('remote-request', 'Remote request exceeds the transport bound.');
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try { child = spawn('ssh', remoteArguments(target), { cwd, shell: false, detached: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch { reject(new RemotePreflightError('remote-unavailable', 'Could not start OpenSSH. No fallback was attempted.')); return; }
    let settled = false;
    let closed = false;
    let bytes = 0;
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => stop(new NativeError('remote-uncertain', 'Remote turn timed out; it may still be running. Do not redispatch.')), 180_000);
    function stop(error: NativeError) {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (!closed) {
        try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); }
        catch { child.kill('SIGKILL'); }
      }
      child.stdin?.destroy(); child.stdout?.destroy(); child.stderr?.destroy(); reject(error);
    }
    child.on('error', (error: NodeJS.ErrnoException) => stop(error.code === 'ENOENT'
      ? new RemotePreflightError('remote-unavailable', 'OpenSSH is unavailable. No fallback was attempted.')
      : new NativeError('remote-uncertain', 'Remote execution could not be confirmed.')));
    child.stdin!.on('error', () => stop(new NativeError('remote-uncertain', 'Remote input delivery could not be confirmed.')));
    for (const stream of [child.stdout!, child.stderr!]) {
      stream.on('error', () => stop(new NativeError('remote-uncertain', 'Remote output could not be read.')));
      stream.on('data', (chunk: Buffer) => {
        if (settled) return;
        bytes += chunk.length;
        if (bytes > REMOTE_LIMIT) return stop(new NativeError('remote-uncertain', 'Remote output exceeded the size limit.'));
        if (stream === child.stdout) chunks.push(Buffer.from(chunk));
      });
    }
    child.on('close', (code, signal) => {
      closed = true;
      if (settled) return;
      try {
        const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
        if (record(value) && value.type === 'remote-worker-refused' && value.schemaVersion === 1
          && value.requestId === request.requestId && value.retrySafe === true && code === 1 && !signal
          && ['remote-busy', 'remote-config', 'remote-identity', 'resource-config', 'RESOURCE_LIMIT_EXCEEDED'].includes(String(value.code))) {
          return stop(new RemotePreflightError(String(value.code), 'The selected remote agent refused before execution. Retry the same task once the other machine\'s configuration or capacity allows it. A task keeps its target and engine; use a new task ID to change them.'));
        }
        if (code !== 0 || signal) throw new Error();
        const receipt = validateRemoteReceipt(value, request);
        settled = true; clearTimeout(timer); resolve(receipt);
      } catch { stop(new NativeError('remote-uncertain', 'Remote execution or its identity receipt could not be confirmed. No redispatch or fallback was attempted.')); }
    });
    child.stdin!.end(payload);
  });
}
