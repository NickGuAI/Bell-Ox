import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactOptions } from './publish.js';
import { ArtifactError, type ArtifactRecord, belloxHome, findArtifact, readRecord, writeRecord } from './record.js';
import { ensureVercel, outputTail, runFailure, runVercel, type Vercel, VercelError } from './vercel.js';

/** One message of a comment thread. */
export interface CommentMessage {
  id: string;
  author: string | undefined;
  text: string | undefined;
  createdAt: string | undefined;
  /** False once a `--new` poll has returned it, or when BellOx wrote it. */
  new: boolean;
}

/** One open comment thread, with all its messages. */
export interface CommentThread {
  id: string;
  /** The page the thread is pinned on, when Vercel names it. */
  page: string | undefined;
  messages: CommentMessage[];
  /** The thread as `vercel comments --json` printed it, with all its messages. */
  vercel: Record<string, unknown>;
}

export interface CommentsResult {
  artifact: ArtifactRecord;
  threads: CommentThread[];
}

// IDs and cursors that BellOx passes back to vercel: no shell metacharacter, no space. A thread
// ID may start with "-", so thread IDs go after "--" and other values are written as --name=value.
const VERCEL_TOKEN = /^[A-Za-z0-9_.:=/+-]+$/;
const MAX_PAGES = 100;

function token(value: unknown, what: string): string {
  if (typeof value === 'string' && VERCEL_TOKEN.test(value)) return value;
  throw new VercelError('failed', `vercel returned ${what} that BellOx cannot pass back: ${JSON.stringify(value)}`);
}

function threadId(value: string): string {
  if (VERCEL_TOKEN.test(value)) return value;
  throw new ArtifactError('invalid', `"${value}" is not a comment thread ID. Use an ID from \`bellox artifact comments\`.`);
}

function firstString(item: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

type CommentVercel = Vercel & { project: string; org: string };

/** Every comments request uses the saved project/team, with thread IDs after "--". */
async function vercelJson(
  vercel: CommentVercel,
  args: { subcommand: string; options: string[]; threads?: string[] },
  input?: string,
): Promise<Record<string, unknown>> {
  const what = `\`vercel comments ${args.subcommand}\``;
  const threads = args.threads === undefined ? [] : ['--', ...args.threads];
  const run = await runVercel(vercel, [
    'comments', args.subcommand, `--project=${vercel.project}`, `--scope=${vercel.org}`, ...args.options, '--json', ...threads,
  ], { input });
  if (run.exitCode !== 0) throw runFailure(run, what);
  try {
    const parsed: unknown = JSON.parse(run.stdout);
    if (typeof parsed === 'object' && parsed !== null) return parsed as Record<string, unknown>;
  } catch {
    // Reported below.
  }
  throw new VercelError('failed', `${what} printed no JSON.`, outputTail(run));
}

/** Every open thread of the project, from every page of `vercel comments list`. */
async function openThreads(vercel: CommentVercel): Promise<Record<string, unknown>[]> {
  const threads: Record<string, unknown>[] = [];
  let next: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await vercelJson(vercel, {
      subcommand: 'list',
      options: ['--all-branches', '--limit=100', ...(next ? [`--next=${next}`] : [])],
    });
    threads.push(...(Array.isArray(result.threads) ? result.threads.map(asObject) : []));
    const cursor = asObject(result.pagination).next;
    if (cursor === undefined || cursor === null) return threads;
    next = token(cursor, 'a page cursor');
  }
  throw new VercelError('failed', `\`vercel comments list\` returned more than ${MAX_PAGES} pages.`);
}

/** A listed thread carries a window of its messages; `inspect` reads all of them when the window is short. */
async function withAllMessages(vercel: CommentVercel, thread: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = token(thread.id, 'a thread ID');
  const { messages, messageCount } = thread;
  if (Array.isArray(messages) && typeof messageCount === 'number' && messageCount <= messages.length) return thread;
  return vercelJson(vercel, { subcommand: 'inspect', options: [], threads: [id] });
}

function toMessage(value: unknown, index: number, thread: string, seen: ReadonlySet<string>): CommentMessage {
  const message = asObject(value);
  const author = asObject(message.author);
  const id = typeof message.id === 'string' ? message.id : `${thread}#${index}`;
  const created = message.timestamp ?? message.createdAt;
  return {
    id,
    author: firstString(author, ['username', 'name', 'email', 'id']) ?? (typeof message.author === 'string' ? message.author : undefined),
    text: firstString(message, ['text', 'markdown', 'content', 'body']),
    createdAt: typeof created === 'number' ? new Date(created).toISOString() : typeof created === 'string' ? created : undefined,
    new: !seen.has(id),
  };
}

async function updateArtifact(home: string, name: string, change: (artifact: ArtifactRecord) => void): Promise<ArtifactRecord> {
  const artifacts = await readRecord(home);
  const artifact = artifacts.find((item) => item.name === name);
  if (artifact === undefined) throw new ArtifactError('not-found', `The artifact "${name}" left the record while BellOx was using it.`);
  change(artifact);
  await writeRecord(home, artifacts);
  return artifact;
}

