import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_JOBS, scheduleNativeMemory } from './memorySchedule.js';
import { scheduleNativeWatch, type CronCommand } from './watchSchedule.js';

vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof import('node:os')>(), userInfo: () => ({ homedir: '/fixture/os-home' }) }));
const home = '/fixture/oxbell';
const options = { platform: 'linux', cli: "/apps/Bell Ox/'cli.mjs", executable: '/bin/node', path: '/usr/local/bin:/usr/bin:/bin', userHome: '/fixture/user' };
const tag = (selected = home) => `# oxbell-native-memory:${Buffer.from(selected).toString('base64url')}`;
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach(cleanup => cleanup()); vi.clearAllMocks(); });

/** An in-memory crontab, like the Hub-check tests' fixture. */
function table(initial: string | undefined) {
  let text = initial;
  const command = vi.fn<CronCommand>(async (args, input) => {
    if (args[0] === '-') { text = input!; return { code: 0, stdout: '', stderr: '' }; }
    return text === undefined ? { code: 1, stdout: '', stderr: 'crontab: no crontab for fixture\n' } : { code: 0, stdout: text, stderr: '' };
  });
  return { command, text: () => text!, writes: () => command.mock.calls.filter(([args]) => args[0] === '-').length };
}

const blockOf = (crontab: string, selected = home) => {
  const lines = crontab.split('\n');
  const start = lines.indexOf(tag(selected));
  return lines.slice(start, lines.indexOf(`${tag(selected)}:end`) + 1);
};

