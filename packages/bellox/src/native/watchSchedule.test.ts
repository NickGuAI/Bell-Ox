import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scheduleNativeWatch, type CronCommand } from './watchSchedule.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:os', () => ({ userInfo: () => ({ homedir: '/fixture/os-home' }) }));
const home = '/fixture/bellox';
const options = { platform: 'darwin', cli: "/apps/Bell Ox/'cli.mjs", executable: '/bin/node', path: '/usr/local/bin:/usr/bin:/bin', userHome: '/fixture/user' };
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

function table(initial: string | undefined, diagnostic = 'crontab: no crontab for fixture\n') {
  let text = initial;
  const command = vi.fn<CronCommand>(async (args, input) => {
    if (args[0] === '-') { text = input!; return { code: 0, stdout: '', stderr: '' }; }
    return text === undefined ? { code: 1, stdout: '', stderr: diagnostic } : { code: 0, stdout: text, stderr: '' };
  });
  return { command, text: () => text! };
}

describe('native watch first-use cron and job isolation', () => {
  it.each([
    'no crontab for fixture',
    'no crontab for fixture\n',
    'crontab: no crontab for fixture\n',
    '/usr/bin/crontab: no crontab for fixture\n',
    '/usr/sbin/crontab: no crontab for fixture\r\n',
    '/bin/crontab: no crontab for service-user\n',
  ])('installs once after an unambiguous absent response: %s', async diagnostic => {
    const cron = table(undefined, diagnostic);
    expect(await scheduleNativeWatch(home, { ...options, command: cron.command })).toMatchObject({ reused: false });
    expect(await scheduleNativeWatch(home, { ...options, command: cron.command })).toMatchObject({ reused: true });
    expect(cron.command.mock.calls.filter(([args]) => args[0] === '-')).toHaveLength(1);
  });

  it.each([
    { code: 1, stdout: 'existing-job\n', stderr: 'crontab: no crontab for fixture\n' },
    { code: 1, stdout: '\n', stderr: 'no crontab for fixture\n' },
    { code: 2, stdout: '', stderr: 'crontab: no crontab for fixture\n' },
    { code: 1, stdout: '', stderr: 'crontab: no crontab for fixture\npermission denied\n' },
    { code: 1, stdout: '', stderr: 'crontab: no crontab for fixture\n\n' },
    { code: 1, stdout: '', stderr: 'crontab: no crontab for ' },
    { code: 1, stdout: '', stderr: 'crontab: permission denied\n' },
    { code: 1, stdout: '', stderr: 'error: no crontab for fixture\n' },
    { code: 0, stdout: '15 3 * * * partial-command', stderr: '' },
    { code: 0, stdout: '15 3 * * * existing-job\n', stderr: 'warning: truncated\n' },
    { code: 0, stdout: '15 3 * * * bad\u0000command\n', stderr: '' },
    { code: 0, stdout: '15 3 * * * incomplete-utf8\ufffd\n', stderr: '' },
    { code: 0, stdout: `${'x'.repeat(1024 * 1024)}\n`, stderr: '' },
  ])('refuses incomplete or ambiguous listings without a write', async receipt => {
    const command = vi.fn<CronCommand>(async () => receipt);
    await expect(scheduleNativeWatch(home, { ...options, command })).rejects.toMatchObject({ code: 'scheduler-read' });
    expect(command).toHaveBeenCalledTimes(1);
    expect(command.mock.calls[0][0]).toEqual(['-l']);
  });

  it.each([
    { userHome: 'relative' }, { userHome: '' }, { userHome: '/bad\nHOME' }, { userHome: '/bad"HOME' },
    { path: '/bin\nSHELL=/elsewhere' }, { path: '/bin:/unsafe%path' },
  ])('rejects invalid HOME or PATH before reading crontab', async invalid => {
    const command = vi.fn<CronCommand>();
    await expect(scheduleNativeWatch(home, { ...options, ...invalid, command })).rejects.toMatchObject({ code: 'scheduler-path' });
    expect(command).not.toHaveBeenCalled();
  });

  it.each([
    ['', '/usr/bin:/bin'], ['.:relative:', '/usr/bin:/bin'],
    ['/bin:', '/bin'], [':/bin', '/bin'], ['/bin::/usr/bin', '/bin:/usr/bin'],
    ['.:/bin:relative:/bin', '/bin'],
  ])('drops working-directory searches from PATH %j', async (path, expected) => {
    const cron = table('');
    await scheduleNativeWatch(home, { ...options, path, command: cron.command });
    expect(cron.text()).toContain(`PATH='${expected}'`);
    expect(await scheduleNativeWatch(home, { ...options, path: `${expected}:.:`, command: cron.command })).toMatchObject({ reused: true });
    expect(cron.command.mock.calls.filter(([args]) => args[0] === '-')).toHaveLength(1);
  });

  it.each([
    { path: '/editor/bin:/usr/bin:/bin' },
    { executable: '/new-node/bin/node' },
    { cli: "/new prefix/'bellox.mjs" },
    { userHome: '/fixture/new-user' },
  ])('replaces only its owned block when launch settings change: %j', async changedOptions => {
    const prefix = 'HOME="/other home"\nSHELL=/bin/fish\n17 4 * * * before-job\n';
    const suffix = '# user comment\nHOME=/after\nSHELL=/bin/bash\n19 5 * * * after-job\n';
    const seed = table(prefix);
    await scheduleNativeWatch(home, { ...options, command: seed.command });
    // Keep a different BellOx home's job byte-for-byte as well.
    await scheduleNativeWatch('/fixture/another-home', { ...options, command: seed.command });
    const original = seed.text() + suffix;
    const cron = table(original);
    const tag = `# bellox-native-watch:${Buffer.from(home).toString('base64url')}`;
    const tail = original.slice(original.indexOf(`${tag}:end\n`) + `${tag}:end\n`.length);
    expect(await scheduleNativeWatch(home, { ...options, ...changedOptions, command: cron.command })).toMatchObject({ scheduled: true, reused: false });
    expect(cron.text().startsWith(prefix)).toBe(true);
    expect(cron.text().endsWith(tail)).toBe(true);
    expect(cron.text().split('\n').filter(line => line === tag)).toHaveLength(1);
    expect(cron.text()).toContain(`\nHOME="/other home"\nSHELL=/bin/fish\n${tag}:end`);
    expect(cron.text()).not.toBe(original);
    expect(await scheduleNativeWatch(home, { ...options, ...changedOptions, command: cron.command })).toMatchObject({ reused: true });
    expect(cron.command.mock.calls.filter(([args]) => args[0] === '-')).toHaveLength(1);
  });

  it('isolates the job and restores the previous HOME and SHELL without editing other jobs', async () => {
    const original = 'HOME="/some other home"\nSHELL=/bin/fish\nPATH=.:/custom/bin\n15 3 * * * existing-job\n';
    const cron = table(original);
    await scheduleNativeWatch(home, { ...options, command: cron.command });
    const installed = cron.text();
    expect(installed.startsWith(original)).toBe(true);
    expect(installed).toContain('SHELL=/bin/sh\nHOME="/fixture/user"\n* * * * * umask 077; cd');
    expect(installed).toContain("cd '/fixture/bellox' && /usr/bin/env -i HOME='/fixture/user' PATH='/usr/local/bin:/usr/bin:/bin' SHELL=/bin/sh");
    expect(installed).toContain("'/apps/Bell Ox/'\"'\"'cli.mjs' hub watch --once --json");
    expect(installed).toContain('\nHOME="/some other home"\nSHELL=/bin/fish\n# bellox-native-watch:');
    expect(await scheduleNativeWatch(home, { ...options, command: cron.command })).toMatchObject({ reused: true });
    expect(cron.command.mock.calls.filter(([args]) => args[0] === '-')).toHaveLength(1);
  });

  it('takes default HOME from the OS account rather than the calling environment', async () => {
    vi.stubEnv('HOME', 'relative-or-injected');
    vi.stubEnv('SHELL', '/untrusted/shell');
    vi.stubEnv('BASH_ENV', '/untrusted/startup');
    const cron = table('');
    await scheduleNativeWatch(home, { ...options, userHome: undefined, command: cron.command });
    expect(cron.text()).toContain('HOME="/fixture/os-home"');
    expect(cron.text()).not.toContain('untrusted');
    expect(cron.text()).not.toContain('relative-or-injected');
  });

  it('refuses changed settings or a partial owned block on repeat setup', async () => {
    const cron = table('');
    await scheduleNativeWatch(home, { ...options, command: cron.command });
    const changed = table(cron.text().replace('SHELL=/bin/sh\nHOME=', 'SHELL=/bin/fish\nHOME='));
    await expect(scheduleNativeWatch(home, { ...options, command: changed.command })).rejects.toMatchObject({ code: 'scheduler-mismatch' });
    expect(changed.command.mock.calls.every(([args]) => args[0] === '-l')).toBe(true);
  });

  it('refuses malformed, duplicate, foreign and untagged blocks without changing any content', async () => {
    const seed = table('');
    await scheduleNativeWatch(home, { ...options, command: seed.command });
    const block = seed.text();
    const lines = block.trimEnd().split('\n');
    for (const original of [
      block + block,
      lines.slice(0, -1).join('\n') + '\n',
      lines.slice(1).join('\n') + '\n',
      `${lines.at(-1)}\n`,
      block.replace(' hub watch --once --json', ' hub watch --once --json; unrelated-command'),
      block.replace("BELLOX_HOME_DIR='/fixture/bellox'", "BELLOX_HOME_DIR='/fixture/foreign'"),
      block.replace(lines[3], `${lines[3]}\n0 0 * * * user-job`),
      block.replace(lines[0], `  ${lines[0]}`),
      `${lines[3]}\n`,
    ]) {
      const cron = table(original);
      await expect(scheduleNativeWatch(home, { ...options, path: '/new/bin', command: cron.command })).rejects.toMatchObject({ code: 'scheduler-mismatch' });
      expect(cron.text()).toBe(original);
      expect(cron.command.mock.calls.every(([args]) => args[0] === '-l')).toBe(true);
    }
  });

  it('refuses an intervening edit when replacing an owned block', async () => {
    const seed = table('');
    await scheduleNativeWatch(home, { ...options, command: seed.command });
    let reads = 0;
    const command = vi.fn<CronCommand>(async () => ({ code: 0, stdout: seed.text() + (++reads > 1 ? '0 0 * * * new-job\n' : ''), stderr: '' }));
    await expect(scheduleNativeWatch(home, { ...options, path: '/new/bin', command })).rejects.toMatchObject({ code: 'scheduler-changed' });
    expect(command.mock.calls.every(([args]) => args[0] === '-l')).toBe(true);
  });

  it.each(['write', 'confirmation'])('reports a failed %s instead of claiming the replacement is installed', async failure => {
    const seed = table('');
    await scheduleNativeWatch(home, { ...options, command: seed.command });
    const command = vi.fn<CronCommand>(async args => args[0] === '-'
      ? { code: failure === 'write' ? 1 : 0, stdout: '', stderr: '' }
      : { code: 0, stdout: seed.text(), stderr: '' });
    await expect(scheduleNativeWatch(home, { ...options, path: '/new/bin', command })).rejects.toMatchObject({
      code: failure === 'write' ? 'scheduler-write' : 'scheduler-unconfirmed',
    });
    expect(command.mock.calls.filter(([args]) => args[0] === '-')).toHaveLength(1);
  });
});

function childFixture() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  });
  vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  return child;
}

describe('system crontab transport refuses partial receipts', () => {
  it('uses a fixed executable, cwd and clean environment, and rejects signal termination', async () => {
    const child = childFixture();
    const pending = scheduleNativeWatch(home, options);
    expect(spawn).toHaveBeenCalledWith('/usr/bin/crontab', ['-l'], {
      cwd: '/', shell: false, stdio: ['pipe', 'pipe', 'pipe'],
      env: { HOME: '/fixture/os-home', PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    });
    child.stderr.write('crontab: no crontab for fixture\n');
    child.emit('close', 1, 'SIGTERM');
    await expect(pending).rejects.toMatchObject({ code: 'scheduler-interrupted' });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('never turns output overflow followed by an absent diagnostic into an empty crontab', async () => {
    const child = childFixture();
    const pending = scheduleNativeWatch(home, options);
    child.stdout.write('x'.repeat(1024 * 1024 + 1));
    child.stderr.write('crontab: no crontab for fixture\n');
    child.emit('close', 1, null);
    await expect(pending).rejects.toMatchObject({ code: 'scheduler-output' });
    expect(child.kill).toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
