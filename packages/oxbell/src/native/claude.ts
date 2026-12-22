import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { NativeError } from './store.js';

const TURN_TIMEOUT_MS = 120_000;
const WORKER_TIMEOUT_MS = 30 * 60_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_PROMPT_BYTES = 1024 * 1024;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ClaudeTurnInput = { cwd: string; prompt: string; threadId?: string; fieldsOnly?: true };
export type ClaudeTurnResult = { threadId: string; text: string };

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sessionId(value: unknown): value is string {
    return typeof value === 'string' && SESSION_ID.test(value) && !/[\r\n]/.test(value);
}

/** One installed Claude Code process per turn; callers persist and lock native IDs. */
export async function runClaudeTurn(input: ClaudeTurnInput): Promise<ClaudeTurnResult> {
    return runTurn(input, false);
}

async function runTurn(input: ClaudeTurnInput, worker: boolean): Promise<ClaudeTurnResult> {
    if (!input || typeof input.cwd !== 'string' || !isAbsolute(input.cwd) || /[\r\n\0]/.test(input.cwd)
        || typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.includes('\0')
        || Buffer.byteLength(input.prompt, 'utf8') > MAX_PROMPT_BYTES
        || (input.threadId !== undefined && !sessionId(input.threadId))) {
        throw new NativeError('usage', 'Invalid native Claude Code turn input.');
    }
    // Restrict actual tools, not just permission prompts. Settings and MCP config
    // are invocation-local JSON; never rewrite the user's profile or MCP files.
    const args = [
        '--print', '--input-format', 'text', '--output-format', 'json',
        '--permission-mode', 'dontAsk', '--tools', input.fieldsOnly ? '' : 'Read,Glob,Grep',
        '--allowedTools', input.fieldsOnly ? '' : 'Read,Glob,Grep', '--disallowedTools', 'mcp__*',
        '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
        '--setting-sources', '', '--settings', '{"disableAllHooks":true,"autoMemoryEnabled":false}',
        '--disable-slash-commands', '--no-chrome',
    ];
    if (input.threadId !== undefined) args.push('--resume', input.threadId);
    // Preserve the installed CLI's authentication and storage home, but ensure
    // an ambient history opt-out cannot silently create an unresumable session.
    const env = { ...process.env };
    delete env.CLAUDE_CODE_SKIP_PROMPT_HISTORY;

    return new Promise((resolve, reject) => {
        let child: ReturnType<typeof spawn>;
        try {
            child = spawn('claude', args, {
                cwd: input.cwd, env, shell: false,
                detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
            });
        } catch {
            reject(new NativeError(worker ? 'worker-failed' : 'claude-unavailable', 'Could not start installed Claude Code. No fallback was attempted.'));
            return;
        }

        let settled = false;
        let closed = false;
        let bytes = 0;
        const output: Buffer[] = [];
        const timer = setTimeout(() => fail('claude-timeout', 'Claude Code timed out. The turn may have taken effect; do not automatically resend it.'), worker ? WORKER_TIMEOUT_MS : TURN_TIMEOUT_MS);
        const interrupted = () => fail('claude-interrupted', 'Claude Code was interrupted. The turn may have taken effect; do not automatically resend it.');
        process.once('SIGINT', interrupted);
        process.once('SIGTERM', interrupted);

        function cleanup() {
            clearTimeout(timer);
            process.removeListener('SIGINT', interrupted);
            process.removeListener('SIGTERM', interrupted);
        }

        function fail(code: string, message: string, notStarted = false) {
            if (settled) return;
            settled = true;
            cleanup();
            let stopped = closed || notStarted;
            if (!closed) {
                try {
                    if (process.platform !== 'win32' && child.pid) {
                        process.kill(-child.pid, 'SIGKILL');
                        stopped = true;
                    } else stopped = child.kill('SIGKILL') || stopped;
                } catch {
                    try { child.kill('SIGKILL'); } catch { /* Process may already have exited. */ }
                }
            }
            child.stdin?.destroy();
            child.stdout?.destroy();
            child.stderr?.destroy();
            // Never expose the prompt, raw output, filesystem paths or account data.
            reject(new NativeError(worker && stopped ? 'worker-failed' : code, message));
        }

        function count(chunk: Buffer): boolean {
            bytes += chunk.length;
            if (bytes > MAX_OUTPUT_BYTES) fail('claude-output-limit', 'Claude Code output exceeded the size limit. The turn may have taken effect.');
            return !settled;
        }

        child.on('error', (error: NodeJS.ErrnoException) => fail('claude-unavailable', 'Could not start installed Claude Code. No fallback was attempted.', !child.pid && ['ENOENT', 'EACCES'].includes(error.code ?? '')));
        child.stdin!.on('error', () => fail('claude-input-failed', 'Could not send input to Claude Code. The turn may have taken effect.'));
        child.stdout!.on('error', () => fail('claude-output-failed', 'Could not read Claude Code output. The turn may have taken effect.'));
        child.stderr!.on('error', () => fail('claude-output-failed', 'Could not read Claude Code output. The turn may have taken effect.'));
        child.stdout!.on('data', (chunk: Buffer) => {
            if (!settled && count(chunk)) output.push(chunk);
        });
        child.stderr!.on('data', (chunk: Buffer) => { if (!settled) count(chunk); });
        child.on('close', (code, signal) => {
            closed = true;
            if (settled) return;
            if (code !== 0 || signal) {
                fail('claude-process-failed', 'Claude Code exited unsuccessfully. Check the installed CLI and its sign-in. No fallback was attempted; do not automatically resend the turn.');
                return;
            }
            let result: unknown;
            try {
                result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(output)));
            } catch {
                fail('invalid-response', 'Claude Code emitted malformed output. The turn may have taken effect.');
                return;
            }
            if (!record(result) || result.type !== 'result') {
                fail('invalid-response', 'Claude Code did not return a final result.');
                return;
            }
            if (result.subtype !== 'success' || result.is_error !== false) {
                fail('claude-turn-failed', 'Claude Code did not complete the turn successfully. No fallback was attempted.');
                return;
            }
            if (!sessionId(result.session_id)) {
                fail('invalid-response', 'Claude Code did not return a valid native session ID.');
                return;
            }
            if (input.threadId !== undefined && result.session_id !== input.threadId) {
                fail('thread-mismatch', 'Claude Code returned a different native session. The saved session must not be replaced.');
                return;
            }
            if (typeof result.result !== 'string' || !result.result.trim()) {
                fail('invalid-response', 'Claude Code did not return a nonempty final answer.');
                return;
            }
            settled = true;
            cleanup();
            resolve({ threadId: result.session_id, text: result.result });
        });
        try { child.stdin!.end(input.prompt); }
        catch { fail('claude-input-failed', 'Could not send input to Claude Code. The turn may have taken effect.'); }
    });
}

/** A fresh one-shot worker, never a resume of OldBlue or a project manager. */
export async function runClaudeWorker(input: { cwd: string; prompt: string; fieldsOnly?: true }): Promise<ClaudeTurnResult> {
    if (!input || 'threadId' in input) {
        throw new NativeError('usage', 'A native Claude Code worker must start a fresh session.');
    }
    return runTurn({ cwd: input.cwd, prompt: input.prompt, ...(input.fieldsOnly ? { fieldsOnly: true } : {}) }, true);
}

/** Caller verifies task ownership and serializes this original worker session. */
export async function resumeClaudeWorker(input: ClaudeTurnInput & { threadId: string }): Promise<ClaudeTurnResult> {
    if (!input || !sessionId(input.threadId)) {
        throw new NativeError('usage', 'A worker continuation requires its saved native thread.');
    }
    return runTurn(input, true);
}
