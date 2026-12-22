/** Preserve Google's comment bindings; normalize only documented adapter variants. */
import type { OwnerIdentity } from '../google/ownerIdentity.js';
export type Raw = Record<string, unknown>;
export const record = (value: unknown): Raw => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Raw : {};
export const array = (value: unknown): Raw[] => Array.isArray(value) ? value.map(record) : [];
export const string = (value: unknown): string => typeof value === 'string' ? value : '';
export function* tabs(items: unknown): Generator<Raw> {
  for (const tab of array(items)) { yield tab; yield* tabs(tab.childTabs); }
}
const structuralTitles = new Set(['readme', 'post office', 'projects', 'global rules', 'template']);
export const structuralTab = (tab: Raw): boolean => structuralTitles.has(string(record(tab.tabProperties).title).trim().toLowerCase());
/** Only the top-level Projects tab is the shared entry point. */
export const projectsTabs = (document: Raw): Raw[] => array(document.tabs)
  .filter(tab => string(record(tab.tabProperties).title).trim() === 'Projects');

/** Structural tabs and their contents cannot supply a project destination.
 * Projects is the sole structural parent whose children may be projects.
 * Legacy top-level projects remain valid, without moving any existing tab. */
export function* projectTabs(document: Raw): Generator<Raw> {
  function* visit(items: unknown, top: boolean): Generator<Raw> {
    for (const tab of array(items)) {
      if (structuralTab(tab)) {
        if (top && string(record(tab.tabProperties).title).trim() === 'Projects') yield* visit(tab.childTabs, false);
        continue;
      }
      yield tab;
      yield* visit(tab.childTabs, false);
    }
  }
  yield* visit(document.tabs, true);
}
export function author(post: Raw) {
  const raw = record(post.author);
  const identity = record(raw.identity ?? post.authorIdentity ?? post.identity);
  return {
    name: (string(raw.displayName) || string(post.authorName) || string(identity.displayName) || string(identity.name)).trim(),
    email: (string(raw.emailAddress) || string(identity.emailAddress) || string(identity.email)).trim().toLowerCase(),
    id: string(raw.permissionId) || string(raw.id) || string(identity.id) || string(identity.userId) || string(post.authorIdentity) || string(post.identity),
    me: raw.me ?? identity.me ?? post.authorIsMe,
    anonymous: raw.anonymous === true || identity.anonymous === true,
    ...(typeof raw.user === 'string' ? { user: raw.user } : {}),
  };
}
export function authorBinding(post: Raw, identity?: OwnerIdentity): string {
  const { name, email, id, user } = author(post);
  return JSON.stringify({ name, email, id, ...(user !== undefined ? { user } : {}),
    ...(identity && user === identity.user ? { ownerAccount: identity.account.toLowerCase() } : {}) });
}
export const postId = (post: Raw) => string(post.postId) || string(post.id);
/** Contradictory Google metadata cannot be overruled by another identity field. */
export function accountAuthor(post: Raw, account: string, identity?: OwnerIdentity): boolean {
  const who = author(post);
  if (who.anonymous || who.me === false || (who.email && who.email !== account.toLowerCase())) return false;
  if (identity && who.user !== undefined) return identity.account.toLowerCase() === account.toLowerCase() && who.user === identity.user;
  return who.me === true || who.email === account.toLowerCase();
}
export function allowedPost(post: Raw, allowed: readonly string[], identity?: OwnerIdentity, owner?: string): boolean {
  const who = author(post);
  if (!postId(post) || post.deleted || who.anonymous || !who.name) return false;
  // A bound owner's name alone is insufficient, including adapters that omit
  // user. Those must independently prove the account through me or email.
  if (identity && (who.user === identity.user || who.name === owner)) {
    return !!owner && allowed.includes(owner) && accountAuthor(post, identity.account, identity);
  }
  // Same display-name contract as access.ts and the Hub template. Sharing is
  // the identity boundary; do not silently restrict an allowed collaborator to me.
  return allowed.includes(who.name);
}
export function agentPost(post: Raw): boolean {
  // Only explicit agent labels and native receipt markers suppress dispatch.
  // Humans can address OldBlue: or a named PM: without impersonating an agent.
  return /^[a-z0-9][a-z0-9._-]*-agent[\t ]*:/i.test(string(post.content).trimStart())
    || /\[bellox-native:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\]\s*$/i.test(string(post.content));
}
export function posts(thread: Raw): Raw[] {
  const result = [record(thread.headPost), ...array(thread.replies)];
  // Google's replies need not be ordered. Invalid/missing dates keep API order.
  return result.map((post, index) => ({ post, index, time: Date.parse(string(post.createTime) || string(post.createdTime)) }))
    .sort((a, b) => Number.isFinite(a.time) && Number.isFinite(b.time) ? a.time - b.time || a.index - b.index : a.index - b.index)
    .map(item => item.post);
}
export function openThread(thread: Raw): boolean {
  return !thread.deleted && !thread.resolved && thread.status === 'OPEN';
}
export function anchors(document: Raw): Map<string, string | undefined> {
  const result = new Map<string, string | undefined>();
  for (const tab of tabs(document.tabs)) {
    const tabId = string(record(tab.tabProperties).tabId);
    for (const anchor of Object.keys(record(record(tab.documentTab).commentAnchors))) {
      result.set(anchor, result.has(anchor) ? undefined : tabId);
    }
  }
  return result;
}

/** No host paths or recognizable credential material may leave in a model reply. */
export function publicText(text: string): boolean {
  return !/(?:file:\/\/|localhost|127\.0\.0\.1|(?:^|[\s"'`(])~\/|\/(?:home|Users|tmp|mnt|private|var)\/|[A-Za-z]:\\|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})|\b(?:api[_ -]?key|access[_ -]?token|password|secret)\s*[:=]\s*\S+)/im.test(text);
}
