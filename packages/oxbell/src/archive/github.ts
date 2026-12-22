import { validateCredentialName, type createCredentialStore } from '../credentials/store.js';
import { documents } from './documents.js';

const ENDPOINT = 'https://api.github.com/graphql';
const MESSAGES = {
  'invalid-input': 'Use valid archive settings, plain search terms and scoped references.',
  'credential-unavailable': 'The named archive credential could not be used.',
  'unavailable': 'The private archive repository is missing or access is unavailable.',
  'not-private': 'The archive repository must be private.',
  'category': 'The configured archive category must exist and support accepted answers.',
  'scope': 'The request or response is outside the configured archive scope.',
  'retired': 'A retired discussion cannot be changed or reused.',
  'not-found': 'The discussion or comment was not found in this archive.',
  'response': 'The archive returned an invalid response.',
  'request': 'The archive request failed. Check access and service availability before retrying.',
  'timeout': 'The archive operation exceeded its time limit. Read back before retrying a write.',
  'limit': 'The archive operation exceeded its work or response limit.',
  'evidence': 'Acceptance requires structured answer evidence and an explicit verifier assertion.',
  'not-accepted': 'The accepted answer could not be confirmed by readback.',
  'page-closed': 'Topic labels could not be verified. The created page was closed; keep the source memory and inspect the reported page.',
  'page-close-uncertain': 'Topic labels and closure could not be verified. Keep the source memory and inspect the reported page before retrying.',
} as const;

export class ArchiveError extends Error {
  /** Undefined means unknown; false is proof that this operation sent no mutation. */
  mutationAttempted?: boolean;
  pageNumber?: number;
  constructor(readonly code: keyof typeof MESSAGES) { super(MESSAGES[code]); this.name = 'ArchiveError'; }
}

export interface GitHubRepositoryOptions {
  owner: string; repository: string; credentialName: string;
  credentials: Pick<ReturnType<typeof createCredentialStore>, 'withValues'>;
  /** Test seam; production always uses GitHub HTTPS and refuses redirects. */
  fetch?: typeof globalThis.fetch;
  limits?: Partial<{ pageSize: number; maxPages: number; maxRequests: number; timeoutMs: number; maxResponseBytes: number }>;
}
export type ObjectValue = Record<string, unknown>;
export type Budget = { requests: number; deadline: number; mutationAttempted?: boolean };
function object(value: unknown): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ArchiveError('response');
  return value as ObjectValue;
}
function text(value: unknown, max = 64000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw new ArchiveError('response');
  return value;
}
function id(value: unknown): string {
  const result = text(value, 256);
  if (!/^[A-Za-z0-9_=-]+$/.test(result)) throw new ArchiveError('response');
  return result;
}

