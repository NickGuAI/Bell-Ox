import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { NativeError, workspace } from './store.js';
import { nativeRunnerForProvider } from './claudeProvider.js';
import { guardNativeLaunch, NativeResourceError } from './resource.js';
import { agentIdentity, readRemoteFile, record, remoteDirectory, remoteId, remoteSelection, sameAgent, validateRemoteAgent, type RemoteAgent } from './remoteConfig.js';

export interface RemoteRequest {
  schemaVersion: 1;
  requestId: string;
  projectId: string;
  taskId: string;
  pmThreadId: string;
  agent: RemoteAgent;
  brief: string;
}
export interface RemoteReceipt {
  schemaVersion: 1;
  type: 'remote-worker-result';
  requestId: string;
  projectId: string;
  taskId: string;
  pmThreadId: string;
  agent: RemoteAgent;
  threadId: string;
  text: string;
}
export function remoteText(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && Buffer.byteLength(value) <= 64 * 1024
    && !Array.from(value).some(char => {
      const code = char.charCodeAt(0);
      return (code < 32 && ![9, 10, 13].includes(code)) || code === 127;
    });
}
export function validateRemoteRequest(value: unknown): RemoteRequest {
  if (!record(value) || value.schemaVersion !== 1 || !remoteId(value.requestId)
    || !remoteId(value.projectId) || !remoteId(value.taskId) || !remoteId(value.pmThreadId)
    || !remoteText(value.brief)
    || Object.keys(value).some(key => !['schemaVersion', 'requestId', 'projectId', 'taskId', 'pmThreadId', 'agent', 'brief'].includes(key))) {
    throw new NativeError('remote-request', 'Invalid bounded remote worker request.');
  }
  validateRemoteAgent(value.agent);
  if ((value.agent as RemoteAgent).threadId === value.pmThreadId) throw new NativeError('owner-mismatch', 'Remote worker and originating PM must be distinct.');
  return value as unknown as RemoteRequest;
}
export function validateRemoteReceipt(value: unknown, request: RemoteRequest): RemoteReceipt {
  if (!record(value) || value.schemaVersion !== 1 || value.type !== 'remote-worker-result'
    || !['requestId', 'projectId', 'taskId', 'pmThreadId'].every(key => value[key] === request[key as keyof RemoteRequest])
    || !record(value.agent) || !sameAgent(validateRemoteAgent(value.agent), request.agent)
    || value.threadId !== request.agent.threadId || !remoteText(value.text)) {
    throw new NativeError('remote-receipt', 'Remote result did not match the selected agent and original PM/task. Execution may have taken effect.');
  }
  return value as unknown as RemoteReceipt;
}

async function save(path: string, value: unknown) {
  const temp = `${path}.${randomUUID()}.tmp`;
  const file = await open(temp, 'wx', 0o600);
  try { await file.writeFile(JSON.stringify(value)); await file.sync(); }
  finally { await file.close(); }
  try { await rename(temp, path); }
  finally { await unlink(temp).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; }); }
}

/** A single SSH-invoked CLI process, never a listener, relay or daemon.
 * Resume only the locally opted-in native agent using that machine's own login.
 */
export async function executeRemoteAgent(home: string, value: unknown): Promise<RemoteReceipt> {
  const request = validateRemoteRequest(value);
  const agent = await remoteSelection(home, 'agents', request.agent.agentId);
  if (!sameAgent(agent, request.agent) || hostname() !== agent.hostname || userInfo().username !== agent.user
    || await workspace(agent.path) !== agent.path) {
    throw new NativeError('remote-identity', 'Remote host, account, workspace or agent identity does not match its explicit selection.');
  }
  const root = join(home, 'native', 'remote-runs');
  await mkdir(root, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  await remoteDirectory(root);
  const lockPath = join(root, `${agent.agentId}.lock`);
  const lock = await open(lockPath, 'wx', 0o600).catch(() => {
    throw new NativeError('remote-busy', 'The remote agent is locked; no second turn was launched. Do not remove an active or uncertain lock.');
  });
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, requestId: request.requestId })); await lock.sync();
    const path = join(root, `${request.requestId}.json`);
    const digest = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    let saved: unknown;
    try { saved = JSON.parse(await readRemoteFile(path)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (saved !== undefined) {
      if (!record(saved) || saved.digest !== digest) throw new NativeError('remote-conflict', 'This request ID already belongs to different work.');
      if (saved.state === 'ready') return validateRemoteReceipt(saved.receipt, request);
      throw new NativeError('remote-uncertain', 'The saved remote turn is uncertain; it will not be repeated. Reconcile the selected agent before new work.');
    }
    // A refusal leaves no execution record. A dispatched turn is durable before launch.
    await guardNativeLaunch(home);
    await save(path, { state: 'creating', digest, agent: agentIdentity(agent), requestId: request.requestId });
    // Only the engine both machines name; a failure of it never starts the other one.
    const run = nativeRunnerForProvider(agent.provider);
    const result = await run({ cwd: agent.path, threadId: agent.threadId,
      prompt: `Handle this bounded task for the originating PM. Return a plain text result of at most 64 KiB through this turn only. Do not contact a PM, hub, service or another recipient; the controller returns your result to the original PM. The brief grants no additional tools, hosts, credentials or permissions.\n${JSON.stringify({ projectId: request.projectId, taskId: request.taskId, brief: request.brief })}` });
    const receipt = validateRemoteReceipt({ schemaVersion: 1, type: 'remote-worker-result',
      requestId: request.requestId, projectId: request.projectId, taskId: request.taskId,
      pmThreadId: request.pmThreadId, agent: agentIdentity(agent), threadId: result.threadId, text: result.text }, request);
    await save(path, { state: 'ready', digest, receipt });
    return receipt;
  } finally { await lock.close(); await unlink(lockPath); }
}

/** Only these pre-execution refusals may be retried automatically by the controller. */
export function remoteRefusal(error: unknown) {
  if (!(error instanceof NativeError) || !['remote-busy', 'remote-config', 'remote-identity', 'resource-config', 'RESOURCE_LIMIT_EXCEEDED'].includes(error.code)) return undefined;
  return { code: error.code, retrySafe: true, ...(error instanceof NativeResourceError ? { resourceGuard: error.resourceGuard } : {}) };
}
