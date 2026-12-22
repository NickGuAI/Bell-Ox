import { describe, expect, it, vi } from 'vitest';
import { scheduleNativeWatch, type CronCommand } from './watchSchedule.js';
import { handleNativeWatch } from './watch.js';
import { deliverNativeComments } from './delivery.js';
import { flushNativeMemoryBackup } from './memoryBackup.js';

vi.mock('./delivery.js', () => ({ deliverNativeComments: vi.fn() }));
vi.mock('./memoryBackup.js', () => ({ flushNativeMemoryBackup: vi.fn() }));

describe('native Docs command and scheduler', () => {
  it('drains queued memory on the production pass even without a new comment', async () => {
    vi.mocked(deliverNativeComments).mockReset().mockResolvedValue({ processed: 0, posted: 0, ignored: 0, pending: 0, errors: [] });
    vi.mocked(flushNativeMemoryBackup).mockReset();
    const print = vi.fn();
    expect(await handleNativeWatch(['hub', 'watch', '--once'], { home: '/fixture/home', print })).toBe(0);
    expect(deliverNativeComments).toHaveBeenCalledExactlyOnceWith('/fixture/home');
    expect(flushNativeMemoryBackup).toHaveBeenCalledExactlyOnceWith('/fixture/home');
  });

  it('still drains the queue when Docs fails, and preserves the original failure', async () => {
    vi.mocked(deliverNativeComments).mockReset().mockRejectedValue(new Error('Docs unavailable'));
    vi.mocked(flushNativeMemoryBackup).mockReset().mockRejectedValue(new Error('upload unavailable'));
    const print = vi.fn();
    expect(await handleNativeWatch(['hub', 'watch', '--once', '--json'], { home: '/fixture/home', print })).toBe(1);
    expect(flushNativeMemoryBackup).toHaveBeenCalledExactlyOnceWith('/fixture/home');
    expect(JSON.parse(print.mock.calls[0][0])).toMatchObject({ code: 'watch-failed' });
  });

  it('keeps a completed delivery successful when a queued upload fails', async () => {
    const once = vi.fn(async () => ({ processed: 1, posted: 1, ignored: 0, pending: 0, errors: [] }));
    const flush = vi.fn<typeof flushNativeMemoryBackup>().mockRejectedValue(new Error('upload unavailable'));
    const print = vi.fn();
    expect(await handleNativeWatch(['hub', 'watch', '--once'], { home: '/fixture/home', once, flush, print })).toBe(0);
    expect(once).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(JSON.parse(print.mock.calls[0][0])).toMatchObject({ posted: 1, memoryBackup: { state: 'failed' } });
  });

  it('keeps injected passes and help isolated from production backup uploads', async () => {
    vi.mocked(flushNativeMemoryBackup).mockClear();
    const once = vi.fn(async () => ({ processed: 0, posted: 0, ignored: 0, pending: 0, errors: [] }));
    const print = vi.fn();
    expect(await handleNativeWatch(['hub', 'watch', '--once'], { home: '/fixture/home', once, print })).toBe(0);
    expect(await handleNativeWatch(['hub', 'watch', '--help'], { print })).toBe(0);
    expect(flushNativeMemoryBackup).not.toHaveBeenCalled();
  });

  it('routes --once without scheduling and returns failures to cron', async () => {
    const once = vi.fn(async () => ({ processed: 0, posted: 0, ignored: 0, pending: 1, errors: [{ requestId: 'example', code: 'not-accepted' }] }));
    const print = vi.fn(); const schedule = vi.fn();
    expect(await handleNativeWatch(['hub', 'watch', '--once', '--json'], { home: '/test/home', once, schedule, print })).toBe(1);
    expect(once).toHaveBeenCalledWith('/test/home'); expect(schedule).not.toHaveBeenCalled();
    expect(JSON.parse(print.mock.calls[0][0])).toMatchObject({ pending: 1 });
  });
  it('help and invalid argv perform no work', async () => {
    const once = vi.fn(), schedule = vi.fn(), print = vi.fn();
    expect(await handleNativeWatch(['hub', 'watch', '--help'], { once, schedule, print })).toBe(0);
    for (const args of [['hub', 'watch', '--once', '--once'], ['hub', 'watch', 'surprise'], ['hub', 'watch', '--path=/tmp']]) {
      expect(await handleNativeWatch([...args, '--json'], { once, schedule, print })).toBe(2);
    }
    expect(once).not.toHaveBeenCalled(); expect(schedule).not.toHaveBeenCalled();
  });
  it('preserves other jobs, quotes spaces and shell metacharacters, reads back installation and reuses it', async () => {
    let cron = '15 3 * * * existing-job\n';
    const command = vi.fn<CronCommand>(async (args, input) => {
      if (args[0] === '-') cron = input!;
      return { code: 0, stdout: args[0] === '-l' ? cron : '', stderr: '' };
    });
    const options = { platform: 'darwin', cli: "/apps/Bell Ox/'cli.mjs", executable: '/bin/node', path: '/bin:/usr/bin', userHome: '/users/example', command };
    expect(await scheduleNativeWatch('/users/example/oxbell', options)).toMatchObject({ reused: false });
    expect(cron).toContain('existing-job\n# oxbell-native-watch:');
    expect(cron).toContain("'/apps/Bell Ox/'\"'\"'cli.mjs' hub watch --once --json");
    expect(cron).toContain("OXBELL_HOME_DIR='/users/example/oxbell'");
    expect(await scheduleNativeWatch('/users/example/oxbell', options)).toMatchObject({ reused: true });
    expect(command.mock.calls.filter(c => c[0][0] === '-')).toHaveLength(1);
  });
  it('fails closed on unreadable cron, invalid paths, and mismatched existing jobs', async () => {
    const command = vi.fn<CronCommand>(async () => ({ code: 1, stdout: '', stderr: 'permission denied' }));
    const options = { platform: 'linux', cli: '/apps/cli.mjs', executable: '/bin/node', path: '/bin', userHome: '/users/example', command };
    await expect(scheduleNativeWatch('/users/example', options)).rejects.toMatchObject({ code: 'scheduler-read' });
    expect(command).toHaveBeenCalledTimes(1);
    await expect(scheduleNativeWatch('/users/%example', options)).rejects.toMatchObject({ code: 'scheduler-path' });
    command.mockResolvedValue({ code: 0, stdout: `# oxbell-native-watch:${Buffer.from('/users/example').toString('base64url')}\n* * * * * wrong-command\n`, stderr: '' });
    await expect(scheduleNativeWatch('/users/example', options)).rejects.toMatchObject({ code: 'scheduler-mismatch' });
  });
  it('refuses a crontab changed by another installer before writing', async () => {
    let reads = 0;
    const command = vi.fn<CronCommand>(async () => ({ code: 0, stdout: ++reads === 1 ? 'first-job\n' : 'first-job\nnew-job\n', stderr: '' }));
    await expect(scheduleNativeWatch('/fixture/home', { platform: 'linux', cli: '/fixture/cli.mjs', executable: '/bin/node', path: '/bin', userHome: '/fixture', command })).rejects.toMatchObject({ code: 'scheduler-changed' });
    expect(command.mock.calls.every(([args]) => args[0] === '-l')).toBe(true);
  });

});
