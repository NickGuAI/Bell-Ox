import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { type CommentThread, listComments, replyToThread, resolveThread } from './comments.js';
import { publishArtifact } from './publish.js';
import { ArtifactError, type ArtifactRecord, oxbellHome, listArtifacts } from './record.js';
import { MIN_VERCEL_VERSION, VercelError } from './vercel.js';

export interface ArtifactCommandIO {
  /** Standard output, one call per block of text. */
  print?: (text: string) => void;
  /** Standard error. */
  error?: (text: string) => void;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** OxBell home; `oxbellHome(env)` when not given. */
  home?: string;
  /** Standard input, for `reply --file -`. */
  stdin?: () => Promise<string>;
}

type Action = 'publish' | 'list' | 'comments' | 'reply' | 'resolve';

// Usage, number of positional arguments, and options besides --json, for each command.
const COMMANDS: Record<Action, { usage: string; positionals: number; options: readonly string[] }> = {
  publish: { usage: 'oxbell artifact publish <path> [--json]', positionals: 1, options: [] },
  list: { usage: 'oxbell artifact list [--json]', positionals: 0, options: [] },
  comments: { usage: 'oxbell artifact comments <artifact> [--new] [--json]', positionals: 1, options: ['new'] },
  reply: {
    usage: 'oxbell artifact reply <artifact> <thread> (--message TEXT | --file PATH) [--json]',
    positionals: 2,
    options: ['message', 'file'],
  },
  resolve: { usage: 'oxbell artifact resolve <artifact> <thread> [--message TEXT] [--json]', positionals: 2, options: ['message'] },
};

export const ARTIFACT_HELP = `oxbell artifact - HTML pages as previews in your own Vercel account, with comments

Usage:
${Object.values(COMMANDS).map((command) => `  ${command.usage}`).join('\n')}

publish deploys an .html file or a folder as a preview deployment with your own
vercel, and prints its link. No other command uploads anything.
Open the link and comment on the page with the Vercel Toolbar. comments --new
returns each comment once: poll it, as Vercel has no webhook for comments.
<artifact> is a name from list, a link, or the published path. A thread ID that
starts with - goes after --: oxbell artifact resolve report -- -x7Kq
Needs the Vercel CLI ${MIN_VERCEL_VERSION} or later, signed in with vercel login.
Only members of your Vercel team can comment. See docs/ARTIFACTS.md.`;

class UsageError extends Error {}

/** The artifact without OxBell's bookkeeping of returned comments. */
function shown(artifact: ArtifactRecord): Omit<ArtifactRecord, 'seen'> {
  const copy: Partial<ArtifactRecord> = { ...artifact };
  delete copy.seen;
  return copy as Omit<ArtifactRecord, 'seen'>;
}

function parse(args: readonly string[], command: { usage: string; positionals: number; options: readonly string[] }) {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: { json: { type: 'boolean' }, new: { type: 'boolean' }, message: { type: 'string' }, file: { type: 'string' } },
    });
  } catch {
    throw new UsageError(`Usage: ${command.usage}`);
  }
  const extra = Object.keys(parsed.values).filter((name) => name !== 'json' && !command.options.includes(name));
  if (parsed.positionals.length !== command.positionals || extra.length > 0) throw new UsageError(`Usage: ${command.usage}`);
  return parsed;
}

function describeThreads(threads: readonly CommentThread[], onlyNew: boolean): string {
  if (threads.length === 0) return onlyNew ? 'No new comments.' : 'No open comment threads.';
  return threads.map((thread) => [
    `Thread ${thread.id}${thread.page ? ` on ${thread.page}` : ''}`,
    ...thread.messages.map((message) => {
      const head = `  ${message.new ? '[new] ' : ''}${message.author ?? 'unknown'}${message.createdAt ? `, ${message.createdAt}` : ''}:`;
      return `${head}\n${(message.text ?? '').split('\n').map((line) => `    ${line}`).join('\n')}`;
    }),
  ].join('\n')).join('\n\n');
}

/**
 * Runs `oxbell artifact <command>`. Prints text, or one JSON document with --json (on failure
 * `{ "error", "code" }`), and returns the exit code: it never throws for a failed command.
 */
export async function handleArtifactCommand(args: readonly string[], io: ArtifactCommandIO = {}): Promise<number> {
  const print = io.print ?? ((text: string) => console.log(text));
  const printError = io.error ?? ((text: string) => console.error(text));
  const json = args.includes('--json');
  const [action, ...rest] = args;
  try {
    if (action === undefined || action === 'help' || action === '--help' || action === '-h') {
      print(ARTIFACT_HELP);
      return 0;
    }
    if (!Object.hasOwn(COMMANDS, action)) throw new UsageError(`Unknown artifact command: ${action}. Run: oxbell artifact --help`);
    const command = COMMANDS[action as Action];
    const { values, positionals } = parse(rest, command);
    if (action === 'reply' && (values.message === undefined) === (values.file === undefined)) {
      throw new UsageError(`Usage: ${command.usage}`);
    }

    const env = io.env ?? process.env;
    const cwd = io.cwd ?? process.cwd();
    const options = { env, cwd, home: io.home ?? oxbellHome(env) };
    const [first = '', second = ''] = positionals;
    if (action === 'publish') {
      const { artifact, created } = await publishArtifact(first, options);
      print(json ? JSON.stringify({ artifact: shown(artifact), created }) : [
        artifact.url,
        `${created ? 'New artifact' : 'New version of'} ${artifact.name}, a preview in the Vercel project ${artifact.project.name}.`,
        `Comment on the page with the Vercel Toolbar. Read comments: oxbell artifact comments ${artifact.name} --new`,
      ].join('\n'));
    } else if (action === 'list') {
      const artifacts = await listArtifacts(options.home);
      print(json ? JSON.stringify({ artifacts: artifacts.map(shown) }) : artifacts.length === 0
        ? 'No artifacts yet. Publish one with: oxbell artifact publish <path>'
        : artifacts.map((artifact) => [
          artifact.name,
          artifact.url,
          artifact.checked ? `${artifact.checked.openThreads} open threads at ${artifact.checked.at}` : 'comments not checked yet',
          artifact.source,
        ].join('\t')).join('\n'));
    } else if (action === 'comments') {
      const result = await listComments(first, { ...options, onlyNew: values.new === true });
      print(json ? JSON.stringify({ artifact: shown(result.artifact), threads: result.threads })
        : describeThreads(result.threads, values.new === true));
    } else if (action === 'reply') {
      const text = values.message ?? (values.file === '-'
        ? await (io.stdin ?? (async () => readFileSync(0, 'utf8')))()
        : await readFile(resolve(cwd, values.file ?? ''), 'utf8').catch(() => {
          throw new ArtifactError('not-found', `Cannot read the reply file ${values.file}.`);
        }));
      const result = await replyToThread(first, second, text, options);
      print(json ? JSON.stringify(result) : `Replied in thread ${result.thread}.`);
    } else {
      const result = await resolveThread(first, second, { ...options, message: values.message });
      print(json ? JSON.stringify(result) : `Resolved thread ${result.thread}${result.reply ? ', with a closing reply' : ''}.`);
    }
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof VercelError || error instanceof ArtifactError ? error.code
      : error instanceof UsageError ? 'usage' : 'failed';
    const detail = error instanceof VercelError ? error.detail : undefined;
    if (json) print(JSON.stringify({ error: message, code, ...(detail ? { detail } : {}) }));
    else printError(`Error: ${message}${detail ? `\n${detail}` : ''}`);
    return error instanceof UsageError ? 2 : 1;
  }
}
