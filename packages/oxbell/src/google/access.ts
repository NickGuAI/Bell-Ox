/** The Hub owner is always enabled. Guests need a native people chip on the
 * single grant line AND a verified account email from a trusted Google profile.
 * Reading or refreshing access never writes the Hub or expands permissions. */
import { join } from 'node:path';
import { createGwscli, type GoogleErrorKind, type Gwscli } from './gwscli.js';
import { HUB_TITLE, HubRecordError, readHub, type SavedHub } from './hub.js';
import { createWorkspace } from './workspace.js';
import { readOwnerIdentity, type OwnerIdentity } from './ownerIdentity.js';

export const AUTHORS_HEADING = 'Who may trigger agents';
export const TRIGGER_LINE = 'Who can trigger my agents?';
export interface Person { name: string; email: string }
export interface AuthorGrant { email: string }
export interface AllowedAuthors {
  /** Labels for display only; never used to authenticate a post. */
  authors: string[];
  owner: string;
  source: 'readme' | 'owner-default';
  account?: string;
  /** Only native chips from a unique owner-bearing grant line. */
  grants?: AuthorGrant[];
  /** Ephemeral proof from a trusted Google People read, never a Doc or contact. */
  verifiedGuests?: { user: string; email: string }[];
  ownerIdentity?: OwnerIdentity;
}
/** README content cannot revoke the authenticated Hub owner. */
export function ownerAllowed(access: AllowedAuthors): boolean {
  return !!(access.account ?? access.ownerIdentity?.account);
}
export type AccessErrorKind = GoogleErrorKind | 'no-hub' | 'damaged-record' | 'readme-ambiguous' | 'no-owner-name' | 'no-list';
export type AccessFailure = { ok: false; error: { kind: AccessErrorKind; message: string; hint: string } };
export type AccessResult<T> = { ok: true; value: T } | AccessFailure;

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Raw : {};
const items = (value: unknown): Raw[] => Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const suggested = (value: unknown): boolean => !!value && (Array.isArray(value) ? value.length > 0 : true);
const emailOf = (value: unknown) => text(value).trim().toLowerCase();
const emailPattern = /^[^@\s]+@[^@\s]+$/;
const failure = (kind: AccessErrorKind, message: string, hint: string): AccessFailure => ({ ok: false, error: { kind, message, hint } });
function parts(block: Raw): Raw[] {
  if (suggested(block.suggestedInsertionIds)) return [];
  return items(record(block.paragraph).elements).filter(part => !suggested(part.suggestedInsertionIds)
    && !suggested(record(part.textRun).suggestedInsertionIds) && !suggested(record(part.person).suggestedInsertionIds));
}
const lineText = (parts: Raw[]) => parts.map(part => text(record(part.textRun).content)).join('').trim();

/** Canonical line, or OxBell's original owner-chip paragraph immediately after
 * its exact heading. Child READMEs, tables, extra grant lines and prose never
 * supply guests. Both forms at once are ambiguous, not additive. */
function grantPeople(document: unknown, account: string): Person[] | undefined {
  const readmes = items(record(document).tabs).filter(tab => record(tab.tabProperties).title === 'README');
  if (readmes.length !== 1 || !emailPattern.test(account)) return undefined;
  const blocks = items(record(record(readmes[0]!.documentTab).body).content);
  const lines = blocks.map(block => ({ block, parts: parts(block) }));
  const canonical = lines.filter(line => lineText(line.parts).startsWith(TRIGGER_LINE));
  const legacy = lines.map((line, index) => ({ ...line, index })).filter(line => lineText(line.parts) === AUTHORS_HEADING);
  let chosen: Raw[], prefix: string;
  if (canonical.length === 1 && legacy.length === 0) {
    chosen = canonical[0]!.parts; prefix = TRIGGER_LINE;
    if (lineText(chosen) !== prefix) return undefined;
  } else if (canonical.length === 0 && legacy.length === 1) {
    const at = legacy[0]!.index, line = lines[at + 1];
    if (!line || !record(line.block.paragraph).bullet || lineText(line.parts) !== '') return undefined;
    // Additional chip-only list rows were accepted by the old sync. They do
    // not become a second grant line or silently widen this one.
    for (const later of lines.slice(at + 2)) {
      if (/^HEADING_[1-6]$/.test(text(record(record(later.block.paragraph).paragraphStyle).namedStyleType))) break;
      if (later.parts.some(part => part.person) && !lineText(later.parts)) return undefined;
    }
    chosen = line.parts; prefix = '';
  } else return undefined;
  const people = new Map<string, Person>();
  let before = '';
  for (const part of chosen) {
    if (part.textRun) { before += text(record(part.textRun).content); continue; }
    const person = record(record(part.person).personProperties), email = emailOf(person.email);
    if (before.trim() !== prefix || !emailPattern.test(email)) return undefined;
    people.set(email, { name: text(person.name).trim() || email, email });
  }
  return people.has(account) ? [...people.values()] : undefined;
}

export function allowedAuthors(document: unknown, owner: unknown, account?: string): AccessResult<AllowedAuthors> {
  const name = text(owner).trim() || account || 'Owner';
  const people = grantPeople(document, emailOf(account));
  const guests = people?.filter(person => person.email !== emailOf(account)) ?? [];
  return { ok: true, value: { authors: [name, ...guests.map(person => person.name)], owner: name,
    source: people ? 'readme' : 'owner-default', ...(account ? { account } : {}), grants: guests.map(({ email }) => ({ email })) } };
}

