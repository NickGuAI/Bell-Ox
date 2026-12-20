import { validateCredentialName, type createCredentialStore } from '../credentials/store.js';
import { documents } from './documents.js';

const ENDPOINT = 'https://api.github.com/graphql';
const ANSWER_PREFIX = '## Archive answer\n\n```json\n';
const ANSWER_SUFFIX = '\n```';
const MESSAGES = {
  'invalid-input': 'Use valid archive settings, plain search terms and scoped references.',
  'credential-unavailable': 'The named archive credential could not be used.',
  'unavailable': 'The private archive repository is missing or access is unavailable.',
  'not-private': 'The archive repository must be private.',
  'category': 'The configured archive category must exist and support accepted answers.',
  'scope': 'The request or response is outside the configured archive scope.',
  'not-found': 'The discussion or comment was not found in this archive.',
  'response': 'The archive returned an invalid response.',
  'request': 'The archive request failed. Check access and service availability before retrying.',
  'timeout': 'The archive operation exceeded its time limit. Read back before retrying a write.',
  'limit': 'The archive operation exceeded its work or response limit.',
  'evidence': 'Acceptance requires structured answer evidence and an explicit verifier assertion.',
  'not-accepted': 'The accepted answer could not be confirmed by readback.',
} as const;

export class ArchiveError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) { super(MESSAGES[code]); this.name = 'ArchiveError'; }
}

export interface AnswerEvidence {
  conclusion: string;
  evidence: string[];
  check: string;
  applicability: string;
  limits: string;
}
export type DiscussionRef = number | string | { owner: string; repository: string; number: number };
export interface ArchiveComment { id: string; url: string; body: string; isAnswer: boolean; evidence?: AnswerEvidence; parentId?: string }
export interface ArchiveDiscussion {
  id: string; number: number; url: string; title: string; body: string;
  answer: ArchiveComment | null; reusable: boolean;
}
export interface ArchiveThread extends ArchiveDiscussion { comments: ArchiveComment[] }
export interface ArchiveOptions {
  owner: string; repository: string; category: string; credentialName: string;
  credentials: Pick<ReturnType<typeof createCredentialStore>, 'withValues'>;
  /** Test seam: production always targets GitHub HTTPS and refuses redirects. */
  fetch?: typeof globalThis.fetch;
  limits?: Partial<{ pageSize: number; maxPages: number; maxRequests: number; timeoutMs: number; maxResponseBytes: number }>;
}
type ObjectValue = Record<string, unknown>;
type Budget = { requests: number; deadline: number };
type Scope = { repositoryId: string; categoryId: string };

function object(value: unknown): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ArchiveError('response');
  return value as ObjectValue;
}
function text(value: unknown, max = 64000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw new ArchiveError('response');
  return value;
}
function input(value: unknown, max = 16000): string {
  try { return text(value, max); } catch { throw new ArchiveError('invalid-input'); }
}
function id(value: unknown): string {
  const result = text(value, 256);
  if (!/^[A-Za-z0-9_=-]+$/.test(result)) throw new ArchiveError('response');
  return result;
}
function integer(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > 2147483647) throw new ArchiveError('response');
  return value as number;
}
function evidence(value: unknown): AnswerEvidence {
  const item = object(value);
  if (!Array.isArray(item.evidence) || item.evidence.length < 1 || item.evidence.length > 20) throw new ArchiveError('evidence');
  return { conclusion: text(item.conclusion, 16000), evidence: item.evidence.map((entry) => text(entry, 2000)),
    check: text(item.check, 8000), applicability: text(item.applicability, 4000), limits: text(item.limits, 4000) };
}
function parseEvidence(body: string): AnswerEvidence | undefined {
  if (!body.startsWith(ANSWER_PREFIX) || !body.endsWith(ANSWER_SUFFIX)) return;
  try { return evidence(JSON.parse(body.slice(ANSWER_PREFIX.length, -ANSWER_SUFFIX.length))); } catch { return; }
}

