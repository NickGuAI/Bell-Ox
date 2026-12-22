import { ArchiveError, createGitHubClient, type Budget, type GitHubRepositoryOptions, type ObjectValue } from './github.js';
export { ArchiveError } from './github.js';
const ANSWER_PREFIX = '## Archive answer\n\n```json\n';
const ANSWER_SUFFIX = '\n```';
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
  answer: ArchiveComment | null; reusable: boolean; labels?: string[]; closed?: boolean;
}
export interface ArchiveThread extends ArchiveDiscussion { comments: ArchiveComment[] }
export type ArchiveIdentity = { repositoryId: string; categoryId: string };
export interface ArchiveOptions extends GitHubRepositoryOptions { category: string; identity?: ArchiveIdentity }
export interface ArchivePageInput { title: string; body: string; labels: string[] }
type Scope = ArchiveIdentity;
export const RETIRED_MARKER = '<!-- oxbell-uwa-retired -->';
/** Canonicalize outgoing topic text once; remote readback is compared verbatim. */
export function canonicalTopicTitle(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim();
}
export function canonicalTopicBody(value: string): string {
  return value.replace(/\r\n?/g, '\n').trimEnd();
}
/** Closed and marker-retired pages remain readable for history, never reusable. */
export function isRetiredDiscussion(page: Pick<ArchiveDiscussion, 'body' | 'closed'>): boolean {
  return page.closed === true || page.body.includes(RETIRED_MARKER);
}

