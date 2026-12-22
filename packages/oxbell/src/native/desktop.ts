import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { NativeError, type NativeSession } from './store.js';
import { selectNativeProvider } from './claudeProvider.js';

export interface DesktopRegistration {
  threadId: string;
  name: string;
  history: 'listed' | 'not-listed' | 'unverified';
  status?: 'registered' | 'unsupported' | 'unavailable';
  reason?: string;
  // A history API response is not evidence of a rendered desktop session.
  desktopVerified: false;
}

export type DesktopRegistrar = (session: NativeSession) => Promise<DesktopRegistration>;

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Name the existing thread through the provider API; never fork or edit its storage.
 * Uses the same ambient Codex authentication home as nativeSessionRunner. The caller must arrange
 * for that profile to be the one used by the desktop app.
 * sessions.ts owns resource admission immediately before calling this transport.
 * Protocol: https://developers.openai.com/codex/app-server/
 */
export const registerCodexDesktop: DesktopRegistrar = async session => {
  selectNativeProvider('codex', session);
  const name = session.role === 'oldblue' ? 'OldBlue' : `PM: ${session.projectId}`;
  if (!/^[a-zA-Z0-9_-]{1,256}$/.test(session.threadId)
    || !isAbsolute(session.path) || /[\r\n\0]/.test(session.path)
    || (session.role === 'pm' && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(session.projectId ?? ''))) {
    throw new NativeError('desktop-invalid-session', 'Cannot name an invalid native session. Its record has been kept.');
  }

  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
        cwd: session.path, shell: false, detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      reject(new NativeError('desktop-unavailable', 'Could not start Codex app-server. The saved native session has been kept.'));
      return;
    }

    let settled = false;
    let closed = false;
    let pending = '';
    let bytes = 0;
    let id = 0;
    let stage: 'initialize' | 'read' | 'name' | 'verify' | 'list' = 'initialize';
    let result: DesktopRegistration | undefined;
    const cursors = new Set<string>();
    const timer = setTimeout(() => fail('desktop-timeout', 'Codex desktop registration timed out. Retry setup with the same native profile.'), 30_000);

    function fail(code: string, message: string) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!closed) {
        try {
          if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch { child.kill('SIGKILL'); }
      }
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      reject(new NativeError(code, message));
    }

    function send(message: unknown) {
      if (!settled) child.stdin!.write(`${JSON.stringify(message)}\n`);
    }

    function request(next: typeof stage, method: string, params: unknown) {
      stage = next;
      send({ id: ++id, method, params });
    }

    function list(cursor?: string) {
      // Omit sourceKinds deliberately: a broadened list would conceal the exec
      // filtering problem in the app's default history. Never rewrite source.
      request('list', 'thread/list', {
        cwd: session.path, searchTerm: name, modelProviders: [], limit: 100,
        ...(cursor ? { cursor } : {}),
      });
    }

    function consume(line: string) {
      if (settled || !line.trim()) return;
      let message: unknown;
      try { message = JSON.parse(line); }
      catch { fail('desktop-protocol', 'Codex app-server returned malformed metadata.'); return; }
      if (!record(message)) { fail('desktop-protocol', 'Codex app-server returned malformed metadata.'); return; }
      if (!('id' in message) && typeof message.method === 'string' && message.method !== 'error') return;
      if (message.error || message.method === 'error') {
        // Do not echo provider diagnostics, thread previews, paths or account data.
        fail(record(message.error) && message.error.code === -32601 ? 'desktop-unsupported' : 'desktop-unavailable', `Codex desktop ${stage} failed. Check app-server support and the native profile; the saved session has been kept.`);
        return;
      }
      if (result || message.id !== id || !record(message.result) || 'method' in message) {
        fail('desktop-protocol', 'Codex app-server returned an unexpected metadata response.'); return;
      }
      const value = message.result;
      if (stage === 'initialize') {
        send({ method: 'initialized', params: {} });
        request('read', 'thread/read', { threadId: session.threadId, includeTurns: false });
      } else if (stage === 'read' || stage === 'verify') {
        const thread = value.thread;
        if (!record(thread) || thread.id !== session.threadId || thread.cwd !== session.path) {
          fail('desktop-thread-mismatch', 'Codex returned a different thread or workspace. The saved session has been kept.'); return;
        }
        if (thread.name === name) list();
        else if (stage === 'read') request('name', 'thread/name/set', { threadId: session.threadId, name });
        else fail('desktop-name-mismatch', 'Codex did not retain the requested name. Retry setup with the same native profile.');
      } else if (stage === 'name') {
        request('verify', 'thread/read', { threadId: session.threadId, includeTurns: false });
      } else {
        if (!Array.isArray(value.data) || value.data.some(item => !record(item) || typeof item.id !== 'string')
          || (value.nextCursor !== null && typeof value.nextCursor !== 'string')) {
          fail('desktop-protocol', 'Codex app-server returned malformed history metadata.'); return;
        }
        const found = value.data.find(item => item.id === session.threadId);
        if (found && (found.name !== name || found.cwd !== session.path)) {
          fail('desktop-thread-mismatch', 'Codex history disagrees with the saved thread name or workspace.'); return;
        }
        if (!found && value.nextCursor !== null) {
          const cursor = value.nextCursor as string;
          if (!cursor || cursors.has(cursor) || cursors.size >= 20) {
            fail('desktop-history-incomplete', 'Could not finish checking Codex history. Desktop visibility is unverified.'); return;
          }
          cursors.add(cursor);
          list(cursor);
          return;
        }
        result = { threadId: session.threadId, name, history: found ? 'listed' : 'not-listed', desktopVerified: false };
        child.stdin!.end();
      }
    }

    function count(chunk: string) {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 4 * 1024 * 1024) fail('desktop-output-limit', 'Codex desktop metadata exceeded the size limit.');
    }

    child.on('error', () => fail('desktop-unavailable', 'Could not start Codex app-server. The saved session has been kept.'));
    for (const stream of [child.stdin!, child.stdout!, child.stderr!]) {
      stream.on('error', () => fail('desktop-unavailable', 'Could not communicate with Codex app-server. The saved session has been kept.'));
    }
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      if (settled) return;
      count(chunk);
      if (settled) return;
      pending += chunk;
      let end: number;
      while (!settled && (end = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        consume(line);
      }
    });
    child.stderr!.on('data', (chunk: string) => { if (!settled) count(chunk); });
    child.on('close', (code, signal) => {
      closed = true;
      if (settled) return;
      if (code !== 0 || signal) { fail('desktop-unavailable', 'Codex app-server exited unsuccessfully. The saved session has been kept.'); return; }
      consume(pending);
      if (settled) return;
      if (!result) { fail('desktop-incomplete', 'Codex desktop registration ended before verification.'); return; }
      settled = true;
      clearTimeout(timer);
      resolve(result);
    });
    request('initialize', 'initialize', { clientInfo: { name: 'oxbell', version: '1.0.0' } });
  });
};
