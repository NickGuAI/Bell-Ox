import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { NativeError } from './store.js';

export type CronCommand = (args: readonly string[], input?: string) => Promise<{ code: number; stdout: string; stderr: string }>;
const command: CronCommand = (args, input) => new Promise((resolve, reject) => {
  const child = spawn('crontab', [...args], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } });
  let stdout = '', stderr = '';
  const timer = setTimeout(() => { child.kill(); reject(new NativeError('scheduler-timeout', 'System crontab timed out. Inspect it before retrying installation.')); }, 15000);
  child.on('error', () => { clearTimeout(timer); reject(new NativeError('scheduler-unavailable', 'Install and enable the system cron scheduler, then run bellox hub watch again.')); });
  child.stdout.on('data', data => { stdout += String(data); if (stdout.length > 1024 * 1024) child.kill(); });
  child.stderr.on('data', data => { stderr += String(data); if (stderr.length > 65536) child.kill(); });
  child.stdin.on('error', () => {});
  child.on('close', code => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
  child.stdin.end(input);
});
function quote(text: string): string {
  // Cron interprets percent signs before invoking the shell, even inside quotes.
  if (!text || /[\r\n\0%]/.test(text)) throw new NativeError('scheduler-path', 'Cron paths and environment must be nonempty and contain no newline, NUL or percent signs.');
  return `'${text.replace(/'/g, `'"'"'`)}'`;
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
  if (!cli || ![home, cli, executable].every(isAbsolute)) throw new NativeError('scheduler-path', 'The watcher needs absolute home, CLI and Node executable paths.');
  const tag = `# bellox-native-watch:${Buffer.from(home).toString('base64url')}`;
  const entry = `* * * * * umask 077; /usr/bin/env HOME=${quote(options.userHome ?? homedir())} PATH=${quote(options.path ?? process.env.PATH ?? '')} BELLOX_HOME_DIR=${quote(home)} ${quote(executable)} ${quote(cli)} hub watch --once --json >> ${quote(`${home}/native/docs-watch.log`)} 2>&1`;
  const run = options.command ?? command;
  const list = await run(['-l']);
  if (list.code !== 0 && !(list.code === 1 && /^no crontab for [^\r\n]+\s*$/i.test(list.stderr))) {
    throw new NativeError('scheduler-read', 'Could not read the system crontab. No schedule was installed.');
  }
  const current = list.code === 0 ? list.stdout : '';
  const lines = current.split('\n');
  const matches = lines.flatMap((line, i) => line === tag ? [i] : []);
  if (matches.length) {
    if (matches.length !== 1 || lines[matches[0]! + 1] !== entry) throw new NativeError('scheduler-mismatch', 'The saved cron job has a different command. Inspect it before replacing it.');
    return { scheduled: true, reused: true, scheduler: 'cron', schedule: '* * * * *' };
  }
  const next = `${current}${current && !current.endsWith('\n') ? '\n' : ''}${tag}\n${entry}\n`;
  // Refuse to overwrite jobs installed while this command prepared its entry.
  const latest = await run(['-l']);
  if (latest.code !== list.code || latest.stdout !== list.stdout || latest.stderr !== list.stderr) {
    throw new NativeError('scheduler-changed', 'The crontab changed during installation. Retry against the current entries.');
  }
  const result = await run(['-'], next);
  if (result.code !== 0) throw new NativeError('scheduler-write', 'The system scheduler did not confirm installation. Inspect crontab before retrying.');
  const after = await run(['-l']);
  if (after.code !== 0 || after.stdout !== next) throw new NativeError('scheduler-unconfirmed', 'Could not verify the installed cron job. Inspect crontab before retrying.');
  return { scheduled: true, reused: false, scheduler: 'cron', schedule: '* * * * *' };
}
