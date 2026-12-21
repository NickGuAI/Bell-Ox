import { parseArgs } from 'node:util';
import { belloxHome } from '../artifacts/record.js';
import { NativeError, validateProjectId } from './store.js';

export const WORKER_HELP = `BellOx local worker controller

  bellox worker start --via happyherd --project ID --task ID --provider ENGINE [--json] < brief.txt
  bellox worker result --via happyherd --project ID --task ID [--json]
  bellox worker accept --via happyherd --project ID --task ID [--json]
  bellox worker start --via codex --project ID --task ID [--json] < brief.txt
  bellox worker result --via codex --project ID --task ID [--json]
  bellox worker accept --via codex --project ID --task ID [--json]

Explicit controller actions: start -> result -> accept.
First create the independent PM with bellox setup --independent --project ID
--path ABSOLUTE_PATH. The worker uses that PM's saved workspace.
Keep the same task ID and route for retries and all three actions; tasks cannot
switch routes. Use a new ID for new work. Start reads up to 64 KiB from stdin.
--via happyherd requires --provider on start to select its engine. Even with
--provider codex, this uses HappyHerd; it is not the direct Codex route.
--via codex runs a new one-shot, read-only Codex worker and never takes --provider.
The controller saves its final answer after exit (ready), delivers it to the PM
(delivered), then records explicit acceptance (accepted). No resume or rework.
The direct route's sessionId is the new Codex thread ID. Retries return current state.
Result sends the task's private result back to the same independent PM and
prints the PM's answer. If busy, retry result with the same IDs.
Accept is explicit approval after delivery; HappyHerd archives only the owned worker.
Result and accept take neither --provider nor stdin. The PM stays read-only;
it does not start workers or approve results automatically. No default fallback.
Records live under BELLOX_HOME_DIR (default ~/.bellox). Independent setup and
PM commands remain independent of HappyHerd.`;

export interface WorkerIO {
  home?: string;
  readStdin?: () => Promise<string>;
  print?: (text: string) => void;
  error?: (text: string) => void;
}

export const MAX_BRIEF_BYTES = 64 * 1024;

export async function readWorkerBrief(input: AsyncIterable<string | Buffer> = process.stdin): Promise<string> {
  if (input === process.stdin && process.stdin.isTTY) {
    throw new NativeError('usage', 'Pipe a brief to bellox worker start through stdin.');
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of input) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_BRIEF_BYTES) throw new NativeError('usage', 'The stdin brief exceeds the 64 KiB limit.');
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
    let parsed;
    try {
      parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
        via: { type: 'string' }, project: { type: 'string' }, task: { type: 'string' },
        provider: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      } });
    } catch { throw new NativeError('usage', 'Invalid worker arguments. Run bellox worker --help.'); }
    const { values, positionals, tokens } = parsed;
    const options = tokens.filter(token => token.kind === 'option').map(token => token.name);
    const action = positionals[1];
    if (positionals[0] !== 'worker' || positionals.length > 2
      || new Set(options).size !== options.length
      || (action !== undefined && action !== 'start' && action !== 'result' && action !== 'accept')) {
      throw new NativeError('usage', 'Use bellox worker start, result or accept. Run bellox worker --help.');
    }
    if (values.help) {
      print(json ? JSON.stringify({ help: WORKER_HELP }) : WORKER_HELP);
      return 0;
    }
    if (!action || (values.via !== 'happyherd' && values.via !== 'codex') || !values.project || !values.task) {
      throw new NativeError('usage', 'Select start, result or accept with --via happyherd|codex --project ID --task ID.');
    }
    validateProjectId(values.project);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(values.task)) {
      throw new NativeError('usage', 'Task ID must be 1–128 letters, digits, dots, dashes or underscores, starting with a letter or digit.');
    }
    if (values.via === 'codex' && values.provider !== undefined) {
      throw new NativeError('usage', 'Direct Codex workers do not take --provider. Use --via codex alone.');
    }
    if (action === 'start' && values.via === 'happyherd') {
      if (!values.provider || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(values.provider)) {
        throw new NativeError('usage', 'Worker start requires --provider ENGINE for HappyHerd (for example, codex).');
      }
    } else if (values.provider !== undefined) {
      throw new NativeError('usage', 'Worker result and accept do not take --provider or stdin.');
    }
    const home = io.home ?? belloxHome();
    if (action === 'start') {
      const brief = await (io.readStdin ?? readWorkerBrief)();
      if (Buffer.byteLength(brief, 'utf8') > MAX_BRIEF_BYTES) throw new NativeError('usage', 'The stdin brief exceeds the 64 KiB limit.');
      if (!brief.trim() || brief.includes('\0')) throw new NativeError('usage', 'Provide a non-empty text brief through stdin, without NUL bytes.');
      const { startHappyHerdWorker, startCodexWorker } = await import('./happyherdWorker.js');
      const result = values.via === 'codex'
        ? await startCodexWorker({ home, projectId: values.project, taskId: values.task, brief })
        : await startHappyHerdWorker({ home, projectId: values.project, taskId: values.task, provider: values.provider!, brief });
      print(json ? JSON.stringify({ schemaVersion: 1, type: 'worker-start', via: values.via, ...result })
        : `Worker ${result.taskId} for project ${result.projectId}: ${result.sessionId} (${result.status}${result.reused ? ', reused' : ''})`);
    } else {
      const { finishHappyHerdWorker, finishCodexWorker } = await import('./happyherdWorker.js');
      const result = values.via === 'codex'
        ? await finishCodexWorker({ home, projectId: values.project, taskId: values.task, action })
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
    (json ? print : error)(json ? JSON.stringify({ error: message, code }) : message);
    return code === 'usage' ? 2 : 1;
  }
}