function markSeen(artifact: ArtifactRecord, thread: string, messages: readonly string[]): void {
  artifact.seen[thread] = [...new Set([...(artifact.seen[thread] ?? []), ...messages])];
}

interface Context {
  home: string;
  artifact: ArtifactRecord;
  vercel: CommentVercel;
}

async function withContext<T>(reference: string, options: ArtifactOptions, action: (context: Context) => Promise<T>): Promise<T> {
  const home = options.home ?? belloxHome(options.env);
  const artifact = findArtifact(await readRecord(home), reference, options.cwd);
  const project = token(artifact.project.id, 'a project ID');
  const org = token(artifact.project.orgId, 'a team ID');
  const cwd = await mkdtemp(join(tmpdir(), 'bellox-comments-'));
  try {
    // A caller's .vercel link can choose an unrelated team even with --project.
    // Own the whole CLI context, including version/sign-in checks, without changing cwd globally.
    await mkdir(join(cwd, '.vercel'));
    await writeFile(join(cwd, '.vercel', 'project.json'), JSON.stringify({ projectId: project, orgId: org }));
    const vercel = await ensureVercel(options.env, { cwd });
    return await action({ home, artifact, vercel: { ...vercel, project, org } });
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function reply(context: Context, thread: string, text: string): Promise<Record<string, unknown>> {
  await verifyThread(context.vercel, thread);
  const message = await vercelJson(
    context.vercel,
    { subcommand: 'reply', options: ['--file=-'], threads: [thread] },
    text,
  );
  // The agent's own reply is not a new comment for the next poll.
  const id = message.id;
  if (typeof id === 'string') await updateArtifact(context.home, context.artifact.name, (current) => markSeen(current, thread, [id]));
  return message;
}

/** Vercel's thread APIs use only team/thread IDs; --project alone is not a write boundary. */
async function verifyThread(vercel: CommentVercel, id: string): Promise<void> {
  // `comments inspect --json` returns the Thread itself (not { thread }): id and projectId
  // must both match exactly. Missing identity is a refusal, never permission to write.
  const thread = await vercelJson(vercel, { subcommand: 'inspect', options: [], threads: [id] });
  if (thread.id !== id || thread.projectId !== vercel.project) {
    throw new VercelError('failed', 'Cannot verify comment thread belongs to the selected artifact. Refusing this write.');
  }
}

function replyText(text: string): string {
  if (text.trim() === '') throw new ArtifactError('invalid', 'The reply is empty.');
  return text;
}

/**
 * Reads the artifact's open comment threads with `vercel comments`. With `onlyNew`, returns
 * only threads with a message that no earlier `onlyNew` call returned, and remembers them,
 * so polling returns each comment once. Vercel has no webhook for comments: callers poll.
 */
export async function listComments(
  reference: string,
  options: ArtifactOptions & { onlyNew?: boolean } = {},
): Promise<CommentsResult> {
  return withContext(reference, options, async ({ home, artifact, vercel }) => {
    const threads: CommentThread[] = [];
    for (const listed of await openThreads(vercel)) {
      const thread = await withAllMessages(vercel, listed);
      const id = token(thread.id, 'a thread ID');
      const seen = new Set(artifact.seen[id] ?? []);
      const messages = (Array.isArray(thread.messages) ? thread.messages : []).map((message, index) => toMessage(message, index, id, seen));
      threads.push({ id, page: firstString(asObject(thread.context), ['path', 'href']), messages, vercel: thread });
    }
    const shown = options.onlyNew ? threads.filter((thread) => thread.messages.some((message) => message.new)) : threads;
    const updated = await updateArtifact(home, artifact.name, (current) => {
      current.checked = { at: (options.now?.() ?? new Date()).toISOString(), openThreads: threads.length };
      if (options.onlyNew) for (const thread of shown) markSeen(current, thread.id, thread.messages.map((message) => message.id));
    });
    return { artifact: updated, threads: shown };
  });
}

/** Adds a Markdown reply to a thread. The text goes to `vercel` on standard input, unchanged. */
export async function replyToThread(
  reference: string,
  thread: string,
  text: string,
  options: ArtifactOptions = {},
): Promise<{ artifact: string; thread: string; message: Record<string, unknown> }> {
  const id = threadId(thread);
  const body = replyText(text);
  return withContext(reference, options, async (context) => {
    const message = await reply(context, id, body);
    return { artifact: context.artifact.name, thread: id, message };
  });
}

/** Resolves a thread, after an optional closing reply. */
export async function resolveThread(
  reference: string,
  thread: string,
  options: ArtifactOptions & { message?: string } = {},
): Promise<{ artifact: string; thread: string; resolved: true; reply: Record<string, unknown> | null }> {
  const id = threadId(thread);
  const text = options.message === undefined ? undefined : replyText(options.message);
  return withContext(reference, options, async (context) => {
    const closing = text === undefined ? null : await reply(context, id, text);
    await verifyThread(context.vercel, id);
    await vercelJson(context.vercel, { subcommand: 'resolve', options: ['--yes'], threads: [id] });
    return { artifact: context.artifact.name, thread: id, resolved: true, reply: closing };
  });
}
