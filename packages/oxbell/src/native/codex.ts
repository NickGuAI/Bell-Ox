import { spawn } from 'node:child_process';
import { NativeError } from './store.js';

const TURN_TIMEOUT_MS = 120_000;
const WORKER_TIMEOUT_MS = 30 * 60_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const NATIVE_THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Native 0.179.0 reports these optional-host diagnostics before turn.started.
// Match the whole diagnostic; the missing executable's location is not fixed.
const CODE_MODE_UNAVAILABLE = /^Code Mode is unavailable because (?:code-mode host is disabled|failed to spawn code-mode host [^\r\n]+ host executable was not found)\. Code mode will fail closed; enable `features\.code_mode_host` and install `codex-code-mode-host`\.$/;

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type CodexTurnInput = { cwd: string; prompt: string; threadId?: string; fieldsOnly?: true };
type CodexTurnResult = { threadId: string; text: string };

/** Run one native Codex turn. The caller owns persistence and per-thread serialization. */
export async function runCodexTurn(input: CodexTurnInput): Promise<CodexTurnResult> {
    return runTurn(input, false);
}

/** A separate finite budget for fresh, read-only workers; never resume a role. */
export async function runCodexWorker(input: { cwd: string; prompt: string; fieldsOnly?: true }): Promise<CodexTurnResult> {
    if (!input || 'threadId' in input) {
        throw new NativeError('usage', 'A native Codex worker must start a fresh session.');
    }
    return runTurn(input, true);
}

/** Caller verifies task ownership and serializes this original worker session. */
export async function resumeCodexWorker(input: CodexTurnInput & { threadId: string }): Promise<CodexTurnResult> {
    if (!input || typeof input.threadId !== 'string' || !NATIVE_THREAD_ID.test(input.threadId)) {
        throw new NativeError('usage', 'A worker continuation requires its saved native thread.');
    }
    return runTurn(input, true);
}

