/**
 * Who may trigger agents: the list under "Who may trigger agents" in the
 * README tab of the BellOx Hub, only the owner by
 * default. allowedAuthors reads it with the rules ported from allowed_authors
 * in the former Python comment watcher (its answers are kept as test cases),
 * and `bellox hub watch` checks the same list that `bellox access list` shows. syncAllowedAuthors adds the people mentioned with
 * @ elsewhere on the README tab to that list, each once: it remembers whom it
 * has seen in google/access-sync.json, so a person the owner removes stays
 * removed. Mentions on other tabs never count: agents write those pages.
 * Names are display labels only; dispatch requires a listed Google identity.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createGwscli, type GoogleErrorKind, type Gwscli } from './gwscli.js';
import { HUB_TITLE, HubRecordError, readHub, type SavedHub } from './hub.js';
import { createWorkspace } from './workspace.js';
import { readOwnerIdentity, type OwnerIdentity } from './ownerIdentity.js';

export const AUTHORS_HEADING = 'Who may trigger agents';
const README = 'README';
const OWNER = '{{OWNER}}';

export interface Person { name: string; email: string }

/** Identities explicitly listed on README; never inferred from a display name. */
export interface AuthorGrant { email?: string; user?: string }

export interface AllowedAuthors {
  /** Display names, trimmed, exact case, in list order. Empty for an empty list: nobody may trigger. */
  authors: string[];
  /** The signed-in owner's display name. */
  owner: string;
  /** readme: the README list. owner-default: no README tab or no list, so only the owner. */
  source: 'readme' | 'owner-default';
  /** Account confirmed by the authenticated profile and the saved Hub. */
  account?: string;
  /** Person-chip emails or explicit email/users/<digits> list entries. */
  grants?: AuthorGrant[];
  /** A plain owner label/default; person chips are checked by email instead. */
  ownerListed?: boolean;
  /** Direct Google write proof, checked against the current signed-in account. */
  ownerIdentity?: OwnerIdentity;
}

/** A same-name collaborator chip cannot keep a removed owner's grant alive. */
export function ownerAllowed(access: AllowedAuthors): boolean {
  const account = access.account ?? access.ownerIdentity?.account;
  return (access.ownerListed ?? access.authors.includes(access.owner))
    || !!account && !!access.grants?.some(grant => grant.email === account.toLowerCase()
      || !!grant.user && grant.user === access.ownerIdentity?.user);
}

export type AccessErrorKind = GoogleErrorKind | 'no-hub' | 'damaged-record' | 'readme-ambiguous' | 'no-owner-name' | 'no-list';
export type AccessFailure = { ok: false; error: { kind: AccessErrorKind; message: string; hint: string } };
export type AccessResult<T> = { ok: true; value: T } | AccessFailure;

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const record = (value: unknown): Raw => (isRecord(value) ? value : {});
const items = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** Python's truth value, which the watcher's rules rely on: empty lists, strings and objects are false. */
const truthy = (value: unknown) => (Array.isArray(value) ? value.length > 0 : isRecord(value) ? Object.keys(value).length > 0 : Boolean(value));
const failure = (kind: AccessErrorKind, message: string, hint: string): AccessFailure => ({ ok: false, error: { kind, message, hint } });

/** Every tab, then its child tabs, in document order. */
function* walkTabs(tabs: unknown): Generator<Raw> {
  for (const tab of items(tabs)) {
    if (!isRecord(tab)) continue;
    yield tab;
    yield* walkTabs(tab.childTabs);
  }
}

const bodyOf = (tab: Raw) => items(record(record(tab.documentTab).body).content);
/** Pending suggestions do not count. */
const live = (element: unknown): element is Raw => isRecord(element) && !truthy(element.suggestedInsertionIds)
  && !truthy(record(element.textRun).suggestedInsertionIds) && !truthy(record(element.person).suggestedInsertionIds);

/** Python's str.strip(chars). */
function strip(text: string, chars: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && chars.includes(text.charAt(start))) start += 1;
  while (end > start && chars.includes(text.charAt(end - 1))) end -= 1;
  return text.slice(start, end);
}

interface ReadmeList extends AllowedAuthors {
  /** The README tab, and the end index of the list's last line, after which sync adds lines. */
  tabId?: string;
  lastLineEnd?: number;
  /** The email addresses of the people mentioned on the list's lines, in lower case. */
  emails: string[];
}

/** The tabs named README, at any depth. */
const readmeTabs = (document: unknown) => [...walkTabs(record(document).tabs)].filter((tab) => {
  const title = record(tab.tabProperties).title;
  return typeof title === 'string' && title.trim() === README;
});

