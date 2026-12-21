import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runClaudeTurn, runClaudeWorker, type ClaudeTurnInput } from './claude.js';

// No installed CLI, authentication, files or network are used by these tests.
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

const SESSION = '00000000-0000-0000-0000-000000000001';
const OTHER = '00000000-0000-0000-0000-000000000002';
const input = { cwd: '/synthetic/work space;$literal', prompt: 'private $(literal) `literal`\n你好' };
const success = { type: 'result', subtype: 'success', is_error: false, session_id: SESSION, result: 'Final answer 你好 🌱' };
const expectedArgs = [
    '--print', '--input-format', 'text', '--output-format', 'json',
    '--permission-mode', 'dontAsk', '--tools', 'Read,Glob,Grep',
    '--allowedTools', 'Read,Glob,Grep', '--disallowedTools', 'mcp__*',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--setting-sources', '', '--settings', '{"disableAllHooks":true,"autoMemoryEnabled":false}',
    '--disable-slash-commands', '--no-chrome',
];

function fakeProvider() {
    return Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        kill: vi.fn(() => true),
    });
}

describe('standalone Claude Code native transport', () => {
    let provider: ReturnType<typeof fakeProvider>;
    let signalCounts: number[];

    beforeEach(() => {
        vi.useFakeTimers();
        signalCounts = ['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal));
        provider = fakeProvider();
        vi.mocked(spawn).mockReset().mockReturnValue(provider as unknown as ReturnType<typeof spawn>);
    });

    afterEach(() => {
        expect(vi.getTimerCount()).toBe(0);
        expect(['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal))).toEqual(signalCounts);
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    function close(result: unknown = success, code: number | null = 0, signal: string | null = null) {
        provider.stdout.write(JSON.stringify(result));
        provider.emit('close', code, signal);
    }

    it('sends the entire prompt only on stdin and waits for a clean exit', async () => {
        const sent: Buffer[] = [];
        provider.stdin.on('data', chunk => sent.push(chunk));
        const completed = vi.fn();
        const pending = runClaudeTurn(input).then(completed);
        expect(spawn).toHaveBeenCalledExactlyOnceWith('claude', expectedArgs, {
            cwd: input.cwd, shell: false, detached: process.platform !== 'win32',
            stdio: ['pipe', 'pipe', 'pipe'], env: expect.any(Object),
        });
        expect(Buffer.concat(sent).toString()).toBe(input.prompt);
        expect(provider.stdin.writableEnded).toBe(true);
        expect(JSON.stringify(vi.mocked(spawn).mock.calls[0][1])).not.toContain(input.prompt);
        provider.stdout.write(JSON.stringify(success));
        await Promise.resolve();
        expect(completed).not.toHaveBeenCalled();
        provider.emit('close', 0, null);
        await pending;
        expect(completed).toHaveBeenCalledExactlyOnceWith({ threadId: SESSION, text: success.result });
        expect(provider.kill).not.toHaveBeenCalled();
    });

    it('keeps the authentication home and enables durable native history only in the child', async () => {
        vi.stubEnv('CLAUDE_CONFIG_DIR', '/synthetic/provider-home');
        vi.stubEnv('CLAUDE_CODE_SKIP_PROMPT_HISTORY', '1');
        const pending = runClaudeTurn(input);
        const options = vi.mocked(spawn).mock.calls[0][2];
        expect(options?.env?.CLAUDE_CONFIG_DIR).toBe('/synthetic/provider-home');
        expect(options?.env?.CLAUDE_CODE_SKIP_PROMPT_HISTORY).toBeUndefined();
        expect(process.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY).toBe('1');
        close();
        await pending;
    });

    it('disables tools for an archive fields-only Worker without changing normal turns', async () => {
        const pending = runClaudeWorker({ ...input, fieldsOnly: true });
        const args = vi.mocked(spawn).mock.calls[0][1] as string[];
        close();
        await expect(pending).resolves.toEqual({ threadId: SESSION, text: success.result });
        expect(args[args.indexOf('--tools') + 1]).toBe('');
        expect(args[args.indexOf('--allowedTools') + 1]).toBe('');
        expect(args).toContain('--strict-mcp-config');
        expect(args).toContain('--no-chrome');
    });

    it('resumes the supplied exact UUID without continue, fork, or a replacement', async () => {
        const pending = runClaudeTurn({ ...input, threadId: SESSION });
        expect(vi.mocked(spawn).mock.calls[0][1]).toEqual([...expectedArgs, '--resume', SESSION]);
        close();
        await expect(pending).resolves.toEqual({ threadId: SESSION, text: success.result });
    });

    it('rejects a different resumed ID and never retries on another provider', async () => {
        const pending = runClaudeTurn({ ...input, threadId: SESSION });
        close({ ...success, session_id: OTHER });
        await expect(pending).rejects.toMatchObject({ code: 'thread-mismatch' });
        expect(spawn).toHaveBeenCalledTimes(1);
    });

    it('decodes split UTF-8 and accepts whitespace around a single JSON document', async () => {
        const pending = runClaudeTurn(input);
        const bytes = Buffer.from(`\r\n ${JSON.stringify(success)} \r\n`);
        for (const byte of bytes) provider.stdout.write(Buffer.from([byte]));
        provider.stderr.write('synthetic optional diagnostic');
        provider.emit('close', 0, null);
        await expect(pending).resolves.toEqual({ threadId: SESSION, text: success.result });
    });

    it.each([
        { ...input, cwd: '' }, { ...input, cwd: 'relative/path' }, { ...input, cwd: '/bad\0path' },
        { ...input, prompt: '' }, { ...input, prompt: ' \n' }, { ...input, prompt: 'bad\0prompt' },
        { ...input, prompt: 'x'.repeat(1024 * 1024 + 1) },
        { ...input, threadId: '' }, { ...input, threadId: '--continue' },
        { ...input, threadId: '/synthetic/transcript.jsonl' }, { ...input, threadId: SESSION + '\n' },
    ])('rejects invalid input before spawning (%#)', async value => {
        await expect(runClaudeTurn(value)).rejects.toMatchObject({ code: 'usage' });
        expect(spawn).not.toHaveBeenCalled();
    });

    it.each([
        'private malformed JSON', '{}', 'null', '[]',
        JSON.stringify([success]), JSON.stringify(success) + JSON.stringify(success),
        JSON.stringify({ ...success, session_id: 'invalid' }),
        JSON.stringify({ ...success, session_id: SESSION + '\n' }),
        JSON.stringify({ ...success, session_id: undefined }),
        JSON.stringify({ ...success, result: 42 }), JSON.stringify({ ...success, result: '  ' }),
        JSON.stringify({ ...success, type: 'assistant' }),
    ])('rejects malformed or incomplete results (%#)', async output => {
        const pending = runClaudeTurn(input);
        provider.stdout.write(output);
        provider.emit('close', 0, null);
        await expect(pending).rejects.toMatchObject({ code: 'invalid-response' });
    });

    it('rejects malformed UTF-8 instead of silently substituting answer characters', async () => {
        const pending = runClaudeTurn(input);
        provider.stdout.write(Buffer.concat([
            Buffer.from(JSON.stringify({ ...success, result: '' })).subarray(0, -2),
            Buffer.from([0xff]), Buffer.from('"}'),
        ]));
        provider.emit('close', 0, null);
        await expect(pending).rejects.toMatchObject({ code: 'invalid-response' });
    });

    it.each([
        { ...success, is_error: true }, { ...success, is_error: undefined },
        { ...success, subtype: 'error_during_execution' },
        { ...success, subtype: 'error_max_turns' }, { ...success, subtype: 'error_max_budget_usd' },
    ])('rejects provider errors even after exit zero (%#)', async result => {
        const pending = runClaudeTurn(input);
        close({ ...result, result: 'private provider diagnostic', errors: ['private account details'] });
        await expect(pending).rejects.toMatchObject({ code: 'claude-turn-failed', message: expect.not.stringContaining('private') });
    });

    it.each([[1, null], [null, 'SIGTERM'], [0, 'SIGTERM']] as const)('requires clean exit (%#)', async (code, signal) => {
        const pending = runClaudeTurn(input);
        close(success, code, signal);
        await expect(pending).rejects.toMatchObject({ code: 'claude-process-failed' });
    });

    it('sanitizes a synchronous spawn failure', async () => {
        vi.mocked(spawn).mockImplementation(() => { throw new Error('private executable path'); });
        await expect(runClaudeTurn(input)).rejects.toMatchObject({ code: 'claude-unavailable', message: expect.not.stringContaining('private') });
        expect(spawn).toHaveBeenCalledTimes(1);
    });

    it.each(['process', 'stdin', 'stdout', 'stderr'] as const)('cleans up after %s errors', async stream => {
        const pending = runClaudeTurn(input);
        (stream === 'process' ? provider : provider[stream]).emit('error', new Error('private diagnostic'));
        await expect(pending).rejects.toMatchObject({ message: expect.not.stringContaining('private') });
        expect(provider.kill).toHaveBeenCalledWith('SIGKILL');
        expect(provider.stdin.destroyed).toBe(true);
        expect(provider.stdout.destroyed).toBe(true);
        expect(provider.stderr.destroyed).toBe(true);
        provider.emit('close', 1, null);
        expect(spawn).toHaveBeenCalledTimes(1);
    });

    it('bounds stderr and stdout together without retaining private stderr', async () => {
        const pending = runClaudeTurn(input);
        provider.stdout.write(' '.repeat(2 * 1024 * 1024));
        provider.stderr.write('x'.repeat(2 * 1024 * 1024 + 1));
        await expect(pending).rejects.toMatchObject({ code: 'claude-output-limit' });
        expect(provider.kill).toHaveBeenCalledWith('SIGKILL');
    });

    it('kills a timed-out worker process group and does not retry', async () => {
        Object.assign(provider, { pid: 12345 });
        const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
        const pending = runClaudeTurn(input);
        const rejected = expect(pending).rejects.toMatchObject({ code: 'claude-timeout' });
        await vi.advanceTimersByTimeAsync(120_000);
        await rejected;
        if (process.platform !== 'win32') expect(kill).toHaveBeenCalledWith(-12345, 'SIGKILL');
        expect(spawn).toHaveBeenCalledTimes(1);
    });

    it('stops its provider on parent interruption and removes its signal handlers', async () => {
        const pending = runClaudeTurn(input);
        const onSignal = process.listeners('SIGTERM').at(-1)!;
        onSignal('SIGTERM');
        await expect(pending).rejects.toMatchObject({ code: 'claude-interrupted' });
        expect(provider.kill).toHaveBeenCalledWith('SIGKILL');
    });

    it('runs a fresh one-shot worker with the same read-only constraints', async () => {
        const pending = runClaudeWorker(input);
        expect(vi.mocked(spawn).mock.calls[0][1]).toEqual(expectedArgs);
        close();
        await expect(pending).resolves.toEqual({ threadId: SESSION, text: success.result });
    });

    it('allows a read-only worker past two minutes and fails at its finite thirty-minute deadline', async () => {
        const pending = runClaudeWorker(input);
        const rejected = expect(pending).rejects.toMatchObject({ code: 'worker-failed' });
        await vi.advanceTimersByTimeAsync(120_000);
        expect(provider.kill).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(28 * 60_000);
        await rejected;
        expect(provider.kill).toHaveBeenCalledWith('SIGKILL');
        expect(spawn).toHaveBeenCalledTimes(1);
    });

    it('can complete a worker after the role deadline', async () => {
        const pending = runClaudeWorker(input);
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        close();
        await expect(pending).resolves.toEqual({ threadId: SESSION, text: success.result });
    });

    it('keeps worker termination uncertain if the child could not be stopped', async () => {
        provider.kill.mockReturnValue(false);
        const pending = runClaudeWorker(input);
        const rejected = expect(pending).rejects.toMatchObject({ code: 'claude-timeout' });
        await vi.advanceTimersByTimeAsync(30 * 60_000);
        await rejected;
    });

    it('reports an exited read-only worker failure as definitive', async () => {
        const pending = runClaudeWorker(input);
        close(success, 1);
        await expect(pending).rejects.toMatchObject({ code: 'worker-failed' });
    });

    it('refuses worker resume IDs instead of reusing a PM', async () => {
        const withSession: ClaudeTurnInput = { ...input, threadId: SESSION };
        await expect(runClaudeWorker(withSession)).rejects.toMatchObject({ code: 'usage' });
        expect(spawn).not.toHaveBeenCalled();
    });
});
