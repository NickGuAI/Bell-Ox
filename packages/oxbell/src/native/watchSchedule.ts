import { spawn } from 'node:child_process';
import { userInfo } from 'node:os';
import { isAbsolute } from 'node:path';
import { NativeError } from './store.js';

export type CronCommand = (args: readonly string[], input?: string) => Promise<{ code: number; stdout: string; stderr: string }>;
const MAX_STDOUT = 1024 * 1024;
const MAX_STDERR = 65536;
/** Each scheduled job keeps only the last 64 KiB of its latest run's output. */
export const CRON_LOG_BYTES = 65536;
const WATCH_LOG_BYTES = CRON_LOG_BYTES;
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
export function quote(text: string): string {
  // Cron interprets percent signs before invoking the shell, even inside quotes.
  if (!text || invalidCronText(text)) throw new NativeError('scheduler-path', 'Cron paths and environment must be nonempty and contain no controls or percent signs.');
  return `'${text.replace(/'/g, `'"'"'`)}'`;
}
export function absolute(path: string): string {
  if (!isAbsolute(path)) throw new NativeError('scheduler-path', 'Cron paths must be absolute.');
  quote(path);
  return path;
}
export function cronHome(path: string): string {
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
  return `* * * * * umask 077; cd ${quote(home)} && /usr/bin/env -i HOME=${quote(userHome)} PATH=${quote(path)} SHELL=/bin/sh OXBELL_HOME_DIR=${quote(home)} ${quote(executable)} ${quote(cli)} hub watch --once --json${output}`;
}

/** Recognize the complete generated command, not just its comment or a substring.
 * Shell-quoted values can change across Node upgrades and terminal environments.
 * Re-rendering the parsed values rules out extra commands or redirected output.
 */
