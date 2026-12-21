import { spawn } from 'node:child_process';
import { userInfo } from 'node:os';
import { isAbsolute } from 'node:path';
import { NativeError } from './store.js';

export type CronCommand = (args: readonly string[], input?: string) => Promise<{ code: number; stdout: string; stderr: string }>;
const MAX_STDOUT = 1024 * 1024;
const MAX_STDERR = 65536;
const command: CronCommand = (args, input) => new Promise((resolve, reject) => {
  // Do not discover crontab through a caller's PATH or inherit loader/shell hooks.
  const child = spawn('/usr/bin/crontab', [...args], {
    cwd: '/', shell: false, stdio: ['pipe', 'pipe', 'pipe'],
    env: { HOME: userInfo().homedir, PATH: '/usr/bin:/bin', LC_ALL: 'C' },
  });
  let stdout = '', stderr = '', settled = false;
  const timer = setTimeout(() => fail('scheduler-timeout', 'System crontab timed out. Inspect it before retrying installation.'), 15000);
  function fail(code: string, message: string) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    child.kill();
    reject(new NativeError(code, message));
  }
  child.on('error', () => fail('scheduler-unavailable', 'The system crontab command is unavailable. No schedule was confirmed.'));
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (data: string) => {
    if (settled) return;
    stdout += data;
    if (Buffer.byteLength(stdout) > MAX_STDOUT) fail('scheduler-output', 'Crontab output exceeded the limit. No complete receipt was obtained.');
  });
  child.stderr.on('data', (data: string) => {
    if (settled) return;
    stderr += data;
    if (Buffer.byteLength(stderr) > MAX_STDERR) fail('scheduler-output', 'Crontab diagnostics exceeded the limit. No complete receipt was obtained.');
  });
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream.on('error', () => fail('scheduler-io', 'Could not transfer a complete crontab receipt. Inspect it before retrying.'));
  }
  child.on('close', (code, signal) => {
    if (settled) return;
    if (signal || code === null) { fail('scheduler-interrupted', 'Crontab was interrupted; its output is incomplete.'); return; }
    settled = true;
    clearTimeout(timer);
    resolve({ code, stdout, stderr });
  });
  child.stdin.end(input);
});
function quote(text: string): string {
  // Cron interprets percent signs before invoking the shell, even inside quotes.
  if (!text || /[\x00-\x1f\x7f%]/.test(text)) throw new NativeError('scheduler-path', 'Cron paths and environment must be nonempty and contain no controls or percent signs.');
  return `'${text.replace(/'/g, `'"'"'`)}'`;
}
function absolute(path: string): string {
  if (!isAbsolute(path)) throw new NativeError('scheduler-path', 'Cron paths must be absolute.');
  quote(path);
  return path;
}
function cronHome(path: string): string {
  // Cron assignment quoting is not shell quoting: embedded double quotes cannot
  // be escaped portably. Refuse them rather than changing the intended HOME.
  absolute(path);
  if (path.includes('"')) throw new NativeError('scheduler-path', 'Cron HOME cannot contain double quotes.');
  return `HOME="${path}"`;
}
function cronText(result: Awaited<ReturnType<CronCommand>>): string {
  const { code, stdout, stderr } = result;
  if (Buffer.byteLength(stdout) > MAX_STDOUT || Buffer.byteLength(stderr) > MAX_STDERR || /[\0\ufffd]/.test(stdout + stderr)) {
    throw new NativeError('scheduler-read', 'Crontab returned incomplete or invalid output. No schedule was installed.');
  }
  if (code === 0 && stderr === '' && (stdout === '' || stdout.endsWith('\n'))) return stdout;
  // C-locale, one complete diagnostic and absolutely no stdout. In particular,
  // never mistake partial existing jobs followed by this diagnostic for absence.
  if (code === 1 && stdout === ''
    && /^(?:(?:crontab|\/(?:[^\s/:]+\/)*crontab): )?no crontab for [A-Za-z0-9_][A-Za-z0-9_.@-]*\$?(?:\r?\n)?(?![\s\S])/.test(stderr)) return '';
  throw new NativeError('scheduler-read', 'Could not read the complete system crontab. No schedule was installed.');
}
function previousAssignment(prefix: string, key: 'HOME' | 'SHELL', fallback: string): string {
  const pattern = new RegExp(`^\\s*${key}\\s*=`);
  return prefix.split('\n').filter(line => pattern.test(line)).at(-1) ?? fallback;
}

