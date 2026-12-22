import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCodexTurn, runCodexWorker } from './codex';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

const THREAD = '00000000-0000-0000-0000-000000000001';
const OTHER_THREAD = '00000000-0000-0000-0000-000000000002';
const input = { cwd: '/synthetic/workspace', prompt: 'synthetic prompt: $(never execute)\nsecond line' };
const thread = { type: 'thread.started', thread_id: THREAD };
const started = { type: 'turn.started' };
const message = { type: 'item.completed', item: { type: 'agent_message', text: 'answer' } };
const completed = { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } };
const success = [thread, started, message, completed];
const codeModeSuffix = '. Code mode will fail closed; enable `features.code_mode_host` and install `codex-code-mode-host`.';
const codeModeWarnings = [
    `Code Mode is unavailable because code-mode host is disabled${codeModeSuffix}`,
    `Code Mode is unavailable because failed to spawn code-mode host <redacted> host executable was not found${codeModeSuffix}`,
    `Code Mode is unavailable because failed to spawn code-mode host /synthetic/tools with spaces/host host executable was not found${codeModeSuffix}`,
];
const itemError = (message: unknown) => ({ type: 'item.completed', item: { type: 'error', message } });
const jsonl = (events: unknown[]) => events.map(event => JSON.stringify(event)).join('\n') + '\n';

function fakeProvider() {
    return Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(() => true),
    });
}