describe('memory jobs schedule', () => {
  it('installs one block with the daily observe and weekly reflect jobs, reads it back, and reuses it', async () => {
    const cron = table(undefined);
    expect(await scheduleNativeMemory(home, { ...options, command: cron.command }))
      .toEqual({ scheduled: true, reused: false, scheduler: 'cron', observe: '30 12 * * *', reflect: '30 16 * * 1' });
    const launch = "/usr/bin/env -i HOME='/fixture/user' PATH='/usr/local/bin:/usr/bin:/bin' SHELL=/bin/sh OXBELL_HOME_DIR='/fixture/oxbell' '/bin/node' '/apps/Bell Ox/'\"'\"'cli.mjs'";
    expect(blockOf(cron.text())).toEqual([
      tag(),
      'SHELL=/bin/sh',
      'HOME="/fixture/user"',
      `30 12 * * * umask 077; cd '/fixture/oxbell' && ${launch} memory observe --days 3 2>&1 | /usr/bin/tail -c 65536 > '/fixture/oxbell/native/memory-observe.log'`,
      `30 16 * * 1 umask 077; cd '/fixture/oxbell' && { ${launch} memory reflect && ${launch} memory archive --scheduled && ${launch} memory cleanup --scheduled && ${launch} backup now --scheduled; } 2>&1 | /usr/bin/tail -c 65536 > '/fixture/oxbell/native/memory-reflect.log'`,
      'HOME="/fixture/os-home"',
      'SHELL=/bin/sh',
      `${tag()}:end`,
    ]);
    // A second setup run reads the block back and changes nothing.
    const installed = cron.text();
    expect(await scheduleNativeMemory(home, { ...options, command: cron.command })).toMatchObject({ scheduled: true, reused: true });
    expect(cron.text()).toBe(installed);
    expect(cron.writes()).toBe(1);
  });

  it('keeps other entries and the Hub check byte for byte, with one block of each kind', async () => {
    const original = 'HOME="/some other home"\nSHELL=/bin/fish\n15 3 * * * existing-job\n';
    const cron = table(original);
    await scheduleNativeWatch(home, { ...options, command: cron.command });
    const withWatch = cron.text();
    await scheduleNativeMemory(home, { ...options, command: cron.command });
    const both = cron.text();
    expect(both.startsWith(withWatch)).toBe(true);
    expect(both).toContain('\nHOME="/some other home"\nSHELL=/bin/fish\n# oxbell-native-memory:');
    // Each installer reuses its own block and leaves the other one alone.
    expect(await scheduleNativeWatch(home, { ...options, command: cron.command })).toMatchObject({ reused: true });
    expect(await scheduleNativeMemory(home, { ...options, command: cron.command })).toMatchObject({ reused: true });
    expect(cron.text()).toBe(both);
    expect(both.split('\n').filter(line => line === tag())).toHaveLength(1);
    expect(both.split('\n').filter(line => line.includes(' memory observe '))).toHaveLength(1);
  });

  it('preserves recognized legacy weekly blocks without silently upgrading and refuses edits', async () => {
    const seed = table('17 4 * * * before-job\n');
    await scheduleNativeMemory(home, { ...options, command: seed.command });
    const launch = "/usr/bin/env -i HOME='/fixture/user' PATH='/usr/local/bin:/usr/bin:/bin' SHELL=/bin/sh OXBELL_HOME_DIR='/fixture/oxbell' '/bin/node' '/apps/Bell Ox/'\"'\"'cli.mjs'";
    const current = blockOf(seed.text())[4]!;
    const legacy = `30 16 * * 1 umask 077; cd '/fixture/oxbell' && ${launch} memory reflect 2>&1 | /usr/bin/tail -c 65536 > '/fixture/oxbell/native/memory-reflect.log'`;
    const cron = table(seed.text().replace(current, legacy));
    const original = cron.text();
    await expect(scheduleNativeMemory(home, { ...options, command: cron.command })).rejects.toMatchObject({ code: 'scheduler-upgrade-required' });
    expect(cron.text()).toBe(original);
    expect(cron.writes()).toBe(0);
    const cleanupOnly = table(seed.text().replace(` && ${launch} memory archive --scheduled`, '').replace(` && ${launch} backup now --scheduled`, ''));
    const prior = cleanupOnly.text();
    await expect(scheduleNativeMemory(home, { ...options, command: cleanupOnly.command })).rejects.toMatchObject({ code: 'scheduler-upgrade-required' });
    expect(cleanupOnly.text()).toBe(prior);
    expect(cleanupOnly.writes()).toBe(0);
    // The previous weekly chain gains only the consent-gated backup, in place.
    const archiveCleanup = table(seed.text().replace(` && ${launch} backup now --scheduled`, ''));
    await expect(scheduleNativeMemory(home, { ...options, command: archiveCleanup.command })).resolves.toMatchObject({ reused: false });
    expect(archiveCleanup.text()).toBe(seed.text());
    const edited = table(seed.text().replace(current, legacy.replace(' memory reflect ', ' memory reflect --no-timeout ')));
    await expect(scheduleNativeMemory(home, { ...options, command: edited.command })).rejects.toMatchObject({ code: 'scheduler-mismatch' });
    expect(edited.writes()).toBe(0);
  });

  it.each([
    { path: '/editor/bin:/usr/bin:/bin' },
    { executable: '/new-node/bin/node' },
    { cli: "/new prefix/'oxbell.mjs" },
    { userHome: '/fixture/new-user' },
  ])('refreshes only its own block in place when launch settings change: %j', async changed => {
    const prefix = '17 4 * * * before-job\n';
    const seed = table(prefix);
    await scheduleNativeMemory(home, { ...options, command: seed.command });
    await scheduleNativeMemory('/fixture/another-home', { ...options, command: seed.command });
    const original = `${seed.text()}# user comment\n19 5 * * * after-job\n`;
    const tail = original.slice(original.indexOf(`${tag()}:end\n`) + `${tag()}:end\n`.length);
    const cron = table(original);
    expect(await scheduleNativeMemory(home, { ...options, ...changed, command: cron.command })).toMatchObject({ reused: false });
    expect(cron.text().startsWith(prefix)).toBe(true);
    expect(cron.text().endsWith(tail)).toBe(true);
    expect(cron.text().split('\n').filter(line => line === tag())).toHaveLength(1);
    expect(cron.text()).not.toBe(original);
    expect(await scheduleNativeMemory(home, { ...options, ...changed, command: cron.command })).toMatchObject({ reused: true });
    expect(cron.writes()).toBe(1);
  });

  it('refuses an edited, partial, duplicated or untagged memory job without changing anything', async () => {
    const seed = table('');
    await scheduleNativeMemory(home, { ...options, command: seed.command });
    const block = seed.text();
    const lines = block.trimEnd().split('\n');
    for (const original of [
      block + block,
      lines.slice(0, -1).join('\n') + '\n',
      lines.slice(1).join('\n') + '\n',
      block.replace('30 12 * * *', '0 3 * * *'),
      block.replace(' memory reflect &&', ' memory reflect --max-concurrency 3 &&'),
      block.replace(' backup now --scheduled;', ' backup now --scheduled; unrelated-command;'),
      block.replace(' memory observe --days 3', ' memory observe --days 3; unrelated-command'),
      block.replace("cd '/fixture/oxbell' && /usr/bin/env -i HOME='/fixture/user' PATH='/usr/local/bin:/usr/bin:/bin' SHELL=/bin/sh OXBELL_HOME_DIR='/fixture/oxbell' '/bin/node'",
        "cd '/fixture/oxbell' && /usr/bin/env -i HOME='/fixture/user' PATH='/usr/local/bin:/usr/bin:/bin' SHELL=/bin/sh OXBELL_HOME_DIR='/fixture/oxbell' '/other/node'"),
      block.replace(lines[3]!, `${lines[3]}\n0 0 * * * user-job`),
      `${lines[4]}\n`,
    ]) {
      const cron = table(original);
      await expect(scheduleNativeMemory(home, { ...options, path: '/new/bin', command: cron.command })).rejects.toMatchObject({ code: 'scheduler-mismatch' });
      expect(cron.text()).toBe(original);
      expect(cron.writes()).toBe(0);
    }
  });

  it('refuses Windows, and an invalid HOME or PATH, before reading crontab', async () => {
    for (const [invalid, code] of [
      [{ platform: 'win32' }, 'scheduler-platform'],
      [{ userHome: 'relative' }, 'scheduler-path'],
      [{ path: '/bin\nSHELL=/elsewhere' }, 'scheduler-path'],
    ] as const) {
      const command = vi.fn<CronCommand>();
      await expect(scheduleNativeMemory(home, { ...options, ...invalid, command })).rejects.toMatchObject({ code });
      expect(command).not.toHaveBeenCalled();
    }
    await expect(scheduleNativeMemory(home, { ...options, platform: 'win32', command: vi.fn<CronCommand>() }))
      .rejects.toThrow('The memory jobs need Linux or macOS system cron; they do not run on Windows.');
  });
});