function readList(document: unknown, owner: unknown): AccessResult<ReadmeList> {
  if (typeof owner !== 'string' || !owner.trim()) {
    return failure('no-owner-name', 'gwscli did not report the display name of your Google profile.', 'Give your Google profile a name, then try again.');
  }
  const name = owner.trim();
  const readmes = readmeTabs(document);
  if (readmes.length > 1) return failure('readme-ambiguous', 'The Hub has more than one README tab.', 'Rename or delete all but one, then try again.');
  const onlyOwner: ReadmeList = { authors: [name], owner: name, source: 'owner-default', emails: [], ownerListed: true };
  const [readme] = readmes;
  if (!readme) return { ok: true, value: onlyOwner };
  const tabId = record(readme.tabProperties).tabId;
  const names = new Set<string>();
  const emails: string[] = [];
  const grants: AuthorGrant[] = [];
  let found = false;
  let ownerListed = false;
  let lastLineEnd: number | undefined;
  for (const block of bodyOf(readme)) {
    const paragraph = record(record(block).paragraph);
    const elements = items(paragraph.elements).filter(live);
    const text = elements.map((element) => {
      const content = record(element.textRun).content;
      return typeof content === 'string' ? content : '';
    }).join('').trim();
    if (text.replace(/^#+/, '').trim() === AUTHORS_HEADING) {
      if (found) return failure('readme-ambiguous', `The README has more than one "${AUTHORS_HEADING}" list.`, 'Keep one, then try again.');
      found = true;
      continue;
    }
    if (!found) continue;
    const style = record(paragraph.paragraphStyle).namedStyleType;
    if ((typeof style === 'string' && style.startsWith('HEADING_')) || /^#{1,6}\s/.test(text)) break;
    const people = elements.filter((element) => truthy(element.person)).map((element) => record(record(element.person).personProperties));
    const bullet = 'bullet' in paragraph || /^[-*]\s/.test(text);
    if (people.length > 0 && (bullet || !strip(text, '-*,; \t\n'))) {
      for (const person of people) {
        if (typeof person.name === 'string' && person.name.trim()) names.add(person.name.trim());
        if (typeof person.email === 'string' && /^[^\s<>@]+@[^\s<>@]+$/.test(person.email.trim())) {
          const email = person.email.trim().toLowerCase();
          emails.push(email);
          grants.push({ email });
        }
      }
    } else if (bullet) {
      const value = text.replace(/^[-*]\s+/, '').trim();
      if (value) names.add(value === OWNER ? name : value);
      if (value === OWNER || value === name) ownerListed = true;
      if (/^[^\s<>@]+@[^\s<>@]+$/.test(value)) {
        const email = value.toLowerCase();
        emails.push(email);
        grants.push({ email });
      } else if (/^users\/[0-9]+$/.test(value)) grants.push({ user: value });
    } else {
      continue;
    }
    const end = record(block).endIndex;
    if (typeof end === 'number') lastLineEnd = end;
  }
  if (!found) return { ok: true, value: onlyOwner };
  return {
    ok: true,
    value: { authors: [...names], owner: name, source: 'readme', emails, ownerListed, ...(grants.length ? { grants } : {}), ...(typeof tabId === 'string' ? { tabId } : {}), ...(lastLineEnd ? { lastLineEnd } : {}) },
  };
}

/**
 * Who may trigger agents, from a Hub document as `gwscli docs read_doc`
 * returns it, and the owner's display name: the rules of the former Python
 * watcher's allowed_authors. The list under the README's "Who may trigger agents":
 * the names on its bulleted lines and the people mentioned on its lines, with
 * {{OWNER}} read as the authenticated profile's name. No README tab or no list: only the owner. An
 * empty list: nobody.
 */
export function allowedAuthors(document: unknown, owner: unknown): AccessResult<AllowedAuthors> {
  const list = readList(document, owner);
  return list.ok ? { ok: true, value: { authors: list.value.authors, owner: list.value.owner, source: list.value.source, ownerListed: list.value.ownerListed, ...(list.value.grants ? { grants: list.value.grants } : {}) } } : list;
}

/**
 * The people mentioned with @ on the Hub's README tab, tables included and
 * pending suggestions left out; each once, by email. Mentions on other tabs
 * never count: agents write those pages, and a mention there must not let
 * anyone give agents work. With no README tab, or two, there are none.
 */
export function readmeMentions(document: unknown): Person[] {
  const people = new Map<string, Person>();
  const visit = (content: unknown[]): void => {
    for (const block of content) {
      for (const element of elementsWithPeople(block)) {
        const { name, email } = record(record(element.person).personProperties);
        if (typeof email !== 'string' || !email || typeof name !== 'string' || !name.trim()) continue;
        if (!people.has(email.toLowerCase())) people.set(email.toLowerCase(), { name: name.trim(), email });
      }
      for (const row of items(record(record(block).table).tableRows)) {
        for (const cell of items(record(row).tableCells)) visit(items(record(cell).content));
      }
    }
  };
  const [readme, ...others] = readmeTabs(document);
  if (readme && others.length === 0) visit(bodyOf(readme));
  return [...people.values()];
}

const elementsWithPeople = (block: unknown) => items(record(record(block).paragraph).elements).filter((element): element is Raw => live(element) && truthy(element.person));

export interface AccessSync {
  list: AllowedAuthors;
  /** The people sync adds, in the order they are first mentioned. */
  add: Person[];
  requests: object[];
  /** Why mentioned people were not added. */
  note?: string;
}

/**
 * What sync adds to the README list: each person mentioned with @ on the
 * README tab who is not on the list yet, by email or by name, and whom an
 * earlier sync has not seen (`seen`, email addresses), as a mention on a new
 * line after the list's last line. It never removes or changes a line.
 */
export function planAccessSync(document: unknown, owner: unknown, seen: readonly string[] = []): AccessResult<AccessSync> {
  const read = readList(document, owner);
  if (!read.ok) return read;
  const { authors, source, emails, tabId, lastLineEnd } = read.value;
  if (source === 'owner-default' || !tabId) {
    return failure('no-list', `The README of your ${HUB_TITLE} has no "${AUTHORS_HEADING}" list, so sync has nowhere to add people.`,
      `Put the "${AUTHORS_HEADING}" section back on the README tab, as the Hub template has it, then try again.`);
  }
  const list: AllowedAuthors = { authors, owner: read.value.owner, source, ownerListed: read.value.ownerListed, ...(read.value.grants ? { grants: read.value.grants } : {}) };
  const known = new Set([...emails, ...seen.map((email) => email.toLowerCase())]);
  const add = readmeMentions(document).filter((person) => !known.has(person.email.toLowerCase()) && !authors.includes(person.name));
  if (add.length === 0) return { ok: true, value: { list, add, requests: [] } };
  if (lastLineEnd === undefined) {
    return { ok: true, value: { list, add: [], requests: [], note: 'The list is empty, so nobody may trigger agents. Sync adds nobody to an empty list; give it a line first.' } };
  }
  // The new lines go after the list's last line: the line breaks first, then
  // one mention on each new line, from the last one up, so no index moves.
  const at = lastLineEnd - 1;
  const requests: object[] = [{ insertText: { text: '\n'.repeat(add.length), location: { index: at, tabId } } }];
  for (const [line, person] of [...add.entries()].reverse()) {
    // Keep the returned name for access checks, but only send the email to Docs.
    requests.push({ insertPerson: { personProperties: { email: person.email }, location: { index: at + line + 1, tabId } } });
  }
  return { ok: true, value: { list, add, requests } };
}

/** The recorded Hub, once its copy is finished. */
async function finishedHub(home: string): Promise<AccessResult<SavedHub>> {
  let hub: SavedHub | undefined;
  try {
    hub = await readHub(home);
  } catch (error) {
    if (error instanceof HubRecordError) return failure('damaged-record', error.message, error.hint);
    throw error;
  }
  if (!hub) {
    return failure('no-hub', `No ${HUB_TITLE} is recorded yet, so there is no list of who may trigger agents.`,
      'Run bellox hub ensure: it copies the Hub template into the BellOx Drive folder.');
  }
  if (!hub.filled) return failure('no-hub', `The ${HUB_TITLE} is copied, but its tabs are not all filled in yet.`, 'Run bellox hub ensure to finish it.');
  return { ok: true, value: hub };
}

/** The Hub document and the owner's display name, through the adapter as the Hub's account. */
async function readHubDocument(gwscli: Gwscli, documentId: string, account: string): Promise<AccessResult<{ document: Raw; owner: unknown; email: unknown }>> {
  const profile = await gwscli.call('people', 'get_user_profile');
  if (!profile.ok) return profile;
  const email = record(profile.value).emailAddress;
  if (gwscli.account?.toLowerCase() !== account.toLowerCase()
    || typeof email !== 'string' || email.toLowerCase() !== account.toLowerCase()) {
    return failure('wrong-account', 'Google did not confirm the account bound to this Hub.', 'Use the Google account saved for this Hub.');
  }
  const document = await createWorkspace(gwscli).docs.read(documentId);
  if (!document.ok) return document;
  return { ok: true, value: { document: document.value, owner: record(profile.value).name, email: record(profile.value).emailAddress } };
}

/** Who may trigger agents in the recorded Hub, read from its README now. */
export async function readAllowedAuthors(home: string, gwscli?: Gwscli): Promise<AccessResult<AllowedAuthors & { hub: SavedHub }>> {
  const hub = await finishedHub(home);
  if (!hub.ok) return hub;
  const read = await readHubDocument(gwscli ?? createGwscli({ account: hub.value.account }), hub.value.id, hub.value.account);
  if (!read.ok) return read;
  const list = allowedAuthors(read.value.document, read.value.owner);
  if (!list.ok) return list;
  let ownerIdentity: OwnerIdentity | undefined;
  try { ownerIdentity = await readOwnerIdentity(home, hub.value); }
  catch { return failure('damaged-record', 'The private owner identity receipt is invalid or unconfirmed.', 'Keep the receipt and inspect the README setup comment before recovery; do not infer identity from comments.'); }
  if (ownerIdentity && list.value.source !== 'readme') {
    return failure('no-list', 'The bound Hub owner needs the current README access list.', 'Restore the README access list before giving agents work.');
  }
  return { ok: true, value: { ...list.value, hub: hub.value, account: hub.value.account, ...(ownerIdentity ? { ownerIdentity } : {}) } };
}

/** Whom sync has seen mentioned in a Hub, in google/access-sync.json, readable only by its owner. */
interface SeenMentions { hubId: string; seen: string[] }

export function accessSyncPath(home: string): string {
  return join(home, 'google', 'access-sync.json');
}

async function readSeen(home: string, hubId: string): Promise<AccessResult<string[]>> {
  const path = accessSyncPath(home);
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, value: [] };
    return failure('damaged-record', `BellOx could not read whom access sync has seen: ${(error as Error).message}`,
      `Fix or delete ${path}, then run bellox access sync again. Without it, sync treats every mention in the Hub as new.`);
  }
  const stored = isRecord(value) ? value : {};
  if (typeof stored.hubId !== 'string' || !Array.isArray(stored.seen) || !stored.seen.every((email) => typeof email === 'string')) {
    return failure('damaged-record', `${path} does not hold a Hub ID and a list of email addresses.`,
      `Fix or delete ${path}, then run bellox access sync again. Without it, sync treats every mention in the Hub as new.`);
  }
  // A new Hub starts with nobody seen.
  return { ok: true, value: stored.hubId === hubId ? (stored.seen as string[]) : [] };
}