async function runTurn(input: CodexTurnInput, worker: boolean): Promise<CodexTurnResult> {
    if (typeof input.cwd !== 'string' || !input.cwd.trim() || input.cwd.includes('\0')
        || typeof input.prompt !== 'string' || !input.prompt.trim()
        || (input.threadId !== undefined && !NATIVE_THREAD_ID.test(input.threadId))) {
        throw new Error('Invalid native Codex turn input.');
    }

    // Keep the prompt off argv and ignore ambient tool/server configuration.
    // These flags apply to both fresh execution and the explicit resume subcommand.
    const args = ['exec', '-s', 'read-only', '--ignore-user-config', '--skip-git-repo-check', '--json'];
    if (input.threadId !== undefined) args.push('resume', input.threadId);
    args.push('-');

    return new Promise((resolve, reject) => {
        let child: ReturnType<typeof spawn>;
        try {
            child = spawn('codex', args, {
                cwd: input.cwd,
                shell: false,
                detached: process.platform !== 'win32',
                stdio: ['pipe', 'pipe', 'pipe'],
            });
        } catch {
            reject(worker ? new NativeError('worker-failed', 'Could not start native Codex.') : new Error('Could not start native Codex.'));
            return;
        }

        let settled = false;
        let closed = false;
        let pending = '';
        let bytes = 0;
        let threadId: string | undefined;
        let started = false;
        let completed = false;
        let answerParts: string[] = [];
        let lastAnswer: string | undefined;
        const timer = setTimeout(() => fail('Native Codex turn timed out.'), worker ? WORKER_TIMEOUT_MS : TURN_TIMEOUT_MS);
        const interrupted = () => fail('Native Codex turn was interrupted.');
        process.once('SIGINT', interrupted);
        process.once('SIGTERM', interrupted);

        function cleanup() {
            clearTimeout(timer);
            process.removeListener('SIGINT', interrupted);
            process.removeListener('SIGTERM', interrupted);
        }

        function fail(message: string, notStarted = false) {
            if (settled) return;
            settled = true;
            cleanup();
            let stopped = closed || notStarted;
            if (!closed) {
                // Kill the one-shot process group so a timed-out tool cannot linger.
                try {
                    if (process.platform !== 'win32' && child.pid) {
                        process.kill(-child.pid, 'SIGKILL');
                        stopped = true;
                    } else stopped = child.kill('SIGKILL') || stopped;
                } catch {
                    // Killing only the parent cannot confirm that its tool group stopped.
                    try { child.kill('SIGKILL'); } catch { /* Keep execution uncertain. */ }
                }
            }
            child.stdin?.destroy();
            child.stdout?.destroy();
            child.stderr?.destroy();
            // Never include provider output, prompt, cwd, IDs, or underlying errors.
            reject(worker && stopped ? new NativeError('worker-failed', message) : new Error(message));
        }

        function consume(line: string) {
            if (settled || !line.trim()) return;
            let event: unknown;
            try {
                event = JSON.parse(line);
            } catch {
                fail('Native Codex emitted malformed output.');
                return;
            }
            if (!record(event) || typeof event.type !== 'string') {
                fail('Native Codex emitted malformed output.');
                return;
            }
            if (event.type === 'error' || event.type === 'turn.failed') {
                fail('Native Codex turn failed.');
                return;
            }
            if (completed) {
                fail('Native Codex emitted an invalid turn sequence.');
                return;
            }
            switch (event.type) {
                case 'thread.started':
                    if (threadId || typeof event.thread_id !== 'string' || !NATIVE_THREAD_ID.test(event.thread_id)) {
                        fail('Native Codex emitted an invalid thread.');
                    } else if (input.threadId !== undefined && event.thread_id !== input.threadId) {
                        fail('Native Codex resumed a different thread.');
                    } else {
                        threadId = event.thread_id;
                    }
                    break;
                case 'turn.started':
                    if (!threadId || started) fail('Native Codex emitted an invalid turn sequence.');
                    else started = true;
                    break;
                case 'item.started':
                case 'item.updated':
                case 'item.completed':
                    if (!record(event.item) || typeof event.item.type !== 'string') {
                        fail('Native Codex emitted malformed output.');
                    } else if (threadId && !started && event.type === 'item.completed'
                        && event.item.type === 'error' && typeof event.item.message === 'string'
                        && CODE_MODE_UNAVAILABLE.exec(event.item.message)?.[0] === event.item.message) {
                        break;
                    } else if (!started) {
                        fail('Native Codex emitted malformed output.');
                    } else if (event.item.type === 'error') {
                        fail('Native Codex turn failed.');
                    } else if (worker && input.fieldsOnly && !['agent_message', 'reasoning'].includes(event.item.type as string)) {
                        // Never deliver tool-derived evidence from the archive's
                        // fields-only task. Ordinary Workers retain their tools.
                        fail('Archive Workers may not use tools.');
                    } else if (event.item.type !== 'agent_message') {
                        // Tool/reasoning work separates a preamble from the answer.
                        // The final response itself can span several message items.
                        answerParts = [];
                        lastAnswer = undefined;
                    } else if (event.type === 'item.completed') {
                        if (typeof event.item.text !== 'string') fail('Native Codex emitted malformed output.');
                        else {
                            lastAnswer = event.item.text;
                            answerParts.push(lastAnswer);
                        }
                    }
                    break;
                case 'turn.completed':
                    if (!started) fail('Native Codex emitted an invalid turn sequence.');
                    else completed = true;
                    break;
                default:
                    if (!started) fail('Native Codex emitted malformed output.');
                    break;
            }
        }

        function countOutput(chunk: string): boolean {
            bytes += Buffer.byteLength(chunk, 'utf8');
            if (bytes > MAX_OUTPUT_BYTES) fail('Native Codex output exceeded the size limit.');
            return !settled;
        }

        child.on('error', (error: NodeJS.ErrnoException) => fail('Could not start native Codex.', !child.pid && ['ENOENT', 'EACCES'].includes(error.code ?? '')));
        child.stdin!.on('error', () => fail('Could not send input to native Codex.'));
        child.stdout!.on('error', () => fail('Could not read native Codex output.'));
        child.stderr!.on('error', () => fail('Could not read native Codex output.'));
        child.stdout!.setEncoding('utf8');
        child.stderr!.setEncoding('utf8');
        child.stdout!.on('data', (chunk: string) => {
            if (settled || !countOutput(chunk)) return;
            pending += chunk;
            let end: number;
            while (!settled && (end = pending.indexOf('\n')) !== -1) {
                const line = pending.slice(0, end);
                pending = pending.slice(end + 1);
                consume(line);
            }
        });
        child.stderr!.on('data', (chunk: string) => {
            if (!settled) countOutput(chunk);
        });
        child.on('close', (code, signal) => {
            closed = true;
            if (settled) return;
            if (code !== 0 || signal) {
                fail('Native Codex process failed.');
                return;
            }
            consume(pending);
            if (settled) return;
            // A blank final message cannot fall back to an earlier preamble.
            const text = lastAnswer?.trim() ? answerParts.join('\n').trim() : '';
            if (!threadId || !completed || !text) {
                fail('Native Codex turn was incomplete.');
                return;
            }
            settled = true;
            cleanup();
            resolve({ threadId, text });
        });
        try { child.stdin!.end(input.prompt); }
        catch { fail('Could not send input to native Codex.'); }
    });
}