describe('the generated memory job lines', () => {
  it.skipIf(process.platform === 'win32')('runs archive, cleanup then backup only after each preceding step succeeds', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'oxbell-memory-order-')));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const selected = join(root, 'oxbell');
    mkdirSync(join(selected, 'native'), { recursive: true });
    const node = join(root, 'node');
    const cron = table('');
    await scheduleNativeMemory(selected, { ...options, executable: node, cli: '/opt/oxbell/bin/oxbell.mjs', userHome: root, path: '/usr/bin:/bin', command: cron.command });
    const line = blockOf(cron.text(), selected)[4]!.slice(MEMORY_JOBS.reflect.schedule.length + 1);
    for (const failed of ['none', 'reflect', 'archive', 'cleanup']) {
      writeFileSync(join(root, 'order'), '');
      writeFileSync(node, `#!/bin/sh\nprintf '%s\\n' "$3" >> '${root}/order'\nif [ "$3" = ${failed} ]; then exit 9; fi\n`);
      chmodSync(node, 0o755);
      execFileSync('/bin/sh', ['-c', line], { env: { PATH: '/usr/bin:/bin' } });
      const order = ['reflect', 'archive', 'cleanup', 'now'];
      expect(readFileSync(join(root, 'order'), 'utf8')).toBe(`${order.slice(0, failed === 'none' ? 4 : order.indexOf(failed) + 1).join('\n')}\n`);
    }
  });

  it.skipIf(process.platform === 'win32')('start OxBell in the home with only four variables and keep a private log', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'oxbell-memory-cron-')));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const selected = join(root, 'oxbell home');
    mkdirSync(join(selected, 'native'), { recursive: true });
    // A stand-in for Node that records what cron would start.
    const node = join(root, 'node');
    writeFileSync(node, `#!/bin/sh\nprintf '%s\\n' "$PWD" "$@" > '${root}/argv'\nenv | LC_ALL=C sort > '${root}/env'\necho "run output"\n`);
    chmodSync(node, 0o755);
    const cron = table('');
    await scheduleNativeMemory(selected, { ...options, executable: node, cli: '/opt/oxbell/bin/oxbell.mjs', userHome: root, path: '/usr/bin:/bin', command: cron.command });
    const lines = blockOf(cron.text(), selected);
    for (const [index, job] of [[3, 'observe'], [4, 'reflect']] as const) {
      const schedule = MEMORY_JOBS[job].schedule;
      expect(lines[index]!.startsWith(`${schedule} `)).toBe(true);
      execFileSync('/bin/sh', ['-c', lines[index]!.slice(schedule.length + 1)], { cwd: '/', env: { PATH: '/usr/bin:/bin', SECRET_SENTINEL: 'not-inherited' } });
      expect(readFileSync(join(root, 'argv'), 'utf8').trim().split('\n'))
        .toEqual([selected, '/opt/oxbell/bin/oxbell.mjs', ...(job === 'reflect' ? ['backup', 'now', '--scheduled'] : MEMORY_JOBS[job].command.split(' '))]);
      // Only the four set variables, plus what the stand-in's own shell adds.
      const shellOwn = new Set(['PWD', 'OLDPWD', 'SHLVL', '_', '__CF_USER_TEXT_ENCODING']);
      expect(readFileSync(join(root, 'env'), 'utf8').trim().split('\n').filter(line => !shellOwn.has(line.split('=')[0]!)))
        .toEqual([`OXBELL_HOME_DIR=${selected}`, `HOME=${root}`, 'PATH=/usr/bin:/bin', 'SHELL=/bin/sh'].sort());
      const log = join(selected, 'native', MEMORY_JOBS[job].log);
      expect(readFileSync(log, 'utf8')).toBe('run output\n'.repeat(job === 'reflect' ? 4 : 1));
      expect(statSync(log).mode & 0o777).toBe(0o600);
    }
  });
});