async function writeSeen(home: string, mentions: SeenMentions): Promise<void> {
  const path = accessSyncPath(home);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(mentions, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

/**
 * Adds the people mentioned with @ on the recorded Hub's README tab to its
 * list, each once, and returns the list after that.
 */
export async function syncAllowedAuthors(home: string, gwscli?: Gwscli): Promise<AccessResult<AllowedAuthors & { hub: SavedHub; added: Person[]; note?: string }>> {
  const hub = await finishedHub(home);
  if (!hub.ok) return hub;
  const seen = await readSeen(home, hub.value.id);
  if (!seen.ok) return seen;
  const google = gwscli ?? createGwscli({ account: hub.value.account });
  const read = await readHubDocument(google, hub.value.id, hub.value.account);
  if (!read.ok) return read;
  const plan = planAccessSync(read.value.document, read.value.owner, seen.value);
  if (!plan.ok) return plan;
  const { list, add, requests, note } = plan.value;
  if (requests.length > 0) {
    const updated = await createWorkspace(google).docs.update(hub.value.id, requests);
    if (!updated.ok) return updated;
  }
  // An empty list adds nobody, so nobody counts as seen until it has a line.
  if (!note) {
    const mentioned = readmeMentions(read.value.document).map((person) => person.email.toLowerCase());
    try {
      await writeSeen(home, { hubId: hub.value.id, seen: [...new Set([...seen.value, ...mentioned])] });
    } catch (error) {
      return failure('failed', `BellOx updated the list but could not record whom it has seen: ${(error as Error).message}`,
        `Check that ${dirname(accessSyncPath(home))} can be written; until then a person you remove may be added again.`);
    }
  }
  return { ok: true, value: { ...list, authors: [...list.authors, ...add.map((person) => person.name)], hub: hub.value, added: add, ...(note ? { note } : {}) } };
}
