import type { OwnerIdentity } from '../google/ownerIdentity.js';
import { array, accountAuthor, postId, normalizeThread, inactivePost, projectTabs, projectsTabs, record, string, tabs, type Raw } from './deliveryGoogle.js';
import { pageText, projectThreadLink } from './deliveryPage.js';
import type { DeliveryRoute, DeliveryState } from './deliveryStore.js';
import { NativeError, readSession } from './store.js';

const fail = (detail: string): never => {
  throw new NativeError('hub-recovery-required', `${detail} Restore this Hub's native/docs-watch.json and matching native/pm-ID.json records from backup. Keep the affected pages and receipts; do not recreate an old PM. Unrelated Projects comments and bound project pages can continue.`);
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
export interface HubRouteHold {
  tabId: string;
  projectIds: string[];
  title?: string;
  message: string;
}

export async function recoverHubRoutes(home: string, state: DeliveryState, document: Raw, projectsId: string): Promise<{ routes: DeliveryRoute[]; holds: HubRouteHold[] }> {
  const additions: DeliveryRoute[] = [];
  const holds: HubRouteHold[] = [];
  const eligible = new Set(projectTabs(document));
  const shared = projectsTabs(document);
  const pages = [...tabs(document.tabs)].map(tab => {
    const props = record(tab.tabProperties);
    const tabId = string(props.tabId);
    const known = state.routes.find(route => route.tabId === tabId);
    const title = eligible.has(tab) ? /^(.*) \(([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})\)$/.exec(string(props.title)) : null;
    const text = pageText(tab);
    const header = eligible.has(tab) ? /^(?:PM: [^\n]+\n)?Project: ([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})(?:\n|$)/.exec(text) : null;
    const priorProjects = state.requests.filter(request => request.tabId === tabId
      && tabId !== projectsId && !request.projectsSource).map(request => request.projectId);
    const projectIds = [...new Set([known?.projectId, title?.[2], header?.[1], ...priorProjects].filter((id): id is string => !!id))];
    return { tab, props, tabId, known, title, header, projectIds };
  });
  for (const page of pages) {
    const { tab, tabId, known, title, header, projectIds } = page;
    try {
      if (shared.includes(tab) && shared.length > 1) fail('The shared Projects tab is ambiguous. Keep one Projects tab before submitting work there.');
      if (!eligible.has(tab)) {
        if (projectIds.length) fail('A structural Hub page conflicts with a local project receipt.');
        continue;
      }
      // Include bound pages in ambiguity detection, and decide all holds before
      // returning any recovered route. Array order cannot pick a duplicate winner.
      if (projectIds.some(id => pages.filter(other => other.projectIds.includes(id)).length > 1)
        || pages.filter(other => other.tabId === tabId).length > 1) fail('Project pages have ambiguous local routes.');
      if (projectIds.length > 1 || (known && tabId === projectsId)) fail('A project page conflicts with its local route.');
      if (known) continue;
      if (!title && !header) {
        if (projectIds.length) fail('A formerly bound project page has lost its identity labels and route.');
        // Ordinary notes and unassigned tabs are outside watcher intake.
        continue;
      }
      const existing = title && state.routes.find(route => route.projectId === title[2]);
      if (existing?.tabCreatingParentId && !array(shared.find(parent => record(parent.tabProperties).tabId === existing.tabCreatingParentId)?.childTabs).includes(tab)) fail('A pending project page has a different parent than its creation receipt.');
      // A durable in-flight tab creation belongs to ensureTab below intake.
      if (existing?.tabCreating && !existing.tabId && !header) continue;
      if (!title || !header || header[1] !== title[2] || !tabId || tabId === projectsId) fail('An unbound project page has conflicting identity labels.');
      const projectId = title![2]!;
      if (existing?.tabId || (existing && existing.title !== title![1])
        || additions.some(route => route.tabId === tabId)) fail('Project pages have ambiguous local routes.');
      const origin = state.requests.find(request => request.plan?.action === 'project'
        && request.plan.projectId === projectId && request.plan.title === title![1]
        && request.tabId === projectsId
        && hasLink(record(tab.documentTab).body, projectThreadLink(state.hubId, projectsId, request.commentId))
        && (existing || request.projectId === projectId || request.targetProjectId === projectId));
      if (!origin) fail('An existing project page has no trusted local Hub context.');
      const pm = await readSession(home, projectId).catch(() => fail('The saved PM record cannot be verified.'));
      const binding = existing ?? origin!;
      if (!pm || !sameBinding(pm, binding)) fail('The saved PM is missing or differs from the local Hub receipt.');
      additions.push({ projectId, title: title![1]!, tabId, threadId: pm!.threadId, provider: pm!.provider ?? 'codex', path: pm!.path });
    } catch (error) {
      if (!(error instanceof NativeError) || error.code !== 'hub-recovery-required') throw error;
      holds.push({ tabId, projectIds, ...(title ? { title: title[1] } : {}), message: error.message });
    }
  }
  const blocked = new Set(holds.flatMap(hold => hold.projectIds));
  return { routes: additions.filter(route => !blocked.has(route.projectId)), holds };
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
export function historicalReply(thread: Raw, post: Raw, account: string, identity?: OwnerIdentity): { answeredBy?: string; history: boolean } {
  thread = normalizeThread(thread);
  const replies = array(thread.replies).filter(reply => !inactivePost(reply) && marker.test(string(reply.content)));
  let answeredBy: string | undefined;
  for (const reply of replies) {
    if (!accountAuthor(reply, account, identity) || !postId(reply)) {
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
