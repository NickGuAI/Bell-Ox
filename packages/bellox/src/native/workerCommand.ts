import { parseArgs } from 'node:util';
import { belloxHome } from '../artifacts/record.js';
import { NativeError, validateProjectId } from './store.js';

export const WORKER_HELP = `BellOx worker controller

  bellox worker writes --project ID --allow|--deny
  bellox worker start --via codex|claude --project ID --task ID [--write-file RELATIVE_FILE ...] < brief.txt
  bellox worker revise --via codex|claude --project ID --task ID --revision ID < corrections.txt

Writes are opt-in for the registered workspace, use exact relative files and require
the bound owner. macOS/Linux require /usr/bin/python3; existing parent directories,
UTF-8 files up to 64 KiB,
no deletion, links, hidden paths or commands. Revisions retain the original files.

  bellox worker start --via happyherd --project ID --task ID --provider ENGINE [--json] < brief.txt
  bellox worker result --via happyherd --project ID --task ID [--json]
  bellox worker accept --via happyherd --project ID --task ID [--json]
  bellox worker start --via codex --project ID --task ID [--json] < brief.txt
  bellox worker result --via codex --project ID --task ID [--json]
  bellox worker accept --via codex --project ID --task ID [--json]
  bellox worker start --via claude --project ID --task ID [--json] < brief.txt
  bellox worker result --via claude --project ID --task ID [--json]
  bellox worker accept --via claude --project ID --task ID [--json]

  bellox worker start --via ssh --target ID --project ID --task ID [--json] < brief.txt
  bellox worker result --via ssh --target ID --project ID --task ID [--json]
  bellox worker accept --via ssh --target ID --project ID --task ID [--json]

--via ssh is opt-in: private native/remote.json must contain targets[ID] on the
controller and agents[agentId] on the destination. Both pin hostname, user,
path, provider (codex or claude), and an existing native threadId: the Codex
thread ID, or the Claude Code session ID started in that path. A target also
pins sshHost. Example shape (replace every placeholder with an authorized selection):
{"schemaVersion":1,"targets":{"chosen":{"sshHost":"host.example","agentId":"worker","hostname":"host","user":"operator","path":"/work/project","provider":"codex","threadId":"00000000-0000-0000-0000-000000000003"}}}
The destination's agents.worker has the same fields except sshHost. The
destination refuses before running anything when its entry is missing or any
field differs, the provider included. Directories must be private (0700),
configuration 0600. Configuration is operator-owned; comments and briefs cannot
define targets, engines, commands, credentials or permissions.
The destination needs this BellOx CLI and the named engine on the PATH that an
SSH command sees there, already signed in. Use a BellOx with Claude Code support
on both machines: an older one rejects a claude request and leaves it uncertain.
Both engines resume that one thread read-only; no permissions are widened.
OpenSSH uses existing keys/agent and known hosts, strict host checking, no
forwarding, and no interactive login. Custom SSH config/ProxyCommand is ignored.
A fixed one-shot command (worker remote-run --json) reads the request on stdin;
it resumes only the opted-in agent, saves a bounded result and exits. No service.
Resource admission uses each machine's settings.json and existing CPU/RAM policy.
No connection or engine failure falls back to another machine or provider.

Explicit controller actions: start -> result -> accept.
First create the independent PM with bellox setup --independent --project ID
--path ABSOLUTE_PATH. The worker uses that PM's saved workspace.
Keep the same task ID and route for retries and all three actions; tasks cannot
switch routes. Use a new ID for new work. Start reads up to 64 KiB from stdin.
--via happyherd requires --provider on start to select its engine. Even with
--provider codex, this uses HappyHerd; it is not the direct Codex route.
--via codex runs a new scoped, read-only Codex worker and never takes --provider.
--via claude runs a new scoped, read-only Claude Code worker and never takes --provider.
The controller saves its final answer after exit (ready), delivers it to the PM
(delivered), then records explicit acceptance (accepted). The Hub controller may
resume the original native worker for concrete corrections before acceptance;
accepted work and uncertain effects are never replayed.
The direct route's sessionId is the new native session ID. Retries return current state.
Result sends the task's private result back to the same independent PM and
prints the PM's answer. If busy, retry result with the same IDs.
Accept is explicit approval after delivery; HappyHerd archives only the owned worker.
Result and accept take neither --provider nor stdin. The PM stays read-only;
the controller performs starts and acceptance from explicit decisions. No default fallback.
Records live under BELLOX_HOME_DIR (default ~/.bellox). Independent setup and
PM commands remain independent of HappyHerd.`;

export interface WorkerIO {
  home?: string;
  readStdin?: () => Promise<string>;
  print?: (text: string) => void;
  error?: (text: string) => void;
}

export const MAX_BRIEF_BYTES = 64 * 1024;

