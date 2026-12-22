import { isAbsolute, join } from 'node:path';
import { missingNativeFile, readNativeFile, writeNativeFile } from './nativeMemoryFiles.js';
import { NativeError } from './store.js';
import { absolute, CRON_LOG_BYTES, cronHome, cronLaunch, installCronBlock, quote, readCrontab, type CronLaunch, type CronOptions } from './watchSchedule.js';

/**
 * The memory jobs, in this machine's local time (cron's). Midday, when laptops
 * are usually awake. Each observe covers the last three complete days, so a run
 * missed while the machine slept is caught up; already observed days add nothing.
 */
export const MEMORY_JOBS = {
  observe: { schedule: '30 12 * * *', when: 'daily at 12:30', command: 'memory observe --days 3', log: 'memory-observe.log' },
  reflect: { schedule: '30 16 * * 1', when: 'on Mondays at 16:30', command: 'memory reflect', log: 'memory-reflect.log' },
} as const;

export const MEMORY_SCHEDULE_SUMMARY = `observe ${MEMORY_JOBS.observe.when}, reflect, archive, then cleanup ${MEMORY_JOBS.reflect.when} (this machine's time)`;
type MemoryJobName = keyof typeof MEMORY_JOBS;
type Launch = Pick<CronLaunch, 'cli' | 'executable' | 'path' | 'userHome'>;

function memoryJob(job: MemoryJobName, home: string, launch: Launch, version: 'current' | 'cleanup-only' | 'legacy' = 'current'): string {
  // The same clean environment and bounded private log as the Hub check.
  const { schedule, command, log } = MEMORY_JOBS[job];
  const run = `/usr/bin/env -i HOME=${quote(launch.userHome)} PATH=${quote(launch.path)} SHELL=/bin/sh BELLOX_HOME_DIR=${quote(home)} ${quote(launch.executable)} ${quote(launch.cli)}`;
  // Group before piping: testing the pipeline would test tail's exit status,
  // and could start cleanup even when reflection failed.
  const commands = job === 'reflect' && version !== 'legacy'
    ? `{ ${run} ${command}${version === 'current' ? ` && ${run} memory archive --scheduled` : ''} && ${run} memory cleanup --scheduled; }`
    : `${run} ${command}`;
  return `${schedule} umask 077; cd ${quote(home)} && ${commands} 2>&1 | /usr/bin/tail -c ${CRON_LOG_BYTES} > ${quote(`${home}/native/${log}`)}`;
}

const QUOTED = String.raw`'((?:[^'\r\n]|'"'"')*)'`;
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const OBSERVE = new RegExp(`^${literal(MEMORY_JOBS.observe.schedule)} umask 077; cd ${QUOTED} && /usr/bin/env -i HOME=${QUOTED} PATH=${QUOTED} SHELL=/bin/sh BELLOX_HOME_DIR=${QUOTED} ${QUOTED} ${QUOTED} ${literal(MEMORY_JOBS.observe.command)} 2>&1 \\| /usr/bin/tail -c ${CRON_LOG_BYTES} > ${QUOTED}$`);

/** Recognize the complete generated block, so setup refreshes it in place after
 * Node, BellOx or PATH moved, and refuses anything edited or added inside it. */