/** Shared bounded transport and repository checks for private GitHub features. */
export function createGitHubClient(options: GitHubRepositoryOptions) {
  const { owner, repository, credentialName, credentials } = options;
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner) || !/^[A-Za-z0-9_.-]{1,100}$/.test(repository) || ['.', '..'].includes(repository)) {
    throw new ArchiveError('invalid-input');
  }
  try { validateCredentialName(credentialName); } catch { throw new ArchiveError('invalid-input'); }
  const fullName = `${owner}/${repository}`.toLowerCase();
  const fetch = options.fetch ?? globalThis.fetch;
  const limits = { pageSize: 20, maxPages: 50, maxRequests: 100, timeoutMs: 30000, maxResponseBytes: 2_000_000, ...options.limits };
  const maxima = { pageSize: 100, maxPages: 100, maxRequests: 500, timeoutMs: 120000, maxResponseBytes: 10_000_000 };
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > maxima[key]) throw new ArchiveError('invalid-input');
  }
  const budget = (): Budget => ({ requests: 0, deadline: Date.now() + limits.timeoutMs, mutationAttempted: false });

  async function transfer(url: string, method: string, body: unknown, work: Budget, accept: string, maximum: number, missing = false, mutation = false): Promise<{ status: number; bytes: Buffer }> {
    if (++work.requests > limits.maxRequests) throw new ArchiveError('limit');
    if (work.deadline <= Date.now()) throw new ArchiveError('timeout');
    // The store intentionally masks callback throws; return our safe failure as data instead.
    let outcome: { data: { status: number; bytes: Buffer }; error?: never } | { error: ArchiveError; data?: never };
    try {
      outcome = await credentials.withValues(new Map([['OXBELL_ARCHIVE_TOKEN', credentialName]]), async (env) => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const remaining = work.deadline - Date.now();
          if (remaining <= 0) throw new ArchiveError('timeout');
          const token = env.OXBELL_ARCHIVE_TOKEN;
          if (!token || /[\r\n\0]/.test(token)) throw new ArchiveError('credential-unavailable');
          const pending = (async () => {
            if (mutation) work.mutationAttempted = true;
            const response = await fetch(url, { method, redirect: 'error', signal: controller.signal,
              headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept, 'X-GitHub-Api-Version': '2022-11-28' },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
            if (missing && response.status === 404 && !response.redirected) { await response.body?.cancel(); return { status: 404, bytes: Buffer.alloc(0) }; }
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
                if (size > maximum) throw new ArchiveError('limit');
                chunks.push(value);
              }
            } finally { await reader.cancel(); reader.releaseLock(); }
            return { status: response.status, bytes: Buffer.concat(chunks) };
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

  async function request(operationName: keyof typeof documents, variables: ObjectValue, work: Budget): Promise<ObjectValue> {
    try {
      const response = await transfer(ENDPOINT, 'POST', { operationName, query: documents[operationName], variables }, work, 'application/json', limits.maxResponseBytes, false, documents[operationName].startsWith('mutation '));
      const body = object(JSON.parse(response.bytes.toString('utf8')));
      if (body.errors !== undefined && (!Array.isArray(body.errors) || body.errors.length > 0)) throw new ArchiveError('request');
      return object(body.data);
    } catch (error) {
      const safe = error instanceof ArchiveError ? error : new ArchiveError('request');
      safe.mutationAttempted = work.mutationAttempted === true;
      throw safe;
    }
  }
  /** Fixed repository endpoint and caller-independent origin; never follows returned URLs. */
  async function contents(method: 'GET' | 'PUT' | 'DELETE', path: readonly string[], work: Budget,
    options: { body?: unknown; ref?: string; raw?: boolean; missing?: boolean } = {}) {
    if (path.length && (path[0] !== '.oxbell' || path.some((part) => !part || part === '.' || part === '..' || /[/\\\p{C}]/u.test(part)))) throw new ArchiveError('scope');
    if (!path.length && method !== 'GET') throw new ArchiveError('scope');
    const url = new URL(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}${path.length ? '/contents/' + path.map(encodeURIComponent).join('/') : ''}`);
    if (options.ref) url.searchParams.set('ref', options.ref);
    return transfer(url.href, method, options.body, work, options.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github.object+json',
      options.raw ? 96 * 1024 * 1024 : limits.maxResponseBytes, options.missing, method !== 'GET');
  }

  function checkRepository(value: unknown, expectedId?: string): ObjectValue {
    if (value === null) throw new ArchiveError('unavailable');
    const repo = object(value);
    if (text(repo.nameWithOwner).toLowerCase() !== fullName || (expectedId && repo.id !== expectedId)) throw new ArchiveError('scope');
    id(repo.id);
    if (repo.isPrivate !== true || repo.visibility !== 'PRIVATE') throw new ArchiveError('not-private');
    return repo;
  }
  return { request, contents, checkRepository, budget, limits };
}

/** Resolve only the chosen private repository; Discussions need not be enabled. */
export async function checkPrivateGitHubRepository(options: GitHubRepositoryOptions): Promise<{ id: string; nameWithOwner: string }> {
  const client = createGitHubClient(options);
  const response = await client.request('GitHubRepository', { owner: options.owner, name: options.repository }, client.budget());
  const repo = client.checkRepository(response.repository);
  return { id: id(repo.id), nameWithOwner: text(repo.nameWithOwner) };
}