export async function readWorkerBrief(input: AsyncIterable<string | Buffer> = process.stdin, limit = MAX_BRIEF_BYTES): Promise<string> {
  if (input === process.stdin && process.stdin.isTTY) {
    throw new NativeError('usage', 'Pipe a brief to bellox worker start through stdin.');
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of input) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > limit) throw new NativeError('usage', limit === MAX_BRIEF_BYTES ? 'The stdin brief exceeds the 64 KiB limit.' : 'Remote stdin exceeds the request size limit.');
    chunks.push(buffer);
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); }
  catch { throw new NativeError('usage', 'The stdin brief must contain valid UTF-8 text.'); }
}

/** Route before legacy logging, auth, daemon initialization or service dispatch. */
export async function handleWorkerCommand(args: readonly string[], io: WorkerIO = {}): Promise<number> {
  const print = io.print ?? console.log;
  const error = io.error ?? console.error;
  const separator = args.indexOf('--');
  const json = (separator < 0 ? args : args.slice(0, separator)).includes('--json');
  try {
    // Exact internal command only. No host, executable or workspace options.
    if (args[0] === 'worker' && args[1] === 'remote-run') {
      if (args.length !== 3 || args[2] !== '--json') throw new NativeError('usage', 'Remote execution requires its fixed JSON command.');
      const { executeRemoteAgent, remoteRefusal, validateRemoteRequest } = await import('./remoteAgent.js');
      const { REMOTE_LIMIT } = await import('./remoteConfig.js');
      const text = await (io.readStdin ?? (() => readWorkerBrief(process.stdin, REMOTE_LIMIT)))();
      if (Buffer.byteLength(text) > REMOTE_LIMIT) throw new NativeError('usage', 'Remote stdin exceeds the request size limit.');
      const request = validateRemoteRequest(JSON.parse(text));
      try { print(JSON.stringify(await executeRemoteAgent(io.home ?? belloxHome(), request))); return 0; }
      catch (cause) {
        const refusal = remoteRefusal(cause);
        if (!refusal) throw cause;
        print(JSON.stringify({ schemaVersion: 1, type: 'remote-worker-refused', requestId: request.requestId, ...refusal }));
        return 1;
      }
    }
    let parsed;
    try {
      parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
        'write-file': { type: 'string', multiple: true }, allow: { type: 'boolean' }, deny: { type: 'boolean' }, revision: { type: 'string' },
        via: { type: 'string' }, project: { type: 'string' }, task: { type: 'string' },
        provider: { type: 'string' }, target: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      } });
    } catch { throw new NativeError('usage', 'Invalid worker arguments. Run bellox worker --help.'); }
    const { values, positionals, tokens } = parsed;
    const options = tokens.filter(token => token.kind === 'option').map(token => token.name).filter(name => name !== 'write-file');
    const action = positionals[1];
    if (positionals[0] !== 'worker' || positionals.length > 2
      || new Set(options).size !== options.length
      || (action !== undefined && action !== 'start' && action !== 'result' && action !== 'accept' && action !== 'writes' && action !== 'revise')) {
      throw new NativeError('usage', 'Use bellox worker start, result or accept. Run bellox worker --help.');
    }
    if (values.help) {
      print(json ? JSON.stringify({ help: WORKER_HELP }) : WORKER_HELP);
      return 0;
    }
    const home = io.home ?? belloxHome();
    if (action === 'writes') {
      if (!values.project || values.allow === values.deny || options.some(name => !['project', 'allow', 'deny', 'json'].includes(name)) || values['write-file']) {
        throw new NativeError('usage', 'Use worker writes --project ID --allow or --deny.');
      }
      validateProjectId(values.project);
      const { setWorkerWrites } = await import('./workerWrites.js');
      await setWorkerWrites(home, values.project, values.allow === true);
      print(json ? JSON.stringify({ projectId: values.project, writes: values.allow === true }) : `Project worker writes ${values.allow ? 'enabled' : 'disabled'}.`);
      return 0;
    }
    if (values.allow !== undefined || values.deny !== undefined
      || (values['write-file'] && (action !== 'start' || !['codex', 'claude'].includes(values.via ?? '')))
      || (values.revision !== undefined && action !== 'revise')) throw new NativeError('usage', 'Write selection is only available when starting a local native worker.');
    if (!action || (values.via !== 'happyherd' && values.via !== 'codex' && values.via !== 'claude' && values.via !== 'ssh') || !values.project || !values.task) {
      throw new NativeError('usage', 'Select start, result or accept with --via happyherd|codex|claude|ssh --project ID --task ID.');
    }
    if (values.via === 'ssh') {
      if (!values.target || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(values.target)) throw new NativeError('usage', 'SSH requires --target ID from private native/remote.json.');
    } else if (values.target !== undefined) throw new NativeError('usage', '--target requires --via ssh.');
    validateProjectId(values.project);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(values.task)) {
      throw new NativeError('usage', 'Task ID must be 1–128 letters, digits, dots, dashes or underscores, starting with a letter or digit.');
    }
    if (values.via !== 'happyherd' && values.provider !== undefined) {
      throw new NativeError('usage', values.via === 'ssh' ? 'SSH uses the provider pinned in its explicit agent selection; do not pass --provider.' : `Direct ${values.via === 'claude' ? 'Claude Code' : 'Codex'} workers do not take --provider. Use --via ${values.via} alone.`);
    }
    if (action === 'start' && values.via === 'happyherd') {
      if (!values.provider || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(values.provider)) {
        throw new NativeError('usage', 'Worker start requires --provider ENGINE for HappyHerd (for example, codex).');
      }
    } else if (values.provider !== undefined) {
      throw new NativeError('usage', 'Worker result and accept do not take --provider or stdin.');
    }
    if (action === 'revise') {
      if (!values.revision || !['codex', 'claude'].includes(values.via)) throw new NativeError('usage', 'Revisions require a native provider and --revision ID.');
      const { reviseCodexWorker, reviseClaudeWorker } = await import('./happyherdWorker.js');
      const { workerWriteContext } = await import('./workerWrites.js');
      const revise = values.via === 'claude' ? reviseClaudeWorker : reviseCodexWorker;
      const result = await revise({ home, projectId: values.project, taskId: values.task, revisionId: values.revision,
        brief: await (io.readStdin ?? readWorkerBrief)(), writeContext: () => workerWriteContext(home) });
      print(json ? JSON.stringify(result) : `Worker ${result.taskId}: ${result.status}`);
      return 0;
    }
    if (action === 'start') {
      const brief = await (io.readStdin ?? readWorkerBrief)();
      if (Buffer.byteLength(brief, 'utf8') > MAX_BRIEF_BYTES) throw new NativeError('usage', 'The stdin brief exceeds the 64 KiB limit.');
      if (!brief.trim() || brief.includes('\0')) throw new NativeError('usage', 'Provide a non-empty text brief through stdin, without NUL bytes.');
      const { startHappyHerdWorker, startCodexWorker, startClaudeWorker, startRemoteWorker } = await import('./happyherdWorker.js');
      const { workerWriteContext } = await import('./workerWrites.js');
      const writes = values['write-file'] ? { writeFiles: values['write-file'], writeContext: () => workerWriteContext(home) } : {};
      const result = values.via === 'ssh'
        ? await startRemoteWorker({ home, projectId: values.project, taskId: values.task, brief, target: values.target! })
        : values.via === 'codex'
        ? await startCodexWorker({ home, projectId: values.project, taskId: values.task, brief, ...writes })
        : values.via === 'claude'
        ? await startClaudeWorker({ home, projectId: values.project, taskId: values.task, brief, ...writes })
        : await startHappyHerdWorker({ home, projectId: values.project, taskId: values.task, provider: values.provider!, brief });
      print(json ? JSON.stringify({ schemaVersion: 1, type: 'worker-start', via: values.via, ...result })
        : `Worker ${result.taskId} for project ${result.projectId}: ${result.sessionId} (${result.status}${result.reused ? ', reused' : ''})`);
    } else {
      const { finishHappyHerdWorker, finishCodexWorker, finishClaudeWorker, finishRemoteWorker } = await import('./happyherdWorker.js');
      const result = values.via === 'ssh'
        ? await finishRemoteWorker({ home, projectId: values.project, taskId: values.task, action, target: values.target! })
        : values.via === 'codex'
        ? await finishCodexWorker({ home, projectId: values.project, taskId: values.task, action })
        : values.via === 'claude'
        ? await finishClaudeWorker({ home, projectId: values.project, taskId: values.task, action })
        : await finishHappyHerdWorker({ home, projectId: values.project, taskId: values.task, action });
      const summary = `Worker ${result.taskId} for project ${result.projectId}: ${result.sessionId} (${result.status})`;
      print(json ? JSON.stringify({ schemaVersion: 1, type: `worker-${action}`, via: values.via, ...result })
        : action === 'result' ? result.text ?? summary : summary);
    }
    return 0;
  } catch (cause) {
    // Only the contract's NativeError is safe to show; never echo raw diagnostics or input.
    const code = cause instanceof NativeError ? cause.code : 'failed';
    const message = cause instanceof NativeError ? cause.message : 'Worker command failed. Check the saved task before retrying.';
    const { NativeResourceError } = await import('./resource.js');
    const details = cause instanceof NativeResourceError ? { retryable: true, resourceGuard: cause.resourceGuard } : {};
    (json ? print : error)(json ? JSON.stringify({ error: message, code, ...details }) : message);
    return code === 'usage' ? 2 : 1;
  }
}
