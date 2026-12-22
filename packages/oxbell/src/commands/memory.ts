/**
 * `oxbell memory`: what OldBlue and each project manager remember, and the two
 * jobs that keep it.
 *
 * `list` and `show` read the role folders (src/memory/roles.ts). `observe` and
 * `reflect` run the observer and one skill-driven memory session
 * with checkers from the package's memory/ folder (src/memory/jobs.ts). See docs/MEMORY.md.
 */
import { archiveMemory, archiveScheduledMemory } from '../memory/archiveTopics.js';
import { cleanupMemory } from '../memory/cleanupTopics.js';
import { inspectMemoryRun, clearMemoryRun, type TopicIO } from '../memory/topics.js';
import { parseArgs, type ParseArgsConfig } from 'node:util';

import { oxbellHome } from '../artifacts/record.js';
import { MemoryJobError, observeWindowStart, planMemoryJob, refuseUnsupportedPlatform, runMemoryJob, type MemoryJob, type ObserveInput } from '../memory/jobs.js';
import { observeRoles } from '../memory/observeScope.js';
import { listRoleMemory, MEMORY_LOAD_LIMIT_BYTES, readRoleMemory, type RoleMemorySummary } from '../memory/roles.js';
import { readNativeRole } from '../native/roleCommands.js';
import { nativeMemoryRoleId } from '../native/roleMemory.js';
import { readSession } from '../native/store.js';

export const MEMORY_USAGE = `oxbell memory: what OldBlue and each project manager remember

Usage:
  oxbell memory list [--json]
      Each role's memory files and their sizes.
  oxbell memory show <oldblue|project-id|memory-role-id> [--json] [--legacy]
      One role's working memory (L2) and long-term memory (L3).
      Native project IDs resolve to their own saved memory role. --legacy
      reads the literal legacy role ID when both kinds share a project ID.
  oxbell memory observe [DATE | --since DATE --until DATE | --days N]
      For each role with a saved session, add the evidence of that session
      on the previous day to the role's observations (L1). Only that
      session's transcripts are read; other sessions are never opened.
      --days N covers the last N days (1 to 14). The daily schedule that
      oxbell setup installs runs it with --days 3.
  oxbell memory archive <oldblue|project-id> [--json]
  oxbell memory archive --scheduled [--json]
      Move detailed points to private topic pages after owner opt-in and readback.
      --scheduled visits only already-existing seats with an allowed label.
  oxbell memory archive inspect [--json]
      Inspect a held run without reading or replaying remote pages.
  oxbell memory archive clear --reviewed-run RUN_ID [--json]
      Acknowledge the exact run after reviewing its pages and local files.
      Clears the hold only; it never replays writes or edits memory.
  oxbell memory cleanup [--scheduled] [--json]
      Merge topic pages, fix labels and indexes, and mark retired pages.
      --scheduled skips homes without memory archive opt-in.
  oxbell memory reflect [--model MODEL] [--no-timeout]
      One agent cleans every seat in turn, then prepares repeated rules as Hub Global Rules candidates.
      The weekly schedule runs it for every role, with a five-hour limit.
      --no-timeout disables that limit.

A session of OldBlue or of a project manager loads its own role's L2 and L3,
at most 64 KiB of each. Workers and reviewers load no memory.
observe and reflect need Python 3.9 or later and the engine OldBlue was set
up with, Codex or Claude Code, on Linux or macOS.
`;

function parse(args: string[], options: ParseArgsConfig['options']): ReturnType<typeof parseArgs> {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('. ')[0] : String(error);
    throw new MemoryJobError('bad-arguments', `${reason}. See \`oxbell memory --help\`.`);
  }
}

function noMorePositionals(positionals: string[], allowed: number): void {
  if (positionals.length > allowed) {
    throw new MemoryJobError('bad-arguments', `Unexpected argument "${positionals[allowed]}". See \`oxbell memory --help\`.`);
  }
}

function size(bytes: number | null): string {
  if (bytes === null) return 'missing';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function loaded(file: { bytes: number | null; overLoadLimit: boolean }): string {
  return file.overLoadLimit ? `${size(file.bytes)} (first ${MEMORY_LOAD_LIMIT_BYTES / 1024} KiB loaded)` : size(file.bytes);
}

function listText(roles: RoleMemorySummary[]): string {
  if (roles.length === 0) return 'No role has a memory folder yet. OldBlue and each project manager get one when they are set up.';
  const rows = [
    ['Role', 'Name', 'Observations (L1)', 'Working (L2)', 'Long-term (L3)'],
    ...roles.map((role) => [role.id, role.name, size(role.observations.bytes), loaded(role.working), loaded(role.longTerm)]),
  ];
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column]!)).join('  ').trimEnd()).join('\n');
}

