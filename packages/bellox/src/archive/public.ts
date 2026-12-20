import { createPublicQueryGuard } from './public-guard.js';

// Deliberately separate from the private archive's transport, credentials and mutations.
const ENDPOINT = 'https://api.github.com/graphql';
const QUERY = `query PublicArchiveSearch($query: String!, $first: Int!, $after: String) {
  search(query: $query, type: DISCUSSION, first: $first, after: $after) {
    discussionCount
    nodes { ... on Discussion { id number title body url
      repository { nameWithOwner isPrivate visibility }
    } }
    pageInfo { hasNextPage endCursor }
  }
}`;
const MESSAGES = {
  'invalid-config': 'Use separate public lookup settings and a public read credential.',
  'credential-unavailable': 'The separate public read credential could not be used.',
  'request': 'The public lookup request failed.',
  'response': 'Public lookup returned an invalid response.',
  'scope': 'Public lookup returned a result outside public scope.',
  'timeout': 'Public lookup exceeded its HTTP deadline.',
  'limit': 'Public lookup exceeded its response limit.',
} as const;

export class PublicLookupError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) { super(MESSAGES[code]); this.name = 'PublicLookupError'; }
}

/** Explicit public-only adapter; never pass the archive credential or a general credential store. */
export interface PublicReadCredential {
  withToken<T>(use: (token: string) => Promise<T>): Promise<T>;
}
export interface PublicLookupOptions {
  publicCredential: PublicReadCredential;
  privateTerms: readonly string[];
  /** Trusted test seam; production has no endpoint or header override. */
  fetch?: typeof globalThis.fetch;
  limits?: Partial<{ pageSize: number; maxPages: number; timeoutMs: number; maxResponseBytes: number }>;
}
export interface PublicDiscussion {
  id: string; number: number; title: string; body: string; url: string; repository: string;
}
type RecordValue = Record<string, unknown>;

function record(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PublicLookupError('response');
  return value as RecordValue;
}
function text(value: unknown, max = 64000, empty = false): string {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max || value.includes('\0')) throw new PublicLookupError('response');
  return value;
}
function keys(value: unknown, allowed: string[]): void {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string' || !allowed.includes(key))) throw new PublicLookupError('invalid-config');
}
function result(value: unknown): PublicDiscussion {
  const item = record(value);
  const repository = record(item.repository);
  if (repository.visibility !== 'PUBLIC' || repository.isPrivate !== false) throw new PublicLookupError('scope');
  const name = text(repository.nameWithOwner, 140);
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(name)) throw new PublicLookupError('response');
  if (!Number.isSafeInteger(item.number) || (item.number as number) < 1) throw new PublicLookupError('response');
  const url = text(item.url, 512);
  if (url.toLowerCase() !== `https://github.com/${name.toLowerCase()}/discussions/${item.number}`) throw new PublicLookupError('scope');
  return { id: text(item.id, 256), number: item.number as number, title: text(item.title),
    body: text(item.body, 64000, true), url, repository: name };
}

/** Search only. There is no private-client import, ambient token lookup or write operation. */
export function createPublicLookup(options: PublicLookupOptions) {
  keys(options, ['publicCredential', 'privateTerms', 'fetch', 'limits']);
  keys(options.publicCredential, ['withToken']);
  if (typeof options.publicCredential.withToken !== 'function' ||
    (options.fetch !== undefined && typeof options.fetch !== 'function')) throw new PublicLookupError('invalid-config');
  const guard = createPublicQueryGuard(options.privateTerms);
  const withToken = options.publicCredential.withToken.bind(options.publicCredential);
  const fetch = options.fetch ?? globalThis.fetch;
  if (options.limits !== undefined) keys(options.limits, ['pageSize', 'maxPages', 'timeoutMs', 'maxResponseBytes']);
  const limits = { pageSize: 20, maxPages: 5, timeoutMs: 30000, maxResponseBytes: 2_000_000, ...options.limits };
  const maxima = { pageSize: 100, maxPages: 10, timeoutMs: 120000, maxResponseBytes: 10_000_000 };
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > maxima[key]) throw new PublicLookupError('invalid-config');
  }

  async function request(query: string, after: string | null, deadline: number): Promise<RecordValue> {
    if (Date.now() >= deadline) throw new PublicLookupError('timeout');
    let outcome: { value: RecordValue; error?: never } | { error: PublicLookupError; value?: never };
    try {
      // Safe errors travel as values through credential adapters that mask callback throws.
      outcome = await withToken(async (token) => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw new PublicLookupError('timeout');
          if (typeof token !== 'string' || !token.trim() || token.length > 8192 || /[\r\n\0]/.test(token)) throw new PublicLookupError('credential-unavailable');
          const pending = (async () => {
            const response = await fetch(ENDPOINT, {
              method: 'POST', redirect: 'error', credentials: 'omit', signal: controller.signal,
              headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ operationName: 'PublicArchiveSearch', query: QUERY,
                variables: { query, first: limits.pageSize, after } }),
            });
            if (!response.ok || response.redirected) { await response.body?.cancel(); throw new PublicLookupError('request'); }
            const reader = response.body?.getReader();
            if (!reader) throw new PublicLookupError('response');
            let size = 0;
            const chunks: Uint8Array[] = [];
            try {
              for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > limits.maxResponseBytes) throw new PublicLookupError('limit');
                chunks.push(value);
              }
            } finally { await reader.cancel(); reader.releaseLock(); }
            const body = record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            if (body.errors !== undefined && (!Array.isArray(body.errors) || body.errors.length > 0)) throw new PublicLookupError('request');
            return record(record(body.data).search);
          })();
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new PublicLookupError('timeout')); }, remaining);
          });
          return { value: await Promise.race([pending, timeout]) };
        } catch (error) { return { error: error instanceof PublicLookupError ? error : new PublicLookupError('request') }; }
        finally { if (timer) clearTimeout(timer); controller.abort(); }
      });
    } catch { throw new PublicLookupError('credential-unavailable'); }
    if (outcome.error) throw outcome.error;
    return outcome.value;
  }

  return Object.freeze({
    async search(query: unknown): Promise<{ items: PublicDiscussion[]; complete: boolean }> {
      // Guard runs before either credentials or transport, and only its output can leave.
      const safe = guard(query);
      const deadline = Date.now() + limits.timeoutMs;
      const items: PublicDiscussion[] = [];
      const ids = new Set<string>();
      const cursors = new Set<string>();
      let after: string | null = null;
      let count: number | undefined;
      for (let page = 0; page < limits.maxPages; page++) {
        const data = await request(`is:public ${safe}`, after, deadline);
        if (!Number.isSafeInteger(data.discussionCount) || (data.discussionCount as number) < 0 ||
          !Array.isArray(data.nodes) || data.nodes.length > limits.pageSize) throw new PublicLookupError('response');
        const info = record(data.pageInfo);
        if (typeof info.hasNextPage !== 'boolean') throw new PublicLookupError('response');
        const entries = data.nodes.map(result); // Validate the entire page before returning any data.
        if (count !== undefined && count !== data.discussionCount) return { items, complete: false };
        count = data.discussionCount as number;
        for (const entry of entries) {
          if (ids.has(entry.id)) throw new PublicLookupError('response');
          ids.add(entry.id); items.push(entry);
        }
        if (!info.hasNextPage) return { items, complete: count === items.length && count <= 1000 };
        if (entries.length === 0) throw new PublicLookupError('response');
        after = text(info.endCursor, 1024);
        if (cursors.has(after)) throw new PublicLookupError('response');
        cursors.add(after);
      }
      return { items, complete: false };
    },
  });
}
