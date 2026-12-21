import { array, author, postId, record, string, tabs, type Raw } from './deliveryGoogle.js';
import { pageText, projectThreadLink } from './deliveryPage.js';
import type { DeliveryRoute, DeliveryState } from './deliveryStore.js';
import { NativeError, readSession } from './store.js';

const fail = (detail: string): never => {
  throw new NativeError('hub-recovery-required', `${detail} Restore the local Hub delivery state and matching PM records, or explicitly attach the existing project before watching. Held requests are preserved; no replacement PM or historical reply was started.`);
};
const sameBinding = (a: { threadId: string; provider?: string; path?: string }, b: { threadId: string; provider?: string; path?: string }) =>
  a.threadId === b.threadId && (a.provider ?? 'codex') === (b.provider ?? 'codex') && a.path === b.path;

function hasLink(value: unknown, url: string): boolean {
  if (Array.isArray(value)) return value.some(item => hasLink(item, url));
  if (!value || typeof value !== 'object') return false;
  const object = record(value);
  return record(record(object.textStyle).link).url === url || Object.values(object).some(item => hasLink(item, url));
}

/** Docs supplies only presentation/context evidence. An existing local receipt
 * for this Hub and a matching local PM supply every executable binding. */
export async function recoverHubRoutes(home: string, state: DeliveryState, document: Raw, projectsId: string): Promise<DeliveryRoute[]> {
  const additions: DeliveryRoute[] = [];
  const seen = new Set<string>();
  for (const tab of tabs(document.tabs)) {
    const props = record(tab.tabProperties);
    const tabId = string(props.tabId);
    const known = state.routes.find(route => route.tabId === tabId);
    if (known) continue;
    const title = /^(.*) \(([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})\)$/.exec(string(props.title));
    const text = pageText(tab);
    const header = /^(?:PM: [^\n]+ PM\.\n)?Project: ([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})\n/.exec(text);
    if (!title && !header) {
      if (['README', 'Projects', 'Global Rules'].includes(string(props.title))) continue;
      fail('An unbound Hub page cannot be identified safely.');
    }
    const existing = title && state.routes.find(route => route.projectId === title[2]);
    // A durable in-flight tab creation belongs to ensureTab below intake.
    if (existing?.tabCreating && !existing.tabId && !header) continue;
    if (!title || !header || header[1] !== title[2] || !tabId || tabId === projectsId) fail('An unbound project page has conflicting identity labels.');
    const projectId = title![2]!;
    if (seen.has(projectId) || existing?.tabId || (existing && existing.title !== title![1])
      || additions.some(route => route.tabId === tabId)) fail('Project pages have ambiguous local routes.');
    seen.add(projectId);
    const origin = state.requests.find(request => request.plan?.action === 'project'
      && request.plan.projectId === projectId && request.plan.title === title![1]
      && request.tabId === projectsId
      && hasLink(record(tab.documentTab).body, projectThreadLink(state.hubId, projectsId, request.commentId))
      && (existing || request.projectId === projectId || request.targetProjectId === projectId));
    if (!origin) fail('An existing project page has no trusted local Hub context.');
    const pm = await readSession(home, projectId);
    const binding = existing ?? origin!;
    if (!pm || !sameBinding(pm, binding)) fail('The saved PM is missing or differs from the local Hub receipt.');
    additions.push({ projectId, title: title![1]!, tabId, threadId: pm!.threadId, provider: pm!.provider ?? 'codex', path: pm!.path });
  }
  return additions;
}

const marker = /\[bellox-native:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\]\s*$/i;
const time = (post: Raw) => Date.parse(string(post.createTime) || string(post.createdTime));

/** Recovery receipts deduplicate remote history; they do not establish a local
 * conversation. This also recognizes receipts saved before explicit holds. */
export function hasLocalThread(state: DeliveryState, commentId: string): boolean {
  return state.requests.some(request => request.commentId === commentId
    && request.pending !== 'hub-recovery-required'
    && !(request.posted && request.outcomeRecorded && !request.reply && !request.plan && !request.decision));
}

/** A marker is only a no-replay receipt, never project or execution authority.
 * The root precedes replies by definition; other ordering needs real dates. */
export function historicalReply(thread: Raw, post: Raw, account: string): { answeredBy?: string; history: boolean } {
  const replies = array(thread.replies).filter(reply => !reply.deleted && marker.test(string(reply.content)));
  let answeredBy: string | undefined;
  for (const reply of replies) {
    const who = author(reply);
    if (who.anonymous || !(who.me === true || (who.me !== false && who.email === account.toLowerCase())) || !postId(reply)) {
      fail('A historical reply marker has no trusted author.');
    }
    if (postId(post) === postId(record(thread.headPost))) answeredBy = postId(reply);
    else {
      const before = time(post), after = time(reply);
      if (!Number.isFinite(before) || !Number.isFinite(after) || before === after) fail('Historical reply order is ambiguous.');
      if (before < after) answeredBy = postId(reply);
    }
  }
  return { answeredBy, history: replies.length > 0 };
}

export function missingHubRoute(): never {
  return fail('An existing comment thread has no trusted local project route.');
}
