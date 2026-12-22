import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { NativeProvider } from './claudeProvider.js';
import { NativeError } from './store.js';

export const REMOTE_LIMIT = 512 * 1024;
export const remoteId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);
export const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export interface RemoteAgent {
  agentId: string;
  hostname: string;
  user: string;
  path: string;
  /** The engine both machines name; the destination runs only this one. */
  provider: NativeProvider;
  threadId: string;
}
export interface RemoteTarget extends RemoteAgent { sshHost: string; }
const fields = ['agentId', 'hostname', 'user', 'path', 'provider', 'threadId'];
export function validateRemoteAgent(value: unknown, target = false): RemoteAgent {
  if (!record(value) || Object.keys(value).some(key => ![...fields, ...(target ? ['sshHost'] : [])].includes(key))
    || !remoteId(value.agentId) || !remoteId(value.hostname) || !remoteId(value.user)
    || typeof value.path !== 'string' || value.path.length > 4096 || !isAbsolute(value.path) || /[\0\r\n]/.test(value.path)
    || (value.provider !== 'codex' && value.provider !== 'claude') || typeof value.threadId !== 'string'
    || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.threadId)
    || (target && (typeof value.sshHost !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(value.sshHost)))) {
    throw new NativeError('remote-config', 'Remote selection must name an existing Codex or Claude Code agent (provider codex or claude), its native thread, user, host and absolute workspace.');
  }
  return value as unknown as RemoteAgent;
}
export function agentIdentity(target: RemoteAgent): RemoteAgent {
  return { agentId: target.agentId, hostname: target.hostname, user: target.user,
    path: target.path, provider: target.provider, threadId: target.threadId };
}
export function sameAgent(a: RemoteAgent, b: RemoteAgent): boolean {
  return fields.every(key => a[key as keyof RemoteAgent] === b[key as keyof RemoteAgent]);
}

/** Private operator-owned configuration, never a selector parsed from a comment. */
export async function readRemoteFile(path: string, limit = REMOTE_LIMIT): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || (stat.mode & 0o077)
      || (process.getuid && stat.uid !== process.getuid())) throw new Error();
    const buffer = Buffer.alloc(limit + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const read = await file.read(buffer, bytes, buffer.length - bytes);
      if (!read.bytesRead) break;
      bytes += read.bytesRead;
    }
    if (bytes > limit) throw new Error();
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytes));
  } catch { throw new NativeError('remote-storage', 'Remote records must be bounded private owned regular UTF-8 files.'); }
  finally { await file.close(); }
}
export async function remoteDirectory(path: string): Promise<void> {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077)
    || (process.getuid && stat.uid !== process.getuid())) {
    throw new NativeError('remote-storage', 'Remote configuration requires private owned directories without links.');
  }
}
export async function remoteSelection(home: string, kind: 'targets', name: string): Promise<RemoteTarget>;
export async function remoteSelection(home: string, kind: 'agents', name: string): Promise<RemoteAgent>;
export async function remoteSelection(home: string, kind: 'targets' | 'agents', name: string): Promise<RemoteAgent | RemoteTarget> {
  if (!remoteId(name)) throw new NativeError('usage', 'Select a safe configured remote target ID.');
  try {
    if (!isAbsolute(home) || await realpath(home) !== home) throw new Error();
    await remoteDirectory(join(home, 'native'));
    const config: unknown = JSON.parse(await readRemoteFile(join(home, 'native', 'remote.json')));
    if (!record(config) || config.schemaVersion !== 1 || !record(config[kind])
      || !Object.hasOwn(config[kind], name)) throw new Error();
    const value = validateRemoteAgent(config[kind][name], kind === 'targets');
    if (kind === 'agents' && value.agentId !== name) throw new Error();
    return value;
  } catch (error) {
    if (error instanceof NativeError) throw error;
    throw new NativeError('remote-config', 'Remote target is not explicitly configured in private native/remote.json. No connection was attempted.');
  }
}