describe('runCodexTurn', () => {
    let provider: ReturnType<typeof fakeProvider>;

    beforeEach(() => {
        vi.useFakeTimers();
        provider = fakeProvider();
        vi.mocked(spawn).mockReset().mockReturnValue(provider as unknown as ReturnType<typeof spawn>);
    });

    afterEach(() => {
        expect(vi.getTimerCount()).toBe(0);
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    function close(events: unknown[] = success, code: number | null = 0, signal: string | null = null) {
        provider.stdout.write(jsonl(events));
        provider.emit('close', code, signal);
    }

    it('starts a read-only native turn with stdin and waits for clean process close', async () => {
        const sent: Buffer[] = [];
        provider.stdin.on('data', chunk => sent.push(chunk));
        const done = vi.fn();
        const result = runCodexTurn(input).then(done);
        expect(spawn).toHaveBeenCalledExactlyOnceWith('codex', [
            'exec', '-s', 'read-only', '--ignore-user-config', '--skip-git-repo-check', '--json', '-',
        ], {
            cwd: input.cwd, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
        });
        expect(Buffer.concat(sent).toString()).toBe(input.prompt);
        expect(provider.stdin.writableEnded).toBe(true);
        provider.stdout.write(jsonl(success));
        await Promise.resolve();
        expect(done).not.toHaveBeenCalled();
        provider.emit('close', 0, null);
        await result;
        expect(done).toHaveBeenCalledExactlyOnceWith({ threadId: THREAD, text: 'answer' });
        expect(provider.kill).not.toHaveBeenCalled();
    });

    it('returns only the final model answer after a preamble and tool events', async () => {
        const result = runCodexTurn(input);
        const answer = '{"accepted":true,"reply":"Ready"}';
        close([thread, started, message,
            { type: 'item.completed', item: { type: 'command_execution', output: 'tool result' } },
            { type: 'item.completed', item: { type: 'agent_message', text: answer } }, completed]);
        await expect(result).resolves.toEqual({ threadId: THREAD, text: answer });
    });

    it('does not use a preamble when the final message is empty', async () => {
        const result = runCodexTurn(input);
        close([thread, started, message,
            { type: 'item.completed', item: { type: 'agent_message', text: ' ' } }, completed]);
        await expect(result).rejects.toThrow('incomplete');
    });

    it('keeps every final answer part after the last tool boundary', async () => {
        const result = runCodexTurn(input);
        close([thread, started, message,
            { type: 'item.started', item: { type: 'command_execution', command: 'synthetic command' } },
            { type: 'item.completed', item: { type: 'command_execution', output: 'private tool output' } },
            { type: 'item.completed', item: { type: 'agent_message', text: 'First answer part.' } },
            { type: 'item.updated', item: { type: 'agent_message', text: 'partial second part' } },
            { type: 'item.completed', item: { type: 'agent_message', text: 'Second answer part.' } }, completed]);
        await expect(result).resolves.toEqual({ threadId: THREAD, text: 'First answer part.\nSecond answer part.' });
    });

    it.each(['command_execution', 'reasoning'])('does not return a preamble when %s ends without an answer', async type => {
        const result = runCodexTurn(input);
        close([thread, started, message, { type: 'item.completed', item: { type, text: 'not an answer' } }, completed]);
        await expect(result).rejects.toThrow('incomplete');
    });

    it('requires a nonempty last part even after multiple answer parts', async () => {
        const result = runCodexTurn(input);
        close([thread, started, message, message,
            { type: 'item.completed', item: { type: 'agent_message', text: '\r\n\t' } }, completed]);
        await expect(result).rejects.toThrow('incomplete');
    });

    it('allows a fresh worker past the role limit and fails at thirty minutes', async () => {
        const result = runCodexWorker(input);
        const rejected = expect(result).rejects.toMatchObject({ code: 'worker-failed' });
        await vi.advanceTimersByTimeAsync(120_000);
        expect(provider.kill).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(28 * 60_000);
        await rejected;
        expect(provider.kill).toHaveBeenCalledWith('SIGKILL');
        expect(spawn).toHaveBeenCalledTimes(1);
    });

    it('can complete a worker successfully after the role deadline', async () => {
        const result = runCodexWorker(input);
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        close();
        await expect(result).resolves.toEqual({ threadId: THREAD, text: 'answer' });
    });

    it('refuses a worker resume ID before spawning', async () => {
        const supplied = { ...input, threadId: THREAD };
        await expect(runCodexWorker(supplied)).rejects.toMatchObject({ code: 'usage' });
        expect(spawn).not.toHaveBeenCalled();
    });

    it('does not call failure definitive when process termination cannot be confirmed', async () => {
        provider.kill.mockReturnValue(false);
        const result = runCodexWorker(input);
        const rejected = expect(result).rejects.not.toHaveProperty('code', 'worker-failed');
        await vi.advanceTimersByTimeAsync(30 * 60_000);
        await rejected;
    });

    it('resumes only the supplied native ID', async () => {
        const result = runCodexTurn({ ...input, threadId: THREAD });
        expect(vi.mocked(spawn).mock.calls[0][1]).toEqual([
            'exec', '-s', 'read-only', '--ignore-user-config', '--skip-git-repo-check', '--json',
            'resume', THREAD, '-',
        ]);
        close();
        await expect(result).resolves.toEqual({ threadId: THREAD, text: 'answer' });
    });

    describe.each([undefined, THREAD])('with requested thread %s', threadId => {
        it.each(codeModeWarnings)('accepts the observed pre-turn warning (%#)', async warning => {
            const result = runCodexTurn({ ...input, threadId });
            close([thread, itemError(warning), started, message, completed]);
            await expect(result).resolves.toEqual({ threadId: THREAD, text: 'answer' });
            expect(provider.kill).not.toHaveBeenCalled();
        });

        it.each([
            itemError('synthetic-private-error'),
            itemError('Failed to persist conversation: storage unavailable'),
            itemError(`Code Mode is unavailable because conversation storage failed${codeModeSuffix}`),
            itemError(`${codeModeWarnings[0]} Failed to persist conversation.`),
            itemError(`Failed to persist conversation. ${codeModeWarnings[0]}`),
            itemError(`${codeModeWarnings[1]}\nFailed to persist conversation.`),
            itemError(`Code Mode is unavailable because failed to spawn code-mode host /synthetic/host permission denied${codeModeSuffix}`),
            itemError('Code Mode is unavailable'),
            itemError(undefined), itemError(12),
            { type: 'item.completed', item: { type: 'error', text: codeModeWarnings[0] } },
            { type: 'item.completed', item: null },
            { type: 'item.completed', item: { message: codeModeWarnings[0] } },
            { type: 'item.started', item: itemError(codeModeWarnings[0]).item },
            { type: 'item.updated', item: itemError(codeModeWarnings[0]).item },
            { type: 'item.completed', item: { type: 'reasoning', message: codeModeWarnings[0] } },
            { type: 'error', message: codeModeWarnings[0] },
            { type: 'turn.failed', message: codeModeWarnings[0] },
            { type: 'unexpected.early.event' },
            message,
        ])('rejects every other early event (%#)', async event => {
            const result = runCodexTurn({ ...input, threadId });
            close([thread, event, started, message, completed]);
            await expect(result).rejects.toThrow(/^Native Codex (emitted malformed output|turn failed)\.$/);
            expect(provider.kill).toHaveBeenCalledWith('SIGKILL');
        });

        it.each(codeModeWarnings)('keeps lifecycle and failure checks after a warning (%#)', async warning => {
            const diagnostic = itemError(warning);
            const cases = [
                [diagnostic, ...success],
                [thread, diagnostic],
                [thread, diagnostic, started, message],
                [thread, diagnostic, started, completed],
                [thread, diagnostic, thread, started, message, completed],
                [thread, diagnostic, started, started, message, completed],
                [thread, diagnostic, started, message, { type: 'turn.failed' }],
                [thread, diagnostic, started, message, { type: 'error', message: 'Failed to persist conversation' }],
                [thread, diagnostic, started, itemError('Failed to persist conversation'), message, completed],
                [thread, diagnostic, started, message, completed, diagnostic],
                [thread, started, diagnostic, message, completed],
            ];
            for (const events of cases) {
                provider = fakeProvider();
                vi.mocked(spawn).mockReturnValue(provider as unknown as ReturnType<typeof spawn>);
                const result = runCodexTurn({ ...input, threadId });
                close(events);
                await expect(result).rejects.toThrow(/^Native Codex /);
            }
        });

        it.each(codeModeWarnings)('still requires clean process close after a warning (%#)', async warning => {
            for (const [code, signal] of [[1, null], [null, 'SIGTERM']] as const) {
                provider = fakeProvider();
                vi.mocked(spawn).mockReturnValue(provider as unknown as ReturnType<typeof spawn>);
                const result = runCodexTurn({ ...input, threadId });
                close([thread, itemError(warning), started, message, completed], code, signal);
                await expect(result).rejects.toThrow(/^Native Codex process failed\.$/);
            }
        });
    });

    it.each(codeModeWarnings)('rejects a different resume ID even with a warning (%#)', async warning => {
        const result = runCodexTurn({ ...input, threadId: THREAD });
        close([{ ...thread, thread_id: OTHER_THREAD }, itemError(warning), started, message, completed]);
        await expect(result).rejects.toThrow('Native Codex resumed a different thread.');
    });

    it('decodes split UTF-8, CRLF, and the final line without a newline', async () => {
        const result = runCodexTurn(input);
        const output = Buffer.from(jsonl([
            thread, started,
            { type: 'item.started', item: { type: 'agent_message', text: 'partial' } },
            { type: 'item.completed', item: { type: 'reasoning', text: 'not an answer' } },
            { type: 'item.completed', item: { type: 'agent_message', text: '你好 🌱' } },
            message, completed,
        ]).trimEnd().replaceAll('\n', '\r\n'));
        for (const byte of output) provider.stdout.write(Buffer.from([byte]));
        provider.emit('close', 0, null);
        await expect(result).resolves.toEqual({ threadId: THREAD, text: '你好 🌱\nanswer' });
    });

    it.each([
        { cwd: '', prompt: 'prompt' },
        { cwd: 'bad\0path', prompt: 'prompt' },
        { ...input, prompt: '  ' },
        { ...input, threadId: '' },
        { ...input, threadId: '--last' },
        { ...input, threadId: 'not-a-native-id' },
    ])('rejects invalid input before spawning: %j', async value => {
        await expect(runCodexTurn(value)).rejects.toThrow('Invalid native Codex turn input.');
        expect(spawn).not.toHaveBeenCalled();
    });

    it('rejects a resume that silently starts another thread', async () => {
        const result = runCodexTurn({ ...input, threadId: THREAD });
        close([{ type: 'thread.started', thread_id: OTHER_THREAD }, started, message, completed]);
        await expect(result).rejects.toThrow('Native Codex resumed a different thread.');
        expect(provider.kill).toHaveBeenCalledWith('SIGKILL');
    });

    it.each([
        'secret malformed JSON', 'null', '[]', '{}',
        JSON.stringify({ type: 'thread.started', thread_id: 'secret-invalid-id' }),
        jsonl([thread, started, { type: 'item.completed', item: null }]),
        jsonl([thread, started, { type: 'item.completed', item: { type: 'agent_message', text: 12 } }]),
    ])('rejects malformed provider output (%#)', async output => {
        const result = runCodexTurn(input);
        provider.stdout.write(output);
        provider.emit('close', 0, null);
        await expect(result).rejects.toThrow(/^Native Codex emitted (malformed output|an invalid thread)\.$/);
    });

    it.each([
        [started], [thread, thread], [thread, completed], [thread, message],
        [thread, started, started], [...success, message], [...success, completed],
    ].map(events => ({ events })))('rejects invalid lifecycle ordering (%#)', async ({ events }) => {
        const result = runCodexTurn(input);
        close(events);
        await expect(result).rejects.toThrow(/^Native Codex emitted /);
    });

    it.each([
        [], [thread], [thread, started, message], [thread, started, completed],
        [thread, started, { ...message, item: { type: 'agent_message', text: ' \n ' } }, completed],
    ].map(events => ({ events })))('rejects incomplete turns even when exit code is zero (%#)', async ({ events }) => {
        const result = runCodexTurn(input);
        close(events);
        await expect(result).rejects.toThrow('Native Codex turn was incomplete.');
    });

    it.each(['error', 'turn.failed'])('rejects %s without exposing provider error details', async type => {
        const result = runCodexTurn(input);
        provider.stderr.write('synthetic-private-stderr');
        close([thread, started, message, { type, error: { message: 'synthetic-private-error' } }]);
        await expect(result).rejects.toThrow(/^Native Codex turn failed\.$/);
    });

    it.each([[1, null], [null, 'SIGTERM']] as const)('rejects process failure after success events (%#)', async (code, signal) => {
        const result = runCodexTurn(input);
        provider.stderr.write('synthetic-private-stderr');
        close(success, code, signal);
        await expect(result).rejects.toThrow(/^Native Codex process failed\.$/);
    });

    it('sanitizes a synchronous launch error', async () => {
        vi.mocked(spawn).mockImplementation(() => { throw new Error('synthetic-private-launch-error'); });
        await expect(runCodexTurn(input)).rejects.toThrow(/^Could not start native Codex\.$/);
    });

    it('sanitizes an asynchronous spawn failure', async () => {
        const result = runCodexTurn(input);
        provider.emit('error', new Error('synthetic-private-launch-error'));
        await expect(result).rejects.toThrow(/^Could not start native Codex\.$/);
    });

    it.each(['stdin', 'stdout', 'stderr'] as const)('handles %s stream errors without leaking input', async stream => {
        const result = runCodexTurn(input);
        provider[stream].emit('error', new Error('synthetic-private-stream-error'));
        await expect(result).rejects.toThrow(/^Could not (send input to|read native Codex output\.|start)/);
        expect(provider.kill).toHaveBeenCalledWith('SIGKILL');
    });

    it.each(['stdout', 'stderr'] as const)('bounds %s without needing a newline', async stream => {
        const result = runCodexTurn(input);
        provider[stream].write('x'.repeat(4 * 1024 * 1024 + 1));
        await expect(result).rejects.toThrow('Native Codex output exceeded the size limit.');
        expect(provider.kill).toHaveBeenCalledWith('SIGKILL');
    });

    it('counts output across both streams and chunks', async () => {
        const result = runCodexTurn(input);
        provider.stderr.write('x'.repeat(4 * 1024 * 1024));
        provider.stdout.write('x');
        await expect(result).rejects.toThrow('Native Codex output exceeded the size limit.');
    });

    it('times out even after a completed event if the process never closes', async () => {
        const result = runCodexTurn(input);
        const rejection = expect(result).rejects.toThrow('Native Codex turn timed out.');
        provider.stdout.write(jsonl(success));
        await vi.advanceTimersByTimeAsync(120_000);
        await rejection;
        expect(provider.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
        expect(provider.stdin.destroyed && provider.stdout.destroyed && provider.stderr.destroyed).toBe(true);
        provider.emit('close', 0, null);
    });

    it.skipIf(process.platform === 'win32')('kills the isolated process group on timeout', async () => {
        const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
        Object.assign(provider, { pid: 12345 });
        const result = runCodexTurn(input);
        const rejection = expect(result).rejects.toThrow('Native Codex turn timed out.');
        await vi.advanceTimersByTimeAsync(120_000);
        await rejection;
        expect(kill).toHaveBeenCalledExactlyOnceWith(-12345, 'SIGKILL');
    });
});
