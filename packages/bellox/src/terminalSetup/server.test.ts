import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('node:fs', async (original) => ({
    ...await original<typeof import('node:fs')>(),
    existsSync: (path: string) => String(path).replaceAll('\\', '/').endsWith('/sources/standalone.ts'),
    mkdirSync: vi.fn(), writeFileSync: vi.fn(),
}));
vi.mock('@/persistence', () => ({ updateSettings: vi.fn() }));
import { handleServerCommand } from '@/commands/server';
afterEach(() => { vi.restoreAllMocks(); mocks.spawn.mockReset(); process.exitCode = 0; });
function children() {
    const serve = Object.assign(new EventEmitter(), { killed: false, kill: vi.fn(() => { serve.killed = true; serve.emit('exit', 0); return true; }) });
    mocks.spawn.mockImplementation((_command, args: string[]) => {
        if (args.at(-1) === 'migrate') {
            const child = new EventEmitter(); queueMicrotask(() => child.emit('exit', 0)); return child;
        }
        return serve;
    });
    return serve;
}
describe('setup-owned server lifetime', () => {
    it('runs setup after spawning, stays attached, and removes signal handlers on shutdown', async () => {
        const serve = children(); vi.spyOn(console, 'log').mockImplementation(() => {});
        const before = ['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal));
        let notify!: () => void;
        const enrolled = new Promise<void>(resolve => { notify = resolve; });
        const started = vi.fn<(url: string, signal: AbortSignal) => Promise<void>>(async () => { notify(); });
        let finished = false;
        const running = handleServerCommand(['--no-persist'], started).then(() => { finished = true; });
        await enrolled;
        await Promise.resolve();
        expect(finished).toBe(false);
        serve.emit('exit', 0);
        await running;
        expect(started).toHaveBeenCalledWith('http://127.0.0.1:3005', expect.any(AbortSignal));
        expect(started.mock.calls[0][1].aborted).toBe(true);
        expect(mocks.spawn).toHaveBeenCalledTimes(2);
        expect(['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal))).toEqual(before);
    });
    it('aborts setup when the server exits before enrollment completes', async () => {
        const serve = children(); vi.spyOn(console, 'log').mockImplementation(() => {});
        const before = ['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal));
        let signal!: AbortSignal;
        await expect(handleServerCommand(['--no-persist'], async (_url, startup) => {
            signal = startup;
            queueMicrotask(() => serve.emit('exit', 1));
            await new Promise<void>(resolve => startup.addEventListener('abort', () => resolve(), { once: true }));
        })).rejects.toThrow('Local server exited during setup');
        expect(signal.aborted).toBe(true);
        expect(['SIGINT', 'SIGTERM'].map(name => process.listenerCount(name))).toEqual(before);
    });
    it('stops the spawned server and removes handlers when enrollment fails', async () => {
        const serve = children(); vi.spyOn(console, 'log').mockImplementation(() => {});
        const before = process.listenerCount('SIGTERM');
        await expect(handleServerCommand(['--no-persist'], async () => { throw new Error('Enrollment failed'); })).rejects.toThrow('Enrollment failed');
        expect(serve.kill).toHaveBeenCalledWith('SIGTERM');
        expect(process.listenerCount('SIGTERM')).toBe(before);
    });
});