function ownedMemoryBlock(lines: readonly string[], home: string, tag: string): 'current' | 'cleanup-only' | 'legacy' | false {
  if (lines.length !== 8 || lines[0] !== tag || lines[1] !== 'SHELL=/bin/sh' || lines[7] !== `${tag}:end`
    || !/^\s*HOME\s*=/.test(lines[5]!) || !/^\s*SHELL\s*=/.test(lines[6]!)) return false;
  const match = OBSERVE.exec(lines[3]!);
  if (!match) return false;
  const [, , userHome, path, , executable, cli] = match.map(value => value?.replace(/'"'"'/g, "'"));
  try {
    [userHome!, executable!, cli!].forEach(absolute);
    if (!path || path.split(':').some(component => !isAbsolute(component))) return false;
    const launch = { userHome: userHome!, executable: executable!, cli: cli!, path };
    // Re-rendering both jobs from one set of values checks the folder, the
    // home, the logs and that the two jobs start the same installation.
    if (lines[2] !== cronHome(userHome!) || lines[3] !== memoryJob('observe', home, launch)) return false;
    for (const version of ['current', 'cleanup-only', 'legacy'] as const) {
      if (lines[4] === memoryJob('reflect', home, launch, version)) return version;
    }
    return false;
  } catch { return false; }
}

const memoryTag = (home: string) => `# bellox-native-memory:${Buffer.from(home).toString('base64url')}`;

function refuseWindows(options: CronOptions) {
  const platform = options.platform ?? process.platform;
  if (!['linux', 'darwin'].includes(platform)) throw new NativeError('scheduler-platform', 'The memory jobs need Linux or macOS system cron; they do not run on Windows.');
}

/** Install or refresh the one memory block of this BellOx home; never runs a job. */
export async function scheduleNativeMemory(home: string, options: CronOptions = {}) {
  refuseWindows(options);
  const launch = cronLaunch(home, options, 'The memory schedule');
  const tag = memoryTag(home);
  const { reused } = await installCronBlock({
    tag, userHome: launch.userHome,
    jobs: [memoryJob('observe', home, launch), memoryJob('reflect', home, launch)],
    owned: lines => {
      const version = ownedMemoryBlock(lines, home, tag);
      if (version && version !== 'current') {
        throw new NativeError('scheduler-upgrade-required', 'The existing memory schedule is recognized and was kept unchanged. To adopt weekly archiving, review the memory block with crontab -e and add memory archive --scheduled after successful reflect and before cleanup. You can run bellox memory archive --scheduled followed by bellox memory cleanup --scheduled manually meanwhile.');
      }
      return version === 'current';
    },
    untagged: line => line.includes(`BELLOX_HOME_DIR=${quote(home)}`) && / memory (?:observe|reflect|archive|cleanup)(?:\s|$)/.test(line),
    names: { block: 'memory cron block', job: 'memory job' },
  }, launch.run);
  return { scheduled: true, reused, scheduler: 'cron', observe: MEMORY_JOBS.observe.schedule, reflect: MEMORY_JOBS.reflect.schedule };
}

const SCHEDULE_RECORD = 'memory-schedule.json';

async function readScheduleRecord(path: string): Promise<'on' | 'off' | undefined> {
  let text: string;
  try {
    text = (await readNativeFile(path, 4096)).toString('utf8');
  } catch (error) {
    if (missingNativeFile(error)) return undefined;
    throw error;
  }
  try {
    const value = JSON.parse(text) as { schemaVersion?: unknown; memoryJobs?: unknown };
    if (value.schemaVersion === 1 && (value.memoryJobs === 'on' || value.memoryJobs === 'off')) return value.memoryJobs;
  } catch {
    // Reported below.
  }
  throw new NativeError('invalid-record', 'The memory schedule record native/memory-schedule.json is damaged. It was kept unchanged, and no schedule was changed.');
}

/**
 * Setup's memory step. The first run installs the block and records that in
 * `native/memory-schedule.json`. A block that is missing later was removed by
 * the user: that choice is recorded, and setup never puts the block back.
 * Deleting the record turns the memory jobs on again at the next setup.
 */
export async function ensureNativeMemorySchedule(home: string, options: CronOptions = {}): Promise<'on' | 'off'> {
  refuseWindows(options);
  const record = join(home, 'native', SCHEDULE_RECORD);
  const saved = await readScheduleRecord(record);
  if (saved === 'off') return 'off';
  if (saved === 'on') {
    const launch = cronLaunch(home, options, 'The memory schedule');
    const tag = memoryTag(home);
    if (!(await readCrontab(launch.run)).split('\n').some((line) => line.trim() === tag)) {
      await writeNativeFile(record, `${JSON.stringify({ schemaVersion: 1, memoryJobs: 'off' })}\n`);
      return 'off';
    }
  }
  await scheduleNativeMemory(home, options);
  if (saved !== 'on') await writeNativeFile(record, `${JSON.stringify({ schemaVersion: 1, memoryJobs: 'on' })}\n`);
  return 'on';
}