/** Knowledge labels have a deliberately small alphabet, separate from search syntax. */
export function validateArchiveLabel(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:global|pm\/[A-Za-z0-9][A-Za-z0-9._-]{0,46})$/.test(value)) throw new ArchiveError('invalid-input');
  return value;
}
function knowledgeLabels(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) throw new ArchiveError('invalid-input');
  const labels = value.map(validateArchiveLabel);
  if (new Set(labels).size !== labels.length) throw new ArchiveError('invalid-input');
  return labels;
}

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
  const { owner, repository, category } = options;
  if (!/^[\p{L}\p{N} _&-]{1,100}$/u.test(category)) throw new ArchiveError('invalid-input');
  const fullName = `${owner}/${repository}`.toLowerCase();
  const { request, budget, limits, checkRepository: check } = createGitHubClient(options);
  let pinned: Scope | undefined;
  if (options.identity) {
    try { pinned = { repositoryId: id(options.identity.repositoryId), categoryId: id(options.identity.categoryId) }; }
    catch { throw new ArchiveError('invalid-input'); }
  }
  const checkRepository = (value: unknown, expectedId = pinned?.repositoryId) => check(value, expectedId);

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
  function labelEntries(value: unknown): { id: string; name: string }[] {
    const conn = object(object(value).labels);
    const page = object(conn.pageInfo);
    if (page.hasNextPage !== false) throw new ArchiveError('limit');
    if (!Array.isArray(conn.nodes) || conn.nodes.length > 100) throw new ArchiveError('response');
    const labels = conn.nodes.map((value) => { const item = object(value); return { id: id(item.id), name: text(item.name, 100) }; });
    if (new Set(labels.map((label) => label.id)).size !== labels.length || new Set(labels.map((label) => label.name)).size !== labels.length) throw new ArchiveError('response');
    return labels;
  }
  function summary(value: unknown, scope: Scope, expected?: number): ArchiveDiscussion {
    const item = checkDiscussion(value, scope, expected);
    const answer = item.answer === null ? null : comment(item.answer, scope, item);
    if (typeof item.closed !== 'boolean') throw new ArchiveError('response');
    if (answer && !answer.isAnswer) throw new ArchiveError('response');
    return { id: id(item.id), number: integer(item.number), url: text(item.url), title: text(item.title), body: text(item.body),
      answer, closed: item.closed, reusable: Boolean(answer?.evidence) && !isRetiredDiscussion({ body: text(item.body), closed: item.closed }), labels: labelEntries(item).map((label) => label.name) };
  }
  async function readPage(n: number, scope: Scope, work: Budget, after: string | null, replyAfter: string | null = null, first = limits.pageSize) {
    const data = await request('ArchiveShow', { owner, name: repository, number: n, first, after, replyAfter }, work);
    const repo = checkRepository(data.repository, scope.repositoryId);
    if (repo.discussion === null) throw new ArchiveError('not-found');
    const discussion = checkDiscussion(repo.discussion, scope, n);
    if (typeof discussion.closed !== 'boolean') throw new ArchiveError('response');
    labelEntries(discussion);
    return discussion;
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
      if (initial && (current.id !== initial.id || current.closed !== initial.closed || current.title !== initial.title || current.body !== initial.body || JSON.stringify(current.labels) !== JSON.stringify(initial.labels) || current.answer?.id !== initial.answer?.id || current.answer?.body !== initial.answer?.body)) throw new ArchiveError('response');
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
          if (snapshot.closed !== initial.closed || snapshot.title !== initial.title || snapshot.body !== initial.body || JSON.stringify(snapshot.labels) !== JSON.stringify(initial.labels) || snapshot.answer?.id !== initial.answer?.id || snapshot.answer?.body !== initial.answer?.body) throw new ArchiveError('response');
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

  async function search(terms: string, filter: { label?: string } = {}): Promise<{ items: ArchiveDiscussion[]; complete: boolean }> {
      if (!filter || Object.keys(filter).some((key) => key !== 'label')) throw new ArchiveError('invalid-input');
      const label = filter.label === undefined ? undefined : validateArchiveLabel(filter.label);
      const plain = label && terms === '' ? '' : input(terms, 500).normalize('NFKC').trim();
      // A small literal vocabulary excludes qualifiers, quoting, operators and encoded syntax.
      if ((plain !== '' && !/^[\p{L}\p{N} ]+$/u.test(plain)) || /\b(?:AND|OR|NOT)\b/i.test(plain)) throw new ArchiveError('invalid-input');
      const work = budget();
      const scope = await resolve(work);
      const query = `repo:${owner}/${repository} category:"${category}"${label ? ` label:"${label}"` : ''}${plain ? ` ${plain}` : ''}`;
      const items: ArchiveDiscussion[] = [];
      const seen = new Set<string>();
      const observed = new Set<string>();
      let after: string | null = null;
      let total: number | undefined;
      for (let page = 0; page < limits.maxPages; page++) {
        if (work.requests >= limits.maxRequests) return { items, complete: false };
        const data = await request('ArchiveSearch', { query, first: limits.pageSize, after }, work);
        const search = object(data.search);
        if (!Number.isSafeInteger(search.discussionCount) || (search.discussionCount as number) < 0) throw new ArchiveError('response');
        const conn = connection(search);
        const current = conn.entries.map(raw => summary(raw, scope));
        for (const item of current) {
          if (label && !item.labels?.includes(label)) throw new ArchiveError('scope');
          if (observed.has(item.id)) throw new ArchiveError('response');
          observed.add(item.id);
        }
        if (total !== undefined && total !== search.discussionCount) return { items, complete: false };
        total = search.discussionCount as number;
        for (const item of current) {
          if (!isRetiredDiscussion(item)) items.push(item);
        }
        if (!conn.next) return { items, complete: total === observed.size && total <= 1000 };
        if (seen.has(conn.next)) throw new ArchiveError('response');
        seen.add(conn.next); after = conn.next;
      }
      return { items, complete: false };
  }
  function active(value: ObjectValue): void {
    if (typeof value.closed !== 'boolean') throw new ArchiveError('response');
    if (isRetiredDiscussion({ body: text(value.body), closed: value.closed })) throw new ArchiveError('retired');
  }
  function checkedPage(value: ArchivePageInput): ArchivePageInput {
    if (!value || Object.keys(value).some((key) => !['title', 'body', 'labels'].includes(key))) throw new ArchiveError('invalid-input');
    const page = { title: canonicalTopicTitle(input(value.title, 256)), body: canonicalTopicBody(input(value.body, 60000)), labels: knowledgeLabels(value.labels) };
    if (isRetiredDiscussion(page)) throw new ArchiveError('retired');
    return page;
  }
  function checkedLabel(value: unknown, name: string, scope: Scope) {
    const label = object(value);
    checkRepository(label.repository, scope.repositoryId);
    if (label.name !== name) throw new ArchiveError('scope');
    return id(label.id);
  }
  async function findLabel(name: string, scope: Scope, work: Budget): Promise<string | null> {
    const data = await request('ArchiveLabel', { owner, name: repository, label: name }, work);
    const repo = checkRepository(data.repository, scope.repositoryId);
    return repo.label === null ? null : checkedLabel(repo.label, name, scope);
  }
  async function ensureLabel(name: string, scope: Scope, work: Budget): Promise<string> {
    const existing = await findLabel(name, scope, work);
    if (existing) return existing;
    const data = await request('ArchiveCreateLabel', { input: { repositoryId: scope.repositoryId, name, color: '1d76db' } }, work);
    const created = checkedLabel(object(data.createLabel).label, name, scope);
    if (await findLabel(name, scope, work) !== created) throw new ArchiveError('response');
    return created;
  }
  async function resolveLabels(labels: string[], scope: Scope, work: Budget): Promise<string[]> {
    const ids: string[] = [];
    for (const label of labels) ids.push(await ensureLabel(label, scope, work));
    return ids;
  }
  async function applyLabels(before: ObjectValue, labels: string[], scope: Scope, work: Budget, prepared?: string[]): Promise<ArchiveThread> {
    active(before);
    const existingLabels = labelEntries(before);
    const labelIds = prepared ?? await resolveLabels(labels, scope, work);
    const n = integer(before.number);
    const checkChanged = (value: unknown) => {
      const changed = summary(value, scope, n);
      if (changed.id !== before.id) throw new ArchiveError('scope');
      if (isRetiredDiscussion(changed)) throw new ArchiveError('retired');
      return changed;
    };
    const added = await request('ArchiveAddLabels', { input: { labelableId: before.id, labelIds } }, work);
    const afterAdd = checkChanged(object(added.addLabelsToLabelable).labelable);
    if (!labels.every((label) => afterAdd.labels?.includes(label))) throw new ArchiveError('response');
    // Correct only knowledge labels; unrelated repository labels remain untouched.
    const obsolete = existingLabels.filter((label) => /^(?:global$|pm\/)/.test(label.name) && !labels.includes(label.name));
    if (obsolete.length) {
      const removed = await request('ArchiveRemoveLabels', { input: { labelableId: before.id, labelIds: obsolete.map((label) => label.id) } }, work);
      checkChanged(object(removed.removeLabelsFromLabelable).labelable);
    }
    const after = await read(n, scope, work);
    if (isRetiredDiscussion(after)) throw new ArchiveError('retired');
    if (after.id !== before.id || !labels.every((label) => after.labels?.includes(label)) ||
      after.labels?.some((label) => /^(?:global$|pm\/)/.test(label) && !labels.includes(label))) throw new ArchiveError('response');
    return after;
  }
  async function update(n: number, before: ObjectValue, title: string, body: string, scope: Scope, work: Budget) {
    const data = await request('ArchiveUpdate', { input: { discussionId: before.id, title, body } }, work);
    const changed = summary(object(data.updateDiscussion).discussion, scope, n);
    if (changed.id !== before.id || changed.title !== title || changed.body !== body) throw new ArchiveError('response');
    return changed;
  }
  async function close(n: number, before: ObjectValue, scope: Scope, work: Budget) {
    const data = await request('ArchiveClose', { input: { discussionId: before.id } }, work);
    const changed = summary(object(data.closeDiscussion).discussion, scope, n);
    if (changed.id !== before.id || changed.closed !== true) throw new ArchiveError('response');
    const shown = await read(n, scope, work);
    if (shown.id !== before.id || shown.closed !== true) throw new ArchiveError('response');
    return shown;
  }
  async function tracked<T>(work: Budget, action: () => Promise<T>): Promise<T> {
    try { return await action(); }
    catch (error) {
      if (error instanceof ArchiveError) error.mutationAttempted = work.mutationAttempted === true;
      throw error;
    }
  }

  return {
    /** Read-only identity discovery for trusted local setup; names alone are not a resume binding. */
    async identity(): Promise<ArchiveIdentity> { return { ...await resolve(budget()) }; },
    search,
    async list(label: string) { return search('', { label: validateArchiveLabel(label) }); },
    async ask(question: { title: string; question: string; constraints: string; evidenceRequired: string }): Promise<ArchiveDiscussion> {
      if (!question || Object.keys(question).some((key) => !['title', 'question', 'constraints', 'evidenceRequired'].includes(key))) throw new ArchiveError('invalid-input');
      const title = input(question.title, 256);
      const body = `## Question\n${input(question.question)}\n\n## Constraints\n${input(question.constraints)}\n\n## Evidence required\n${input(question.evidenceRequired)}`;
      const work = budget();
      const scope = await resolve(work);
      const data = await request('ArchiveAsk', { input: { repositoryId: scope.repositoryId, categoryId: scope.categoryId, title, body } }, work);
      return summary(object(data.createDiscussion).discussion, scope);
    },
    async createPage(value: ArchivePageInput): Promise<ArchiveThread> {
      const work = budget();
      return tracked(work, async () => {
      const page = checkedPage(value);
      const scope = await resolve(work);
      const labelIds = await resolveLabels(page.labels, scope, work);
      // Create without memory bytes: a denied label operation (even followed by
      // an unavailable close) must not leave unlabelled private detail behind.
      const data = await request('ArchiveAsk', { input: { repositoryId: scope.repositoryId, categoryId: scope.categoryId,
        title: 'Memory topic pending verification', body: 'Topic content is withheld until its knowledge labels are verified.' } }, work);
      const created = checkDiscussion(object(data.createDiscussion).discussion, scope);
      try {
        await applyLabels(created, page.labels, scope, work, labelIds);
        const changed = await update(integer(created.number), created, page.title, page.body, scope, work);
        if (isRetiredDiscussion(changed)) throw new ArchiveError('retired');
        const after = await read(integer(created.number), scope, work);
        if (after.title !== page.title || after.body !== page.body || isRetiredDiscussion(after)
          || !page.labels.every(label => after.labels?.includes(label))
          || after.labels?.some(label => /^(?:pm\/|global$)/.test(label) && !page.labels.includes(label))) throw new ArchiveError('response');
        return after;
      } catch {
        // A created memory page must not remain open when labels/readback fail.
        // This is a bounded compensating close, never a replay of its creation.
        const n = integer(created.number);
        let closed = false;
        try {
          const recovery = budget(), currentScope = await resolve(recovery);
          if (currentScope.repositoryId !== scope.repositoryId || currentScope.categoryId !== scope.categoryId) throw new ArchiveError('scope');
          const current = await readPage(n, currentScope, recovery, null);
          if (current.id !== created.id) throw new ArchiveError('scope');
          if (current.closed !== true) await close(n, current, currentScope, recovery);
          closed = true;
        } catch { /* Report the exact known page; never claim closure on an unclear reply. */ }
        const failure = new ArchiveError(closed ? 'page-closed' : 'page-close-uncertain');
        failure.pageNumber = n;
        failure.message += ` Page #${n}.`;
        throw failure;
      }
      });
    },
    async updatePage(ref: DiscussionRef, value: ArchivePageInput): Promise<ArchiveThread> {
      const work = budget();
      return tracked(work, async () => {
      const n = number(ref);
      const page = checkedPage(value);
      const scope = await resolve(work);
      const before = await readPage(n, scope, work, null);
      active(before);
      const labelIds = await resolveLabels(page.labels, scope, work);
      const changed = await update(n, before, page.title, page.body, scope, work);
      if (isRetiredDiscussion(changed)) throw new ArchiveError('retired');
      const after = await applyLabels(before, page.labels, scope, work, labelIds);
      if (after.title !== page.title || after.body !== page.body) throw new ArchiveError('response');
      return after;
      });
    },
    async setLabels(ref: DiscussionRef, value: string[]): Promise<ArchiveThread> {
      const work = budget();
      return tracked(work, async () => {
      const n = number(ref);
      const labels = knowledgeLabels(value);
      const scope = await resolve(work);
      return applyLabels(await readPage(n, scope, work, null), labels, scope, work);
      });
    },
    async retirePage(ref: DiscussionRef, reason: string): Promise<ArchiveThread> {
      const work = budget();
      return tracked(work, async () => {
      const n = number(ref);
      const why = input(reason, 2000);
      const scope = await resolve(work);
      const before = await readPage(n, scope, work, null);
      const existing = labelEntries(before);
      const knowledge = existing.filter(label => /^(?:pm\/|global$)/.test(label.name));
      const title = canonicalTopicTitle(text(before.title, 256));
      const body = canonicalTopicBody(isRetiredDiscussion({ body: text(before.body), closed: before.closed as boolean }) ? text(before.body)
        : `${RETIRED_MARKER}\nRetired: ${why}\n\n${text(before.body)}`);
      if (body.length > 64000) throw new ArchiveError('invalid-input');
      if (before.closed === true && existing.some(label => label.name === 'retired') && !knowledge.length
        && title === before.title && body === before.body) return read(n, scope, work);
      const retiredLabel = await ensureLabel('retired', scope, work);
      if (title !== before.title || body !== before.body) await update(n, before, title, body, scope, work);
      const added = await request('ArchiveAddLabels', { input: { labelableId: before.id, labelIds: [retiredLabel] } }, work);
      if (summary(object(added.addLabelsToLabelable).labelable, scope, n).id !== before.id) throw new ArchiveError('scope');
      if (knowledge.length) {
        const removed = await request('ArchiveRemoveLabels', { input: { labelableId: before.id, labelIds: knowledge.map(label => label.id) } }, work);
        if (summary(object(removed.removeLabelsFromLabelable).labelable, scope, n).id !== before.id) throw new ArchiveError('scope');
      }
      if (before.closed !== true) await close(n, before, scope, work);
      const after = await read(n, scope, work);
      if (after.id !== before.id || after.title !== title || after.body !== body || after.closed !== true
        || !after.labels?.includes('retired') || after.labels.some(label => /^(?:pm\/|global$)/.test(label))) throw new ArchiveError('response');
      return after;
      });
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
      active(discussion);
      const data = await request('ArchiveAnswer', { input: { discussionId: discussion.id, body } }, work);
      return comment(object(data.addDiscussionComment).comment, scope, discussion);
    },
    async accept(ref: DiscussionRef, commentId: string, verification: { verified: true; verifier: string; check: string; expectedEvidence?: AnswerEvidence }): Promise<ArchiveThread> {
      const n = number(ref);
      try { id(commentId); } catch { throw new ArchiveError('invalid-input'); }
      if (verification?.verified !== true) throw new ArchiveError('evidence');
      try { input(verification.verifier, 256); input(verification.check, 8000); } catch { throw new ArchiveError('evidence'); }
      const work = budget();
      const scope = await resolve(work);
      const before = await read(n, scope, work);
      if (isRetiredDiscussion(before)) throw new ArchiveError('retired');
      const selected = before.comments.find((entry) => entry.id === commentId);
      if (!selected) throw new ArchiveError('not-found');
      if (!selected.evidence) throw new ArchiveError('evidence');
      if (verification.expectedEvidence && JSON.stringify(selected.evidence) !== JSON.stringify(evidence(verification.expectedEvidence))) throw new ArchiveError('evidence');
      const data = await request('ArchiveAccept', { input: { id: commentId } }, work);
      const changed = summary(object(data.markDiscussionCommentAsAnswer).discussion, scope, n);
      if (changed.id !== before.id || changed.answer?.id !== commentId) throw new ArchiveError('not-accepted');
      const after = await read(n, scope, work);
      if (isRetiredDiscussion(after)) throw new ArchiveError('retired');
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