/** Install the same one-minute job once; retain all unrelated crontab entries. */
export async function scheduleNativeWatch(home: string, options: {
  cli?: string; executable?: string; path?: string; userHome?: string;
  platform?: string; command?: CronCommand;
} = {}) {
  const platform = options.platform ?? process.platform;
  if (!['linux', 'darwin'].includes(platform)) throw new NativeError('scheduler-platform', 'Native Docs scheduling supports Linux and macOS system cron.');
  const cli = options.cli ?? process.argv[1];
  const executable = options.executable ?? process.execPath;
  if (!cli) throw new NativeError('scheduler-path', 'The watcher needs an absolute CLI path.');
  [home, cli, executable].forEach(absolute);
  const accountHome = userInfo().homedir;
  const userHome = options.userHome ?? accountHome;
  const homeAssignment = cronHome(userHome);
  const defaultHomeAssignment = cronHome(accountHome);
  const path = options.path ?? process.env.PATH ?? '';
  // Empty and relative PATH components search an uncontrolled working directory.
  if (!path || path.split(':').some(component => !isAbsolute(component))) {
    throw new NativeError('scheduler-path', 'Cron PATH must contain only nonempty absolute directories.');
  }
  quote(path);
  const tag = `# bellox-native-watch:${Buffer.from(home).toString('base64url')}`;
  const entry = `* * * * * umask 077; cd ${quote(home)} && /usr/bin/env -i HOME=${quote(userHome)} PATH=${quote(path)} SHELL=/bin/sh BELLOX_HOME_DIR=${quote(home)} ${quote(executable)} ${quote(cli)} hub watch --once --json >> ${quote(`${home}/native/docs-watch.log`)} 2>&1`;
  const block = (prefix: string) => [tag, 'SHELL=/bin/sh', homeAssignment, entry,
    previousAssignment(prefix, 'HOME', defaultHomeAssignment), previousAssignment(prefix, 'SHELL', 'SHELL=/bin/sh'),
    `${tag}:end`];
  const run = options.command ?? command;
  const list = await run(['-l']);
  const current = cronText(list);
  const lines = current.split('\n');
  const matches = lines.flatMap((line, i) => line === tag ? [i] : []);
  if (matches.length) {
    const start = matches[0]!;
    const expected = block(lines.slice(0, start).join('\n'));
    if (matches.length !== 1 || expected.some((line, offset) => lines[start + offset] !== line)) {
      throw new NativeError('scheduler-mismatch', 'The saved cron job has different settings. It was not replaced.');
    }
    return { scheduled: true, reused: true, scheduler: 'cron', schedule: '* * * * *' };
  }
  const next = `${current}${block(current).join('\n')}\n`;
  if (Buffer.byteLength(next) > MAX_STDOUT) throw new NativeError('scheduler-output', 'The combined crontab exceeds the receipt limit. No schedule was installed.');
  // Refuse to overwrite jobs installed while this command prepared its entry.
  const latest = await run(['-l']);
  cronText(latest);
  if (latest.code !== list.code || latest.stdout !== list.stdout || latest.stderr !== list.stderr) {
    throw new NativeError('scheduler-changed', 'The crontab changed during installation. Retry against the current entries.');
  }
  const result = await run(['-'], next);
  if (result.code !== 0 || result.stderr !== '' || result.stdout !== '') throw new NativeError('scheduler-write', 'The system scheduler did not confirm installation. Inspect crontab before retrying.');
  const after = await run(['-l']);
  if (after.code !== 0 || after.stderr !== '' || after.stdout !== next) throw new NativeError('scheduler-unconfirmed', 'Could not verify the installed cron job. Inspect crontab before retrying.');
  return { scheduled: true, reused: false, scheduler: 'cron', schedule: '* * * * *' };
}