/** Kept as a read-only projection of the grant line, never a whole-README scan. */
export function readmeMentions(document: unknown, account?: string): Person[] {
  return grantPeople(document, emailOf(account)) ?? [];
}
export interface AccessSync { list: AllowedAuthors; add: Person[]; requests: object[]; note?: string }
const syncNote = 'Access refresh is read-only. Add or remove native people chips on the single owner-bearing grant line yourself; OxBell never adds authors.';
export function planAccessSync(document: unknown, owner: unknown, _seen: readonly string[] = []): AccessResult<AccessSync> {
  void _seen;
  const list = allowedAuthors(document, owner);
  return list.ok ? { ok: true, value: { list: list.value, add: [], requests: [], note: syncNote } } : list;
}

async function finishedHub(home: string): Promise<AccessResult<SavedHub>> {
  let hub: SavedHub | undefined;
  try { hub = await readHub(home); }
  catch (error) { if (error instanceof HubRecordError) return failure('damaged-record', error.message, error.hint); throw error; }
  if (!hub) {
    return failure('no-hub', `No ${HUB_TITLE} is recorded yet, so no comment can give agents work.`,
      'Run oxbell hub ensure: it copies the Hub template into the OxBell Drive folder.');
  }
  if (!hub.filled) return failure('no-hub', `The ${HUB_TITLE} is copied, but its tabs are not all filled in yet.`, 'Run oxbell hub ensure to finish it.');
  return { ok: true, value: hub };
}
export async function readAllowedAuthors(home: string, injected?: Gwscli): Promise<AccessResult<AllowedAuthors & { hub: SavedHub }>> {
  const hub = await finishedHub(home);
  if (!hub.ok) return hub;
  const google = injected ?? createGwscli({ account: hub.value.account });
  const profile = await google.call('people', 'get_user_profile');
  if (!profile.ok) return profile;
  if (emailOf(google.account) !== emailOf(hub.value.account) || emailOf(record(profile.value).emailAddress) !== emailOf(hub.value.account)) {
    return failure('wrong-account', 'Google did not confirm the account bound to this Hub.', 'Use the Google account saved for this Hub.');
  }
  const document = await createWorkspace(google).docs.read(hub.value.id);
  if (!document.ok) return document;
  const list = allowedAuthors(document.value, record(profile.value).name, hub.value.account);
  if (!list.ok) return list;
  let ownerIdentity: OwnerIdentity | undefined;
  try { ownerIdentity = await readOwnerIdentity(home, hub.value); }
  catch { return failure('damaged-record', 'The private owner identity receipt is invalid or unconfirmed.', 'Keep the receipt for recovery; never infer a binding from comments.'); }
  return { ok: true, value: { ...list.value, hub: hub.value, ...(ownerIdentity ? { ownerIdentity } : {}) } };
}

/** Verify only candidate Docs users, with provenance metadata intact. Missing
 * capability, existing-scope denial or unverified/contact-only data denies that
 * guest. No lookup runs in owner-only mode and no proof survives this read. */
export async function verifyGuestAuthors(access: AllowedAuthors, posts: readonly Raw[], google: Gwscli): Promise<AllowedAuthors> {
  const result: AllowedAuthors = { ...access, verifiedGuests: [] };
  const emails = new Set(access.grants?.map(grant => grant.email) ?? []);
  if (!emails.size || !access.account || emailOf(google.account) !== emailOf(access.account) || !google.readPersonProfile) return result;
  const users = new Set(posts.filter(post => record(post.author).me !== true && !record(post.author).anonymous
    && (!access.ownerIdentity || record(post.author).user !== access.ownerIdentity.user)
    && !post.deleted && !post.fromCopiedDocument && !post.fromImportedDocument && !post.fromDocumentComparison
    && !['RESOLVE', 'REOPEN'].includes(text(post.commentAction)))
    .map(post => text(record(post.author).user)).filter(user => /^users\/[0-9]+$/.test(user)));
  for (const user of users) {
    const resourceName = `people/${user.slice('users/'.length)}`;
    let profile;
    try { profile = await google.readPersonProfile(resourceName); } catch { continue; }
    if (!profile.ok || record(profile.value).resourceName !== resourceName) continue;
    for (const address of items(record(profile.value).emailAddresses)) {
      const metadata = record(address.metadata), email = emailOf(address.value);
      if (metadata.verified === true && ['ACCOUNT', 'PROFILE', 'DOMAIN_PROFILE'].includes(text(record(metadata.source).type)) && emails.has(email)) {
        result.verifiedGuests!.push({ user, email });
      }
    }
  }
  return result;
}

/** Historical path only. Retained exports never read, rewrite or delete it. */
export function accessSyncPath(home: string): string { return join(home, 'google', 'access-sync.json'); }
export async function syncAllowedAuthors(home: string, google?: Gwscli): Promise<AccessResult<AllowedAuthors & { hub: SavedHub; added: Person[]; note?: string }>> {
  const result = await readAllowedAuthors(home, google);
  return result.ok ? { ok: true, value: { ...result.value, added: [], note: syncNote } } : result;
}