/** One customer repository, one answer-capable category, no caller-supplied query documents. */
export function createArchive(options: ArchiveOptions) {
  const { owner, repository, category, credentialName, credentials } = options;
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner) || !/^[A-Za-z0-9_.-]{1,100}$/.test(repository) ||
    !/^[\p{L}\p{N} _&-]{1,100}$/u.test(category)) throw new ArchiveError('invalid-input');
  try { validateCredentialName(credentialName); } catch { throw new ArchiveError('invalid-input'); }
  const fullName = `${owner}/${repository}`.toLowerCase();
  const fetch = options.fetch ?? globalThis.fetch;
  const limits = { pageSize: 20, maxPages: 10, maxRequests: 100, timeoutMs: 30000, maxResponseBytes: 2_000_000, ...options.limits };
  const maxima = { pageSize: 100, maxPages: 100, maxRequests: 500, timeoutMs: 120000, maxResponseBytes: 10_000_000 };
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > maxima[key]) throw new ArchiveError('invalid-input');
  }
  let pinned: Scope | undefined;
  const budget = (): Budget => ({ requests: 0, deadline: Date.now() + limits.timeoutMs });

  async function request(operationName: keyof typeof documents, variables: ObjectValue, work: Budget): Promise<ObjectValue> {
    if (++work.requests > limits.maxRequests) throw new ArchiveError('limit');
    if (work.deadline <= Date.now()) throw new ArchiveError('timeout');
    // The store intentionally masks callback throws; return our safe failure as data instead.
    let outcome: { data: ObjectValue; error?: never } | { error: ArchiveError; data?: never };
    try {
      outcome = await credentials.withValues(new Map([['BELLOX_ARCHIVE_TOKEN', credentialName]]), async (env) => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const remaining = work.deadline - Date.now();
          if (remaining <= 0) throw new ArchiveError('timeout');
          const token = env.BELLOX_ARCHIVE_TOKEN;
          if (!token || /[\r\n\0]/.test(token)) throw new ArchiveError('credential-unavailable');
          const pending = (async () => {
            const response = await fetch(ENDPOINT, { method: 'POST', redirect: 'error', signal: controller.signal,
              headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ operationName, query: documents[operationName], variables }) });
            if (!response.ok || response.redirected) { await response.body?.cancel(); throw new ArchiveError('request'); }
            const reader = response.body?.getReader();
            if (!reader) throw new ArchiveError('response');
            const chunks: Uint8Array[] = [];
            let size = 0;
            try {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > limits.maxResponseBytes) throw new ArchiveError('limit');
                chunks.push(value);
              }
            } finally { await reader.cancel(); reader.releaseLock(); }
            const body = object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            if (body.errors !== undefined && (!Array.isArray(body.errors) || body.errors.length > 0)) throw new ArchiveError('request');
            return object(body.data);
          })();
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new ArchiveError('timeout')); }, remaining);
          });
          return { data: await Promise.race([pending, timeout]) };
        } catch (error) { return { error: error instanceof ArchiveError ? error : new ArchiveError('request') }; }
        finally { if (timer) clearTimeout(timer); controller.abort(); }
      });
    } catch { throw new ArchiveError('credential-unavailable'); }
    if (outcome.error) throw outcome.error;
    return outcome.data;
  }

  function checkRepository(value: unknown, expectedId = pinned?.repositoryId): ObjectValue {
    if (value === null) throw new ArchiveError('unavailable');
    const repo = object(value);
    if (text(repo.nameWithOwner).toLowerCase() !== fullName || (expectedId && repo.id !== expectedId)) throw new ArchiveError('scope');
    id(repo.id);
    if (repo.isPrivate !== true || repo.visibility !== 'PRIVATE') throw new ArchiveError('not-private');
    return repo;
  }
  function connection(value: unknown, field: 'nodes' | 'edges' = 'nodes') {
    const conn = object(value);
    const entries = conn[field];
    const page = object(conn.pageInfo);
    if (!Array.isArray(entries) || entries.length > limits.pageSize || typeof page.hasNextPage !== 'boolean') throw new ArchiveError('response');
    const next = page.hasNextPage ? text(page.endCursor, 1024) : null;
    if (next && entries.length === 0) throw new ArchiveError('response');
    return { entries, next };
  }
  async function resolve(work: Budget): Promise<Scope> {
    let after: string | null = null;
    const seen = new Set<string>();
    let found: string | undefined;
    let repositoryId = pinned?.repositoryId;
    for (let page = 0; page < limits.maxPages; page++) {
      const data = await request('ArchiveScope', { owner, name: repository, first: limits.pageSize, after }, work);
      const repo = checkRepository(data.repository, repositoryId);
      repositoryId = id(repo.id);
      const conn = connection(repo.discussionCategories);
      for (const value of conn.entries) {
        const candidate = object(value);
        if (candidate.name === category) {
          if (candidate.isAnswerable !== true || found) throw new ArchiveError('category');
          found = id(candidate.id);
        }
      }
      if (!conn.next) {
        if (!found) throw new ArchiveError('category');
        if (pinned && found !== pinned.categoryId) throw new ArchiveError('scope');
        pinned = { repositoryId, categoryId: found };
        return pinned;
      }
      if (seen.has(conn.next)) throw new ArchiveError('response');
      seen.add(conn.next); after = conn.next;
    }
    throw new ArchiveError('limit');
  }
  function number(ref: DiscussionRef): number {
    if (typeof ref === 'number') { try { return integer(ref); } catch { throw new ArchiveError('invalid-input'); } }
    if (typeof ref === 'object' && ref) {
      if (`${ref.owner}/${ref.repository}`.toLowerCase() !== fullName) throw new ArchiveError('scope');
      return number(ref.number);
    }
    if (typeof ref !== 'string') throw new ArchiveError('invalid-input');
    const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/discussions\/([1-9]\d*)$/.exec(ref);
    if (!match || `${match[1]}/${match[2]}`.toLowerCase() !== fullName) throw new ArchiveError('scope');
    return number(Number(match[3]));
  }
  function checkDiscussion(value: unknown, scope: Scope, expected?: number): ObjectValue {
    const item = object(value);
    checkRepository(item.repository, scope.repositoryId);
    const cat = object(item.category);
    if (cat.id !== scope.categoryId || cat.name !== category || cat.isAnswerable !== true) throw new ArchiveError('scope');
    const n = integer(item.number);
    if ((expected && n !== expected) || number(text(item.url)) !== n) throw new ArchiveError('scope');
    id(item.id);
    return item;
  }
  function comment(value: unknown, scope: Scope, discussion: ObjectValue): ArchiveComment {
    const item = object(value);
    const parent = checkDiscussion(item.discussion, scope, integer(discussion.number));
    if (parent.id !== discussion.id) throw new ArchiveError('scope');
    const url = text(item.url);
    const parts = url.split('#');
    if (parts.length !== 2 || !/^discussioncomment-[1-9]\d*$/.test(parts[1] ?? '') || number(parts[0]!) !== discussion.number) throw new ArchiveError('scope');
    if (typeof item.isAnswer !== 'boolean') throw new ArchiveError('response');
    const body = text(item.body);
    return { id: id(item.id), url, body, isAnswer: item.isAnswer, evidence: parseEvidence(body) };
  }
  function summary(value: unknown, scope: Scope, expected?: number): ArchiveDiscussion {
    const item = checkDiscussion(value, scope, expected);
    const answer = item.answer === null ? null : comment(item.answer, scope, item);
    if (answer && !answer.isAnswer) throw new ArchiveError('response');
    return { id: id(item.id), number: integer(item.number), url: text(item.url), title: text(item.title), body: text(item.body),
      answer, reusable: Boolean(answer?.evidence) };
  }
  async function readPage(n: number, scope: Scope, work: Budget, after: string | null, replyAfter: string | null = null, first = limits.pageSize) {
    const data = await request('ArchiveShow', { owner, name: repository, number: n, first, after, replyAfter }, work);
    const repo = checkRepository(data.repository, scope.repositoryId);
    if (repo.discussion === null) throw new ArchiveError('not-found');
    return checkDiscussion(repo.discussion, scope, n);
  }
  async function read(n: number, scope: Scope, work: Budget): Promise<ArchiveThread> {
    const comments: ArchiveComment[] = [];
    const ids = new Set<string>();
    const cursors = new Set<string>();
    let after: string | null = null;
    let initial: ArchiveDiscussion | undefined;
    const add = (value: unknown, item: ObjectValue, parentId?: string) => {
      const entry = comment(value, scope, item);
      if (ids.has(entry.id)) throw new ArchiveError('response');
      ids.add(entry.id); comments.push({ ...entry, ...(parentId ? { parentId } : {}) });
    };
    for (let page = 0; page < limits.maxPages; page++) {
      const item = await readPage(n, scope, work, after);
      const current = summary(item, scope, n);
      if (initial && (current.id !== initial.id || current.answer?.id !== initial.answer?.id || current.answer?.body !== initial.answer?.body)) throw new ArchiveError('response');
      initial ??= current;
      const conn = connection(item.comments, 'edges');
      let previous = after;
      for (const raw of conn.entries) {
        const edge = object(raw);
        const parent = object(edge.node);
        add(parent, item);
        let replies = connection(parent.replies);
        const replyCursors = new Set<string>();
        for (let replyPage = 0; ; replyPage++) {
          for (const reply of replies.entries) add(reply, item, id(parent.id));
          if (!replies.next) break;
          if (replyPage + 1 >= limits.maxPages) throw new ArchiveError('limit');
          if (replyCursors.has(replies.next)) throw new ArchiveError('response');
          replyCursors.add(replies.next);
          // Revisit this parent's edge within the same repository discussion, never node(id).
          const reread = await readPage(n, scope, work, previous, replies.next, 1);
          if (reread.id !== item.id) throw new ArchiveError('scope');
          const snapshot = summary(reread, scope, n);
          if (snapshot.answer?.id !== initial.answer?.id || snapshot.answer?.body !== initial.answer?.body) throw new ArchiveError('response');
          const parents = connection(reread.comments, 'edges').entries;
          if (parents.length !== 1) throw new ArchiveError('response');
          const nextParent = object(object(parents[0]).node);
          comment(nextParent, scope, reread);
          if (nextParent.id !== parent.id) throw new ArchiveError('scope');
          replies = connection(nextParent.replies);
        }
        previous = text(edge.cursor, 1024);
      }
      if (!conn.next) {
        const accepted = initial.answer;
        if (accepted && !comments.some((entry) => entry.id === accepted.id && entry.isAnswer && entry.body === accepted.body)) throw new ArchiveError('response');
        return { ...initial, comments };
      }
      if (cursors.has(conn.next)) throw new ArchiveError('response');
      cursors.add(conn.next); after = conn.next;
    }
    throw new ArchiveError('limit');
  }

  return {
    async search(terms: string): Promise<{ items: ArchiveDiscussion[]; complete: boolean }> {
      const plain = input(terms, 500).normalize('NFKC').trim();
      // A small literal vocabulary excludes qualifiers, quoting, operators and encoded syntax.
      if (!/^[\p{L}\p{N} ]+$/u.test(plain) || /\b(?:AND|OR|NOT)\b/i.test(plain)) throw new ArchiveError('invalid-input');
      const work = budget();
      const scope = await resolve(work);
      const query = `repo:${owner}/${repository} category:"${category}" ${plain}`;
      const items: ArchiveDiscussion[] = [];
      const seen = new Set<string>();
      let after: string | null = null;
      let total: number | undefined;
      for (let page = 0; page < limits.maxPages; page++) {
        if (work.requests >= limits.maxRequests) return { items, complete: false };
        const data = await request('ArchiveSearch', { query, first: limits.pageSize, after }, work);
        const search = object(data.search);
        if (!Number.isSafeInteger(search.discussionCount) || (search.discussionCount as number) < 0) throw new ArchiveError('response');
        if (total !== undefined && total !== search.discussionCount) return { items, complete: false };
        total = search.discussionCount as number;
        const conn = connection(search);
        for (const raw of conn.entries) {
          const item = summary(raw, scope);
          if (items.some((existing) => existing.id === item.id)) throw new ArchiveError('response');
          items.push(item);
        }
        if (!conn.next) return { items, complete: total === items.length && total <= 1000 };
        if (seen.has(conn.next)) throw new ArchiveError('response');
        seen.add(conn.next); after = conn.next;
      }
      return { items, complete: false };
    },
    async ask(question: { title: string; question: string; constraints: string; evidenceRequired: string }): Promise<ArchiveDiscussion> {
      if (!question || Object.keys(question).some((key) => !['title', 'question', 'constraints', 'evidenceRequired'].includes(key))) throw new ArchiveError('invalid-input');
      const title = input(question.title, 256);
      const body = `## Question\n${input(question.question)}\n\n## Constraints\n${input(question.constraints)}\n\n## Evidence required\n${input(question.evidenceRequired)}`;
      const work = budget();
      const scope = await resolve(work);
      const data = await request('ArchiveAsk', { input: { repositoryId: scope.repositoryId, categoryId: scope.categoryId, title, body } }, work);
      return summary(object(data.createDiscussion).discussion, scope);
    },
    async answer(ref: DiscussionRef, value: AnswerEvidence): Promise<ArchiveComment> {
      const n = number(ref);
      let checked: AnswerEvidence;
      try { checked = evidence(value); } catch { throw new ArchiveError('evidence'); }
      const body = ANSWER_PREFIX + JSON.stringify(checked, null, 2) + ANSWER_SUFFIX;
      if (body.length > 64000) throw new ArchiveError('invalid-input');
      const work = budget();
      const scope = await resolve(work);
      const discussion = await readPage(n, scope, work, null);
      const data = await request('ArchiveAnswer', { input: { discussionId: discussion.id, body } }, work);
      return comment(object(data.addDiscussionComment).comment, scope, discussion);
    },
    async accept(ref: DiscussionRef, commentId: string, verification: { verified: true; verifier: string; check: string }): Promise<ArchiveThread> {
      const n = number(ref);
      try { id(commentId); } catch { throw new ArchiveError('invalid-input'); }
      if (verification?.verified !== true) throw new ArchiveError('evidence');
      try { input(verification.verifier, 256); input(verification.check, 8000); } catch { throw new ArchiveError('evidence'); }
      const work = budget();
      const scope = await resolve(work);
      const before = await read(n, scope, work);
      const selected = before.comments.find((entry) => entry.id === commentId);
      if (!selected) throw new ArchiveError('not-found');
      if (!selected.evidence) throw new ArchiveError('evidence');
      const data = await request('ArchiveAccept', { input: { id: commentId } }, work);
      const changed = summary(object(data.markDiscussionCommentAsAnswer).discussion, scope, n);
      if (changed.id !== before.id || changed.answer?.id !== commentId) throw new ArchiveError('not-accepted');
      const after = await read(n, scope, work);
      if (after.id !== before.id || after.answer?.id !== commentId || after.answer.body !== selected.body) throw new ArchiveError('not-accepted');
      return after;
    },
    async show(ref: DiscussionRef): Promise<ArchiveThread> {
      const n = number(ref);
      const work = budget();
      return read(n, await resolve(work), work);
    },
  };
}