async function runJob(job: MemoryJob, args: string[], platform: NodeJS.Platform): Promise<number> {
  // On Windows, refuse before reading the arguments or looking for Python (docs/MEMORY.md).
  refuseUnsupportedPlatform(platform);
  const input = job === 'observe'
    ? (() => {
      const { values, positionals } = parse(args, { since: { type: 'string' }, until: { type: 'string' }, days: { type: 'string' } });
      noMorePositionals(positionals, 1);
      const days = values.days as string | undefined;
      // Digits only; observeArguments checks the range and names the limit.
      return { date: positionals[0], since: values.since as string | undefined, until: values.until as string | undefined,
        days: days === undefined ? undefined : /^\d+$/.test(days) ? Number(days) : Number.NaN };
    })()
    : (() => {
      const { values, positionals } = parse(args, {
        model: { type: 'string' },
        'no-timeout': { type: 'boolean' },
      });
      noMorePositionals(positionals, 0);
      return {
        model: values.model as string | undefined,
        noTimeout: values['no-timeout'] === true,
      };
    })();
  const home = oxbellHome();
  // The agents run on OldBlue's engine; a record from before engines were
  // saved is Codex. Without an OldBlue, Codex.
  const oldblue = await readSession(home);
  const plan = planMemoryJob(job, input, { oxbellHome: home, platform, engine: oldblue ? oldblue.provider ?? 'codex' : undefined });
  // The observer runs once per bound role, on a private copy of that role's
  // own session transcripts and L1 (src/memory/observeScope.ts).
  return job === 'observe' ? observeRoles(home, plan, observeWindowStart(input as ObserveInput)) : runMemoryJob(plan);
}

/** Runs one `oxbell memory` command; resolves with the exit code. `platform` is this system's unless a test names one. */
export async function handleMemoryCommand(args: string[], platform: NodeJS.Platform = process.platform, io: TopicIO = {}): Promise<number> {
  const [action, ...rest] = args;
  const home = io.home ?? oxbellHome();
  if (action === undefined || action === 'help' || action === '--help' || action === '-h' || rest.includes('--help') || rest.includes('-h')) {
    console.log(MEMORY_USAGE);
    return 0;
  }
  if (action === 'list') {
    const { values, positionals } = parse(rest, { json: { type: 'boolean' } });
    noMorePositionals(positionals, 0);
    const roles = await listRoleMemory(home);
    console.log(values.json ? JSON.stringify({ roles }, null, 2) : listText(roles));
    return 0;
  }
  if (action === 'show') {
    const { values, positionals } = parse(rest, { json: { type: 'boolean' }, legacy: { type: 'boolean' } });
    noMorePositionals(positionals, 1);
    const id = positionals[0];
    if (id === undefined) throw new MemoryJobError('bad-arguments', 'Name the role: `oxbell memory show oldblue`, or a Project ID.');
    const native = values.legacy ? undefined : await readNativeRole(home, id === 'oldblue' ? undefined : id);
    const roleId = native ? nativeMemoryRoleId(native.role === 'pm' ? native.projectId! : undefined) : id;
    const memory = await readRoleMemory(home, roleId);
    if (values.json) {
      console.log(JSON.stringify(memory, null, 2));
    } else {
      const section = (title: string, file: { path: string; text: string }) =>
        `## ${title}\n${file.path}\n\n${file.text.trim() ? file.text.trimEnd() : '(empty)'}`;
      console.log([`# ${memory.name} (${memory.id})`, section('Working memory (L2)', memory.working), section('Long-term memory (L3)', memory.longTerm)].join('\n\n'));
    }
    return 0;
  }
  if (action === 'archive' && ['inspect', 'clear'].includes(rest[0] ?? '')) {
    const command = rest[0]!;
    const { values, positionals } = parse(rest.slice(1), { json: { type: 'boolean' }, ...(command === 'clear' ? { 'reviewed-run': { type: 'string' as const } } : {}) });
    noMorePositionals(positionals, 0);
    if (command === 'clear' && typeof values['reviewed-run'] !== 'string') throw new MemoryJobError('bad-arguments', 'Supply --reviewed-run from memory archive inspect after reviewing that run.');
    const result = command === 'inspect' ? await inspectMemoryRun(home) : await clearMemoryRun(home, values['reviewed-run'] as string);
    console.log(JSON.stringify(result));
    return 0;
  }
  if (action === 'archive' || action === 'cleanup') {
    const { values, positionals } = parse(rest, { json: { type: 'boolean' }, scheduled: { type: 'boolean' } });
    noMorePositionals(positionals, action === 'archive' && !values.scheduled ? 1 : 0);
    if (action === 'archive' && !values.scheduled && !positionals[0]) throw new MemoryJobError('bad-arguments', 'Name one memory role to archive.');
    const result = action === 'archive' ? values.scheduled ? await archiveScheduledMemory(home, io) : await archiveMemory(home, positionals[0]!, io)
      : await cleanupMemory(home, io, values.scheduled === true);
    console.log(values.json ? JSON.stringify(result) : `Memory ${action}: ${result.state}.`);
    return 0;
  }
  if (action === 'observe' || action === 'reflect') return runJob(action, rest, platform);
  throw new MemoryJobError('bad-arguments', `Unknown memory command "${action}". See \`oxbell memory --help\`.`);
}