function ownedBlock(lines: readonly string[], home: string, tag: string): boolean {
  if (lines.length !== 7 || lines[0] !== tag || lines[1] !== 'SHELL=/bin/sh' || lines[6] !== `${tag}:end`
    || !/^\s*HOME\s*=/.test(lines[4]!) || !/^\s*SHELL\s*=/.test(lines[5]!)) return false;
  const quoted = String.raw`'((?:[^'\r\n]|'"'"')*)'`;
  // Recognize the previous append-only form too, so setup upgrades that owned
  // block in place without creating a second schedule.
  const pattern = new RegExp(`^\\* \\* \\* \\* \\* umask 077; cd ${quoted} && /usr/bin/env -i HOME=${quoted} PATH=${quoted} SHELL=/bin/sh OXBELL_HOME_DIR=${quoted} ${quoted} ${quoted} hub watch --once --json(?: >> ${quoted} 2>&1| 2>&1 \\| /usr/bin/tail -c ${WATCH_LOG_BYTES} > ${quoted})$`);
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

export interface CronOptions {
  cli?: string; executable?: string; path?: string; userHome?: string;
  platform?: string; command?: CronCommand;
}

/** The checked values that every OxBell job line is built from. */
export interface CronLaunch { cli: string; executable: string; path: string; userHome: string; run: CronCommand }

/** Check everything before reading crontab: absolute launch paths, a HOME that
 * cron can assign, and a PATH without working-directory searches. */
export function cronLaunch(home: string, options: CronOptions, subject: string): CronLaunch {
  const cli = options.cli ?? process.argv[1];
  const executable = options.executable ?? process.execPath;
  if (!cli) throw new NativeError('scheduler-path', `${subject} needs an absolute CLI path.`);
  [home, cli, executable].forEach(absolute);
  const accountHome = userInfo().homedir;
  const userHome = options.userHome ?? accountHome;
  cronHome(userHome);
  cronHome(accountHome);
  const suppliedPath = options.path ?? process.env.PATH ?? '';
  if (invalidCronText(suppliedPath)) throw new NativeError('scheduler-path', 'Cron PATH cannot contain controls or percent signs.');
  // Interactive shells commonly add empty/relative entries. Never carry their
  // implicit working-directory search into cron; keep safe directories in order.
  const directories = [...new Set(suppliedPath.split(':').filter(component => isAbsolute(component)))];
  const path = directories.length ? directories.join(':') : '/usr/bin:/bin';
  quote(path);
  return { cli, executable, path, userHome, run: options.command ?? command };
}

/** One OxBell-owned crontab block: its tag line, SHELL and HOME for its jobs,
 * the jobs, the crontab's earlier HOME and SHELL, then the tag's end line. */
export interface CronBlock {
  tag: string;
  userHome: string;
  jobs: readonly string[];
  /** An existing block is ours only when it is a complete copy that re-renders exactly. */
  owned: (lines: readonly string[]) => boolean;
  /** A job line outside the block that runs the same work for this OxBell home. */
  untagged: (line: string) => boolean;
  /** Names used in errors: the block, and an untagged copy of its job. */
  names: { block: string; job: string };
}

/** The current crontab, complete or not at all. */
export async function readCrontab(run: CronCommand): Promise<string> {
  return cronText(await run(['-l']));
}

/** Replace one positively identified block in a single crontab install. */
export async function installCronBlock(block: CronBlock, run: CronCommand): Promise<{ reused: boolean }> {
  const size = block.jobs.length + 6;
  const homeAssignment = cronHome(block.userHome);
  const defaultHomeAssignment = cronHome(userInfo().homedir);
  const list = await run(['-l']);
  const current = cronText(list);
  const lines = current.split('\n');
  const starts = lines.flatMap((line, i) => line.trim() === block.tag ? [i] : []);
  const ends = lines.flatMap((line, i) => line.trim() === `${block.tag}:end` ? [i] : []);
  const start = starts[0];
  const hasMarkers = starts.length > 0 || ends.length > 0;
  if (hasMarkers && (starts.length !== 1 || ends.length !== 1 || ends[0] !== start! + size - 1
    || !block.owned(lines.slice(start!, start! + size)))) {
    throw new NativeError('scheduler-mismatch', `The OxBell ${block.names.block} is incomplete, duplicated or has unrecognized content. Inspect crontab -l and repair that block before retrying. It was kept unchanged; no duplicate was added.`);
  }
  // A command with the right home but no intact ownership block is not ours to
  // replace. Also do not append another copy alongside it.
  if (lines.some((line, index) => !(hasMarkers && index >= start! && index < start! + size)
    && !line.trimStart().startsWith('#') && block.untagged(line))) {
    throw new NativeError('scheduler-mismatch', `An untagged ${block.names.job} for this OxBell home already exists. Inspect crontab -l and resolve its ownership before retrying. No duplicate was added.`);
  }
  const restoreHome = hasMarkers ? lines[start! + size - 3]! : previousAssignment(current, 'HOME', defaultHomeAssignment);
  const restoreShell = hasMarkers ? lines[start! + size - 2]! : previousAssignment(current, 'SHELL', 'SHELL=/bin/sh');
  const replacement = [block.tag, 'SHELL=/bin/sh', homeAssignment, ...block.jobs, restoreHome, restoreShell, `${block.tag}:end`];
  // Keep the surrounding bytes and the original environment restoration lines.
  // There is no remove/install interval in which a second copy can be added.
  const next = hasMarkers
    ? [...lines.slice(0, start), ...replacement, ...lines.slice(start! + size)].join('\n')
    : `${current}${replacement.join('\n')}\n`;
  if (next === current) return { reused: true };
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
  return { reused: false };
}

/** Replace one positively identified job in a single crontab install. */
export async function scheduleNativeWatch(home: string, options: CronOptions = {}) {
  const platform = options.platform ?? process.platform;
  if (!['linux', 'darwin'].includes(platform)) throw new NativeError('scheduler-platform', 'Native Docs scheduling supports Linux and macOS system cron.');
  const launch = cronLaunch(home, options, 'The watcher');
  const tag = `# oxbell-native-watch:${Buffer.from(home).toString('base64url')}`;
  const { reused } = await installCronBlock({
    tag, userHome: launch.userHome,
    jobs: [watchEntry(home, launch.cli, launch.executable, launch.path, launch.userHome)],
    owned: lines => ownedBlock(lines, home, tag),
    untagged: line => line.includes(`OXBELL_HOME_DIR=${quote(home)}`) && line.includes(' hub watch'),
    names: { block: 'cron block', job: 'watcher' },
  }, launch.run);
  return { scheduled: true, reused, scheduler: 'cron', schedule: '* * * * *' };
}
