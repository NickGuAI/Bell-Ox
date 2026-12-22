/** Preserve Google's comment bindings; normalize only documented adapter variants. */
import { ownerAllowed, type AllowedAuthors } from '../google/access.js';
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
    ...(raw.user !== undefined || identity.user !== undefined ? { user: string(raw.user ?? identity.user) } : {}),
  };
}
export function authorBinding(post: Raw, identity?: OwnerIdentity): string {
  const { name, email, id, user } = author(post);
  return JSON.stringify({ name, email, id, ...(user !== undefined ? { user } : {}),
    ...(identity && user === identity.user ? { ownerAccount: identity.account.toLowerCase() } : {}) });
}
export const postId = (post: Raw) => string(post.postId) || string(post.id);
/** Contradictory Google metadata cannot be overruled by another identity field. */
function conflictingIdentity(post: Raw): boolean {
  const raw = record(post.author);
  const identities = [raw, record(raw.identity), record(post.authorIdentity), record(post.identity)];
  const emails = identities.flatMap(value => [value.emailAddress, value.email])
    .filter(value => value !== undefined);
  const users = identities.map(value => value.user).filter(value => value !== undefined);
  const flags = [...identities.map(value => value.me), post.authorIsMe].filter(value => value !== undefined);
  return emails.some(value => typeof value !== 'string' || !value.trim())
    || new Set(emails.map(value => string(value).trim().toLowerCase())).size > 1
    || users.some(value => typeof value !== 'string' || !/^users\/[0-9]+$/.test(value))
    || new Set(users).size > 1
    || flags.some(value => typeof value !== 'boolean') || new Set(flags).size > 1
    || identities.some(value => value.anonymous === true);
}
export function accountAuthor(post: Raw, account: string, identity?: OwnerIdentity): boolean {
  const who = author(post), email = account.trim().toLowerCase();
  if (!email || (identity && identity.account.toLowerCase() !== email) || conflictingIdentity(post) || who.anonymous || who.me === false || (who.email && who.email !== email)) return false;
  if (identity && who.user !== undefined) return identity.account.toLowerCase() === email && who.user === identity.user;
  return who.me === true || who.email === email;
}
/** New callers pass the complete current access result. The legacy signature
 * remains loadable but display names alone no longer grant access. */
export function allowedPost(post: Raw, access: AllowedAuthors | readonly string[], identity?: OwnerIdentity, owner?: string): boolean {
  const allowed: AllowedAuthors = 'authors' in access ? access : {
    authors: [...access], owner: owner ?? '', source: 'readme', ownerIdentity: identity, account: identity?.account,
  };
  const who = author(post);
  if (!postId(post) || inactivePost(post) || agentPost(post) || conflictingIdentity(post) || who.anonymous) return false;
  const account = allowed.account ?? allowed.ownerIdentity?.account;
  if (!account) return false; // me is meaningful only on the bound account.
  const isOwner = accountAuthor(post, account, allowed.ownerIdentity);
  if (isOwner) return ownerAllowed(allowed);
  // Guests require a real Docs user and verified profile provenance, never a
  // display name, comment email, link ID or an editable contact record.
  if (who.me === true || who.email === account.toLowerCase() || (who.user && who.user === allowed.ownerIdentity?.user)) return false;
  return !!who.user && !!allowed.verifiedGuests?.some(proof => proof.user === who.user
    && (!who.email || who.email === proof.email) && allowed.grants?.some(grant => grant.email === proof.email));
}
export function agentPost(post: Raw): boolean {
  // Only explicit agent labels and native receipt markers suppress dispatch.
  // Humans can address OldBlue: or a named PM: without impersonating an agent.
  return /^[a-z0-9][a-z0-9._-]*-agent[\t ]*:/i.test(string(post.content).trimStart())
    || /\[bellox-native:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\]\s*$/i.test(string(post.content));
}
/** Event/import metadata cannot turn old or synthetic text into new work. */
export function inactivePost(post: Raw): boolean {
  return !!(post.deleted || post.fromCopiedDocument || post.fromImportedDocument || post.fromDocumentComparison)
    || ['RESOLVE', 'REOPEN'].includes(string(post.commentAction))
    || ['resolve', 'reopen'].includes(string(post.action));
}
/** Labels are content, not author evidence. */
export function authenticatedAgentPost(post: Raw, account: string, identity?: OwnerIdentity): boolean {
  return !!postId(post) && !inactivePost(post) && agentPost(post) && accountAuthor(post, account, identity);
}
/** Drive returns the root comment as a post; Docs returns headPost. Neither
 * quoted text nor an opaque Drive anchor can manufacture a Docs anchor ID. */
export function normalizeThread(thread: Raw): Raw {
  if (thread.headPost) return thread;
  if (!string(thread.id)) return thread;
  return { ...thread, commentId: thread.id, headPost: thread,
    status: thread.status ?? (thread.resolved === false ? 'OPEN' : thread.resolved === true ? 'RESOLVED' : undefined) };
}
export function posts(thread: Raw): Raw[] {
  const normalized = normalizeThread(thread);
  const result = [record(normalized.headPost), ...array(normalized.replies)];
  // Google's replies need not be ordered. Invalid/missing dates keep API order.
  return result.map((post, index) => ({ post, index, time: Date.parse(string(post.createTime) || string(post.createdTime)) }))
    .sort((a, b) => Number.isFinite(a.time) && Number.isFinite(b.time) ? a.time - b.time || a.index - b.index : a.index - b.index)
    .map(item => item.post);
}
export function openThread(thread: Raw): boolean {
  const normalized = normalizeThread(thread);
  return !normalized.deleted && !normalized.resolved && normalized.status === 'OPEN';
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
