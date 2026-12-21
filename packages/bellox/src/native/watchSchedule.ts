import { spawn } from 'node:child_process';
import { userInfo } from 'node:os';
import { isAbsolute } from 'node:path';
import { NativeError } from './store.js';

export type CronCommand = (args: readonly string[], input?: string) => Promise<{ code: number; stdout: string; stderr: string }>;
const MAX_STDOUT = 1024 * 1024;
const MAX_STDERR = 65536;
const WATCH_LOG_BYTES = 65536;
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
function invalidCronText(text: string): boolean {
  return [...text].some(character => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || code === 0x7f || character === '%';
  });
}
function quote(text: string): string {
  // Cron interprets percent signs before invoking the shell, even inside quotes.
  if (!text || invalidCronText(text)) throw new NativeError('scheduler-path', 'Cron paths and environment must be nonempty and contain no controls or percent signs.');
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

function watchEntry(home: string, cli: string, executable: string, path: string, userHome: string, boundedLog = true): string {
  // tail drains the entire stream without cutting off the watcher or retaining
  // its full output in memory. Overwrite one bounded diagnostic per pass; the
  // durable delivery receipts remain separate. Fixed paths work on Linux/macOS.
  const log = quote(`${home}/native/docs-watch.log`);
  const output = boundedLog ? ` 2>&1 | /usr/bin/tail -c ${WATCH_LOG_BYTES} > ${log}` : ` >> ${log} 2>&1`;
  return `* * * * * umask 077; cd ${quote(home)} && /usr/bin/env -i HOME=${quote(userHome)} PATH=${quote(path)} SHELL=/bin/sh BELLOX_HOME_DIR=${quote(home)} ${quote(executable)} ${quote(cli)} hub watch --once --json${output}`;
}

/** Recognize the complete generated command, not just its comment or a substring.
 * Shell-quoted values can change across Node upgrades and terminal environments.
 * Re-rendering the parsed values rules out extra commands or redirected output.
 */
function ownedBlock(lines: string[], home: string, tag: string): boolean {
  if (lines.length !== 7 || lines[0] !== tag || lines[1] !== 'SHELL=/bin/sh' || lines[6] !== `${tag}:end`
    || !/^\s*HOME\s*=/.test(lines[4]!) || !/^\s*SHELL\s*=/.test(lines[5]!)) return false;
  const quoted = String.raw`'((?:[^'\r\n]|'"'"')*)'`;
  // Recognize the previous append-only form too, so setup upgrades that owned
  // block in place without creating a second schedule.
  const pattern = new RegExp(`^\\* \\* \\* \\* \\* umask 077; cd ${quoted} && /usr/bin/env -i HOME=${quoted} PATH=${quoted} SHELL=/bin/sh BELLOX_HOME_DIR=${quoted} ${quoted} ${quoted} hub watch --once --json(?: >> ${quoted} 2>&1| 2>&1 \\| /usr/bin/tail -c ${WATCH_LOG_BYTES} > ${quoted})$`);
  const match = pattern.exec(lines[3]!);
  if (!match) return false;
  const [cwd, userHome, path, recordedHome, executable, cli, oldLog, boundedLog] = match.slice(1).map(value => value?.replace(/'"'"'/g, "'"));
  const log = boundedLog ?? oldLog;
  if (cwd !== home || recordedHome !== home || log !== `${home}/native/docs-watch.log`) return false;
  try {
    [userHome!, executable!, cli!].forEach(absolute);
    if (!path || path.split(':').some(component => !isAbsolute(component))) return false;
    return lines[2] === cronHome(userHome!) && lines[3] === watchEntry(home, cli!, executable!, path, userHome!, boundedLog !== undefined);
  } catch { return false; }
}

/** Replace one positively identified job in a single crontab install. */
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
  const suppliedPath = options.path ?? process.env.PATH ?? '';
  if (invalidCronText(suppliedPath)) throw new NativeError('scheduler-path', 'Cron PATH cannot contain controls or percent signs.');
  // Interactive shells commonly add empty/relative entries. Never carry their
  // implicit working-directory search into cron; keep safe directories in order.
  const directories = [...new Set(suppliedPath.split(':').filter(component => isAbsolute(component)))];
  const path = directories.length ? directories.join(':') : '/usr/bin:/bin';
  quote(path);
  const tag = `# bellox-native-watch:${Buffer.from(home).toString('base64url')}`;
  const entry = watchEntry(home, cli, executable, path, userHome);
  const run = options.command ?? command;
  const list = await run(['-l']);
  const current = cronText(list);
  const lines = current.split('\n');
  const starts = lines.flatMap((line, i) => line.trim() === tag ? [i] : []);
  const ends = lines.flatMap((line, i) => line.trim() === `${tag}:end` ? [i] : []);
  const start = starts[0];
  const hasMarkers = starts.length > 0 || ends.length > 0;
  if (hasMarkers && (starts.length !== 1 || ends.length !== 1 || ends[0] !== start! + 6
    || !ownedBlock(lines.slice(start!, start! + 7), home, tag))) {
    throw new NativeError('scheduler-mismatch', 'The BellOx cron block is incomplete, duplicated or has unrecognized content. Inspect crontab -l and repair that block before retrying. It was kept unchanged; no duplicate was added.');
  }
  // A command with the right home but no intact ownership block is not ours to
  // replace. Also do not append another copy alongside it.
  if (lines.some((line, index) => !(hasMarkers && index >= start! && index <= start! + 6)
    && !line.trimStart().startsWith('#') && line.includes(`BELLOX_HOME_DIR=${quote(home)}`) && line.includes(' hub watch'))) {
    throw new NativeError('scheduler-mismatch', 'An untagged watcher for this BellOx home already exists. Inspect crontab -l and resolve its ownership before retrying. No duplicate was added.');
  }
  const restoreHome = hasMarkers ? lines[start! + 4]! : previousAssignment(current, 'HOME', defaultHomeAssignment);
  const restoreShell = hasMarkers ? lines[start! + 5]! : previousAssignment(current, 'SHELL', 'SHELL=/bin/sh');
  const block = [tag, 'SHELL=/bin/sh', homeAssignment, entry, restoreHome, restoreShell, `${tag}:end`];
  // Keep the surrounding bytes and the original environment restoration lines.
  // There is no remove/install interval in which a second watcher can be added.
  const next = hasMarkers
    ? [...lines.slice(0, start), ...block, ...lines.slice(start! + 7)].join('\n')
    : `${current}${block.join('\n')}\n`;
  if (next === current) return { scheduled: true, reused: true, scheduler: 'cron', schedule: '* * * * *' };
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
