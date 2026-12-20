/** Real CLI/client routes with synthetic account, daemon and provider boundaries. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Server } from 'socket.io';
import { decodeBase64, decryptLegacy, encodeBase64, encryptLegacy } from '../../api/encryption';
import { roleName, rolePaths } from '../../memory/roles';
import { setupIdentity } from '../../terminalSetup/identity';
import { createGwscli } from '../../google/gwscli';
import type { HubWatchDependencies } from '../../commands/hubWatch';

const cli = fileURLToPath(new URL('../../../bin/bellox.mjs', import.meta.url));
const networkGuard = fileURLToPath(new URL('../../../../../scripts/e2e-network-guard.cjs', import.meta.url));
const gwscli = fileURLToPath(new URL('./gwscli.mjs', import.meta.url));
const token = 'synthetic-pm-fixture-account';
export const PROJECT_ID = 'fixture-project';
export const SESSION_ID = 'fixture-session';
export const PROJECT_NAME = 'Fixture Project';
const MACHINE_ID = 'fixture-machine';

export type CliResult = { code: number | null; stdout: string; stderr: string };
type Request = { method: string; path: string; body: Record<string, unknown> };
type Rpc = { method: string; params: unknown };

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Fixture process did not stop')); }, 5_000);
    child.once('close', () => { clearTimeout(timer); resolve(); });
    child.kill('SIGTERM');
  });
}

export class BuiltCliFixture {
  root = '';
  home = '';
  workspace = '';
  google = '';
  url = '';
  denyProject = false;
  launches = 0;
  provider: ChildProcess | undefined;
  requests: Request[] = [];
  rpcs: Rpc[] = [];
  unexpected: string[] = [];
  repliesEnabled = false;
  watchSends = 0;
  /** Optional account catalog for the OldBlue delivered-request contract tests. */
  projectCatalog: Record<string, unknown>[] | undefined;
  denyProjectCreate = false;
  loseProjectCreateResponse = false;
  private watchAnswer = '';
  private secret: Uint8Array = new Uint8Array(32);
  private active = false;
  private projectId: string | null = null;
  private metadata: Record<string, unknown> = {};
  private commands = new Set<ChildProcess>();
  private http = createServer((request, response) => {
    void this.request(request, response).catch(error => {
      this.unexpected.push(error instanceof Error ? error.message : String(error));
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'PM fixture rejected request' }));
    });
  });
  private io = new Server(this.http, { path: '/v1/updates' });

  async start(): Promise<this> {
    this.root = await mkdtemp(join(tmpdir(), 'bellox-pm-cli-'));
    this.home = join(this.root, 'home', '.bellox');
    this.workspace = join(this.root, 'workspace');
    this.google = join(this.root, 'google');
    await Promise.all([this.home, this.workspace, this.google, join(this.root, 'bin'), join(this.root, 'tmp')]
      .map(folder => mkdir(folder, { recursive: true })));
    await writeFile(join(this.google, 'document.json'), JSON.stringify({ documentId: 'fixture-hub', revisionId: '1', tabs: [] }));
    const launcher = join(this.root, 'bin', 'gwscli');
    await writeFile(launcher, `#!${process.execPath}\nimport(${JSON.stringify(pathToFileURL(gwscli).href)});\n`);
    await chmod(launcher, 0o755);
    this.io.use((socket, next) => next(socket.handshake.auth.token === token ? undefined : new Error('Invalid fixture authentication')));
    this.io.on('connection', socket => socket.on('rpc-call', (payload: { method: string; params: string }, ack: (value: unknown) => void) => {
      void this.rpc(payload).then(result => ack({ ok: true, result: this.seal(result) })).catch(error => {
        this.unexpected.push(error instanceof Error ? error.message : String(error));
        ack({ ok: false, error: 'PM fixture rejected RPC' });
      });
    }));
    await new Promise<void>(resolve => this.http.listen(0, '127.0.0.1', resolve));
    const address = this.http.address();
    assert.ok(address && typeof address !== 'string');
    this.url = `http://127.0.0.1:${address.port}`;
    // The production writer makes a new synthetic account in this temporary
    // home. Only its loopback fixture returns the synthetic authentication token.
    await setupIdentity({ homeDir: this.home, serverUrl: this.url });
    const recovery = JSON.parse(await readFile(join(this.home, 'account-recovery.json'), 'utf8')) as { secret: string };
    this.secret = decodeBase64(recovery.secret);
    await writeFile(join(this.home, 'daemon.state.json'), JSON.stringify({ pid: process.pid, httpPort: address.port }));
    await mkdir(join(this.home, 'google'));
    await writeFile(join(this.home, 'google', 'hub.json'), JSON.stringify({ account: 'owner@example.com', id: 'fixture-hub', filled: true }));
    return this;
  }

  private env(): NodeJS.ProcessEnv {
    return {
      HOME: join(this.root, 'home'), USERPROFILE: join(this.root, 'home'), BELLOX_HOME_DIR: this.home,
      HAPPYHERD_SERVER_URL: this.url, HAPPYHERD_VARIANT: 'stable',
      PATH: [join(this.root, 'bin'), dirname(process.execPath)].join(delimiter),
      TMPDIR: join(this.root, 'tmp'), TMP: join(this.root, 'tmp'), TEMP: join(this.root, 'tmp'),
      XDG_CONFIG_HOME: join(this.root, 'config'), XDG_CACHE_HOME: join(this.root, 'cache'),
      NO_PROXY: '127.0.0.1,localhost,::1', FAKE_GWSCLI_DIR: this.google,
      NODE_OPTIONS: `--require ${JSON.stringify(networkGuard)}`,
      BELLOX_NETWORK_LOG: join(this.root, 'network.jsonl'),
    };
  }

  async run(args: string[], program = cli, timeoutMs = 30_000): Promise<CliResult> {
    const child = spawn(process.execPath, ['--no-warnings', '--no-deprecation', program, ...args], {
      cwd: this.workspace, env: this.env(), stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.commands.add(child);
    return new Promise<CliResult>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
      const timer = setTimeout(() => {
        void stop(child).then(() => reject(new Error(`CLI timed out: ${args.join(' ')}`)), reject);
      }, timeoutMs);
      child.once('error', error => { clearTimeout(timer); this.commands.delete(child); reject(error); });
      child.once('close', code => {
        clearTimeout(timer);
        this.commands.delete(child);
        if ((stdout + stderr).includes(token)) return reject(new Error('CLI exposed the synthetic account token'));
        resolve({ code, stdout, stderr });
      });
    });
  }

  async json(args: string[]) {
    const result = await this.run(['pm', ...args, '--json']);
    return { ...result, report: JSON.parse(result.stdout) };
  }

  create() { return this.json(['create', '--project', PROJECT_ID, '--path', this.workspace]); }

  enableProjectCatalog(existing = false, ambiguous = false) {
    const raw = { id: PROJECT_ID, metadata: this.seal({ name: PROJECT_NAME, kind: 'work' }), metadataVersion: 1, dataEncryptionKey: null };
    this.projectCatalog = existing ? [raw, ...(ambiguous ? [{ ...raw, id: 'other-fixture-project' }] : [])] : [];
  }

  /** A scripted PM process answers; the real Python watcher owns Google posting. */
  async enableWatchReply(): Promise<void> {
    this.repliesEnabled = true;
    await writeFile(join(this.google, 'replies-enabled'), 'fixture only');
    const file = join(this.google, 'document.json');
    const document = JSON.parse(await readFile(file, 'utf8'));
    document.tabs[0].documentTab.commentAnchors = { 'fixture-anchor': {} };
    document.comments = [{ commentId: 'fixture-thread', anchorId: 'fixture-anchor', status: 'OPEN',
      headPost: { postId: 'fixture-human', content: 'Please explain "Reviewer-agent:" in the output.',
        author: { displayName: 'Fixture owner' }, createTime: '2026-01-01T00:00:00Z' } }];
    await writeFile(file, JSON.stringify(document));
  }

  watchGoogle() {
    return createGwscli({ account: 'owner@example.com', executable: join(this.root, 'bin', 'gwscli'), env: this.env() });
  }

  async replyFromProvider(request: Parameters<HubWatchDependencies['send']>[0], marked = false) {
    assert.ok(this.repliesEnabled && this.provider);
    assert.equal(request.sessionId, SESSION_ID);
    this.watchSends += 1;
    this.watchAnswer = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Fixture PM did not answer')), 5_000);
      this.provider!.once('message', (reply: { text?: string; error?: string }) => {
        clearTimeout(timer);
        if (reply.error || !reply.text) reject(new Error(reply.error ?? 'Missing fixture reply'));
        else resolve(reply.text);
      });
      this.provider!.send({ text: request.text, marked });
    });
    return { schemaVersion: 1 as const, type: 'session-message' as const, success: true as const,
      status: 'queued' as const, sessionId: SESSION_ID, messageId: request.messageId, seq: 10 };
  }

  inspectWatchReply() {
    return { messages: [{ seq: 11, key: 'session:agent:pm-reply', role: 'Assistant' as const, text: this.watchAnswer }] };
  }

  async calls(): Promise<string[][]> {
    return (await readFile(join(this.google, 'calls.jsonl'), 'utf8').catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    })).split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
  }

  async networkAttempts(): Promise<string> {
    return readFile(join(this.root, 'network.jsonl'), 'utf8');
  }

  async close(): Promise<void> {
    try {
      await Promise.all([...this.commands, ...(this.provider ? [this.provider] : [])].map(stop));
    } finally {
      await new Promise<void>(resolve => this.io.close(() => resolve()));
      await rm(this.root, { recursive: true, force: true });
    }
  }

  private seal(value: unknown): string { return encodeBase64(encryptLegacy(value, this.secret)); }

  private rawSession() {
    return { id: SESSION_ID, projectId: this.projectId, seq: 3, createdAt: 1, updatedAt: 2,
      active: this.active, activeAt: 2, metadata: this.seal(this.metadata), metadataVersion: 1,
      agentState: null, agentStateVersion: 0, dataEncryptionKey: null };
  }

  private async request(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url!, this.url || 'http://127.0.0.1');
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) as Record<string, unknown> : {};
    this.requests.push({ method: request.method!, path: url.pathname, body });
    const send = (code: number, value: unknown) => {
      response.writeHead(code, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (request.method === 'POST' && url.pathname === '/v1/auth') {
      assert.equal(typeof body.challenge, 'string');
      assert.equal(typeof body.signature, 'string');
      assert.equal(typeof body.publicKey, 'string');
      return send(200, { success: true, token });
    }
    if (url.pathname.startsWith('/v')) assert.equal(request.headers.authorization, `Bearer ${token}`);
    if (this.projectCatalog && url.pathname === '/v1/projects') {
      if (request.method === 'GET') return send(200, { projects: this.projectCatalog });
      if (request.method === 'POST') {
        if (this.denyProjectCreate) return send(403, { error: 'Project creation forbidden' });
        assert.equal(this.projectCatalog.length, 0, 'Do not create a duplicate Project');
        assert.equal(typeof body.metadata, 'string');
        assert.equal(typeof body.dataEncryptionKey, 'string');
        const raw = { id: PROJECT_ID, ...body, metadataVersion: 1 };
        this.projectCatalog.push(raw);
        return this.loseProjectCreateResponse ? send(500, { error: 'Synthetic lost create receipt' }) : send(200, raw);
      }
    }
    if (request.method === 'GET' && url.pathname === `/v1/projects/${PROJECT_ID}`) {
      return this.denyProject ? send(403, { error: 'Forbidden fixture Project' })
        : this.projectCatalog ? send(this.projectCatalog.length ? 200 : 404, this.projectCatalog[0] ?? {})
          : send(200, { id: PROJECT_ID, metadata: this.seal({ name: PROJECT_NAME, kind: 'work' }), metadataVersion: 1, dataEncryptionKey: null });
    }
    if (request.method === 'POST' && url.pathname === '/create-session') {
      assert.deepEqual(body, { directory: this.workspace, agent: 'codex', approvedNewDirectoryCreation: false,
        commanderId: PROJECT_ID, isSuperSession: true });
      assert.equal(this.launches, 0, 'one Project must not launch a duplicate provider');
      const paths = rolePaths(this.home, PROJECT_ID);
      const role = await readFile(paths.roleFile, 'utf8');
      assert.equal(roleName(role), `${PROJECT_NAME} PM`);
      assert.ok(role.includes(`Your exact reply label is "${PROJECT_NAME.replaceAll(' ', '-')}-PM-agent:"`));
      this.metadata = { path: this.workspace, machineId: MACHINE_ID, flavor: 'codex',
        commanderId: PROJECT_ID, commanderName: `${PROJECT_NAME} PM`, commanderPath: paths.roleFile,
        commanderWorkspace: this.workspace, commanderAgentContextPath: join(paths.root, 'agentcontext'),
        isSuperSession: true, lifecycleState: 'running' };
      // No task is sent at creation. An opt-in watcher test later supplies one
      // synthetic comment; the script reads the installed role, never accounts.
      const script = String.raw`
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        const role = fs.readFileSync(process.argv[1], 'utf8');
        process.on('message', request => {
          try {
            assert.ok(role.includes('Return the answer body only; the watcher adds the label'));
            assert.ok(role.includes('The watcher alone posts'));
            const label = JSON.parse(/Your exact reply label is ("[^"\n]+")./.exec(role)[1]);
            const token = /<bellox-hub-reply id="([^"]+)">/.exec(request.text)[1];
            assert.ok(request.text.includes('BellOx adds the leading ' + label + ' label'));
            assert.ok(request.text.includes('Please explain "Reviewer-agent:" in the output.'));
            const answer = (request.marked ? label + ' ' : '') + 'The quoted marker is ordinary human text.';
            process.send({text: '<bellox-hub-reply id="' + token + '">' + answer + '</bellox-hub-reply>'});
          } catch (error) { process.send({error: error.message}); }
        });
        process.send({ready: true});
      `;
      this.provider = spawn(process.execPath, ['-e', script, paths.roleFile], {
        cwd: this.workspace, env: this.env(), stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Fixture provider did not start')), 5_000);
        this.provider!.once('message', () => { clearTimeout(timer); resolve(); });
        this.provider!.once('error', error => { clearTimeout(timer); reject(error); });
      });
      this.launches += 1;
      this.active = true;
      return send(200, { success: true, sessionId: SESSION_ID, machine: { id: MACHINE_ID, host: 'fixture', platform: process.platform },
        path: this.workspace, settings: { provider: 'codex', model: null, effort: null, permission: null }, commander: null, superSession: true });
    }
    if (request.method === 'GET' && url.pathname === '/v2/sessions') {
      assert.equal(url.searchParams.get('id'), SESSION_ID);
      return send(200, { sessions: this.launches ? [this.rawSession()] : [] });
    }
    if (request.method === 'PATCH' && url.pathname === `/v1/sessions/${SESSION_ID}/project`) {
      assert.equal(body.projectId, PROJECT_ID);
      this.projectId = PROJECT_ID;
      return send(200, { session: { id: SESSION_ID, projectId: this.projectId } });
    }
    if (request.method === 'GET' && url.pathname === '/v1/machines') {
      return send(200, [{ id: MACHINE_ID, seq: 1, createdAt: 1, updatedAt: 2, active: true, activeAt: 2,
        metadata: this.seal({ host: 'fixture', platform: process.platform }), metadataVersion: 1,
        daemonState: null, daemonStateVersion: 0, dataEncryptionKey: null }]);
    }
    if (request.method === 'POST' && url.pathname === '/session-inspect') {
      assert.deepEqual(body, { sessionId: SESSION_ID, limit: 100 });
      return send(200, { schemaVersion: 1, type: 'session-inspection', recent: true, limit: 100,
        session: { id: SESSION_ID, active: this.active, providerRunning: this.active, projectId: this.projectId,
          seq: 3, metadata: this.metadata }, messages: [
          { seq: 1, localId: 'task-1', createdAt: 100, content: { role: 'user', content: { type: 'text', text: 'First fixture task' } } },
          { seq: 2, localId: 'task-2', createdAt: 200, content: { role: 'user', content: { type: 'text', text: 'Latest fixture task' } } },
          { seq: 3, localId: 'answer', createdAt: 300, content: { role: 'agent', content: { type: 'text', text: 'Fixture-Project-PM-agent: Fixture response' } } },
        ] });
    }
    throw new Error(`Unexpected PM request: ${request.method} ${url.pathname}`);
  }

  private async rpc(payload: { method: string; params: string }): Promise<unknown> {
    const params: unknown = decryptLegacy(decodeBase64(payload.params), this.secret);
    this.rpcs.push({ method: payload.method, params });
    if (payload.method === `${MACHINE_ID}:happyherd-side-chat-close-all`) {
      assert.deepEqual(params, { parentSessionId: SESSION_ID });
      return { schemaVersion: 1, type: 'side-chat-close-all', action: 'close-all', success: true,
        parentSessionId: SESSION_ID, total: 0, closed: 0, failed: 0, children: [] };
    }
    if (payload.method === `${SESSION_ID}:killSession`) {
      assert.deepEqual(params, {});
      assert.equal(this.rpcs.at(-2)?.method, `${MACHINE_ID}:happyherd-side-chat-close-all`);
      assert.ok(this.provider);
      await stop(this.provider);
      this.active = false;
      this.metadata.lifecycleState = 'archived';
      return { success: true };
    }
    throw new Error(`Unexpected PM RPC: ${payload.method}`);
  }
}
