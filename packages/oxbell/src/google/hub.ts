/** Default Hub provisioning uses the shared native layout. Recorded finished
 * Hubs are reused unchanged, including legacy layouts. Unfinished copies are
 * resumed only when their content still matches the shipped template. */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fail, type GoogleErrorKind, type GoogleResult, type Gwscli } from './gwscli.js';
import { HUB_LAYOUT, type HubPage } from './hubTemplate.js';
import { hubPageRequests } from './hubRender.js';
import { createWorkspace, quote, type Workspace } from './workspace.js';

export const HUB_TITLE = 'OxBell Hub';
export const DOCUMENT_MIME_TYPE = 'application/vnd.google-apps.document';
const OWNER = '{{OWNER}}';
const RERUN = 'run oxbell hub ensure';

/** What OxBell keeps about the Hub, in google/hub.json in the OxBell home. */
export interface SavedHub {
  account: string;
  id: string;
  /** false until every tab is filled in: the next run finishes them. */
  filled: boolean;
}

export interface HubStore {
  /** Where the record is kept, for messages. */
  readonly path: string;
  read(): Promise<SavedHub | undefined>;
  write(hub: SavedHub): Promise<void>;
}

export interface EnsuredHub {
  id: string;
  link: string;
  /**
   * created: copied from the template now. completed: copied earlier, its
   * tabs filled in now. found: a Hub already in the folder, now recorded.
   * kept: the recorded Hub, unchanged.
   */
  state: 'created' | 'completed' | 'found' | 'kept';
  /** The recorded Hub this one replaces, because that one was deleted for good. */
  replaced?: string;
}

export type HubErrorKind = GoogleErrorKind | 'damaged-record' | 'duplicate-hubs' | 'hub-in-trash';
export type HubFailure = { ok: false; error: { kind: HubErrorKind; message: string; hint: string } };
export type HubResult = { ok: true; value: EnsuredHub } | HubFailure;

export const hubLink = (id: string) => `https://docs.google.com/document/d/${id}/edit`;

/** A Google Doc named OxBell Hub directly inside the OxBell folder. */
export const hubQuery = (folderId: string) => [
  `parentId = ${quote(folderId)}`,
  `title = ${quote(HUB_TITLE)}`,
  `mimeType = ${quote(DOCUMENT_MIME_TYPE)}`,
  'trashed = false',
].join(' and ');

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const items = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const failure = (kind: HubErrorKind, message: string, hint: string): HubFailure => ({ ok: false, error: { kind, message, hint } });
const done = (id: string, state: EnsuredHub['state'], replaced?: string): HubResult => (
  { ok: true, value: { id, link: hubLink(id), state, ...(replaced ? { replaced } : {}) } });
const damagedHint = (store: HubStore) => `Fix or delete ${store.path}, then ${RERUN}: it finds the ${HUB_TITLE} Doc in the OxBell Drive folder again, and copies the template only when there is none.`;
const damagedMessage = (error: unknown) => `OxBell could not read its Hub record: ${(error as Error).message}`;

/** A Hub record OxBell cannot read. It is reported, never replaced. */
export class HubRecordError extends Error {
  readonly kind = 'damaged-record';
  constructor(message: string, readonly hint: string) {
    super(message);
    this.name = 'HubRecordError';
  }
}

/** Keeps the Hub's record in google/hub.json, readable only by its owner. */
export function hubStore(home: string): HubStore {
  const path = join(home, 'google', 'hub.json');
  return {
    path,
    async read() {
      let text: string;
      try {
        text = await readFile(path, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
      const value: unknown = JSON.parse(text);
      if (!isRecord(value) || typeof value.account !== 'string' || !value.account
        || typeof value.id !== 'string' || !/^[\w-]+$/.test(value.id) || typeof value.filled !== 'boolean') {
        throw new Error(`${path} does not hold an account, a document ID and whether the tabs are filled in.`);
      }
      return { account: value.account, id: value.id, filled: value.filled };
    },
    async write(hub) {
      await mkdir(dirname(path), { recursive: true });
      const temporary = `${path}.${process.pid}.tmp`;
      await writeFile(temporary, `${JSON.stringify(hub, null, 2)}\n`, { mode: 0o600 });
      await rename(temporary, path);
    },
  };
}

/**
 * The Hub recorded in this OxBell home: its Google account, document ID and
 * whether its tabs are all filled in. undefined before the first copy; treat a
 * Hub whose tabs are not filled in as no Hub yet. Other commands read the
 * record only through this function. Throws HubRecordError when it is damaged.
 */
export async function readHub(home: string): Promise<SavedHub | undefined> {
  const store = hubStore(home);
  try {
    return await store.read();
  } catch (error) {
    throw new HubRecordError(damagedMessage(error), damagedHint(store));
  }
}

/**
 * Makes sure the OxBell folder `folderId` has its Hub: the recorded one, or
 * the one Doc named OxBell Hub in the folder, or else a new copy of the
 * template. Running it again changes nothing.
 */
export async function ensureHub(gwscli: Gwscli, folderId: string, store: HubStore): Promise<HubResult> {
  const account = gwscli.account;
  if (!account) return fail('no-account', 'No Google account is selected for OxBell, so nothing was run.');
  let saved: SavedHub | undefined;
  try {
    saved = await store.read();
  } catch (error) {
    return failure('damaged-record', damagedMessage(error), damagedHint(store));
  }
  const google = createWorkspace(gwscli);
  let replaced: string | undefined;
  if (saved && saved.account.toLowerCase() === account.toLowerCase()) {
    const current = await google.drive.get(saved.id);
    if (current.ok && current.value.trashed) {
      return failure('hub-in-trash', `The OxBell Hub ${hubLink(saved.id)} is in the trash of your Google Drive.`,
        `Restore it from the trash, then ${RERUN}. OxBell makes a new Hub only once the old one is deleted for good.`);
    }
    if (current.ok && current.value.mimeType !== DOCUMENT_MIME_TYPE) {
      return failure('damaged-record', `${store.path} names ${saved.id}, which is not a Google Doc.`, damagedHint(store));
    }
    if (current.ok) return saved.filled ? done(saved.id, 'kept') : finish(google, gwscli, store, saved, 'completed');
    // Keep the record on any error but "not found": access or the sign-in may come back.
    if (current.error.kind !== 'not-found') return current;
    replaced = saved.id;
  }

  const found = await google.drive.find(hubQuery(folderId));
  if (!found.ok) return found;
  if (found.value.length > 1) {
    return failure('duplicate-hubs',
      `The OxBell Drive folder holds ${found.value.length} Google Docs named ${HUB_TITLE} (${found.value.map((file) => file.id).join(', ')}). OxBell uses exactly one and will not pick one for you.`,
      `Rename, move or delete all but one of them, then ${RERUN}.`);
  }
  const [only] = found.value;
  if (only) {
    const hub: SavedHub = { account, id: only.id, filled: true };
    const recorded = await save(store, hub);
    return recorded.ok ? done(hub.id, 'found', replaced) : recorded;
  }

  const made = await google.drive.createEmptyDocument(HUB_TITLE, folderId);
  if (!made.ok) return made;
  if (made.value.mimeType && made.value.mimeType !== DOCUMENT_MIME_TYPE) {
    const trashed = await google.drive.trash(made.value.id);
    return fail('failed', `Drive kept the Hub template as ${made.value.mimeType} instead of converting it to a Google Doc; ${trashed.ok ? 'OxBell moved that file to the trash' : `delete that file (${made.value.id})`}.`);
  }
  // Recorded before its tabs are filled in: a later run finishes this copy instead of making another.
  const hub: SavedHub = { account, id: made.value.id, filled: false };
  const recorded = await save(store, hub);
  if (!recorded.ok) return recorded;
  return finish(google, gwscli, store, hub, 'created', replaced);
}

async function finish(google: Workspace, gwscli: Gwscli, store: HubStore, hub: SavedHub, state: 'created' | 'completed', replaced?: string): Promise<HubResult> {
  const filled = await fillTabs(google, gwscli, hub.id);
  if (!filled.ok) {
    return failure(filled.error.kind, `The OxBell Hub ${hubLink(hub.id)} is copied, but its tabs are not all filled in: ${filled.error.message}`,
      `${filled.error.hint} Then ${RERUN}: it finishes this Hub and makes no second one.`);
  }
  const recorded = await save(store, { ...hub, filled: true });
  return recorded.ok ? done(hub.id, state, replaced) : recorded;
}

async function save(store: HubStore, hub: SavedHub): Promise<{ ok: true } | HubFailure> {
  try {
    await store.write(hub);
    return { ok: true };
  } catch (error) {
    return failure('failed', `OxBell could not record the Hub ${hubLink(hub.id)} in ${store.path}: ${(error as Error).message}`,
      `Check that the OxBell home can be written, then ${RERUN}.`);
  }
}

interface Tab { id: string; title: string; parent?: string; content: unknown[] }

/** Flatten the native hierarchy without losing each child's parent. */
function tabsOf(document: Raw): Tab[] | undefined {
  const result: Tab[] = [];
  const visit = (tabs: unknown, parent?: string): boolean => {
    if (!Array.isArray(tabs)) return false;
    for (const tab of tabs) {
      if (!isRecord(tab) || !isRecord(tab.tabProperties) || typeof tab.tabProperties.tabId !== 'string'
        || !isRecord(tab.documentTab) || !isRecord(tab.documentTab.body) || !Array.isArray(tab.documentTab.body.content)) return false;
      const id = tab.tabProperties.tabId;
      if (result.some(existing => existing.id === id)) return false;
      result.push({ id, title: typeof tab.tabProperties.title === 'string' ? tab.tabProperties.title.trim() : '',
        parent, content: tab.documentTab.body.content });
      if (tab.childTabs !== undefined && !visit(tab.childTabs, id)) return false;
    }
    return true;
  };
  return visit(document.tabs) && result.length > 0 ? result : undefined;
}

const elementsOf = (block: unknown) => (isRecord(block) && isRecord(block.paragraph) ? items(block.paragraph.elements) : []);

/** Only a native empty paragraph is safe to fill; whitespace is user content. */
function isEmpty(tab: Tab): boolean {
  if (tab.content.filter(block => isRecord(block) && isRecord(block.paragraph)).length !== 1) return false;
  return tab.content.every(block => isRecord(block) && (block.sectionBreak !== undefined || (isRecord(block.paragraph)
    && !block.paragraph.bullet && !block.paragraph.positionedObjectIds
    && elementsOf(block).every(element => isRecord(element) && !element.suggestedInsertionIds
      && isRecord(element.textRun) && !element.textRun.suggestedInsertionIds
      && (element.textRun.content === '\n' || element.textRun.content === '')))));
}

function hasText(tab: Tab): boolean {
  const visit = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(visit);
    if (!isRecord(value)) return false;
    if (isRecord(value.textRun) && typeof value.textRun.content === 'string' && value.textRun.content.trim()) return true;
    return Object.values(value).some(visit);
  };
  return visit(tab.content);
}

/** Setup accepts the shared hierarchy and the already installed legacy Hub. */
export function hubIsReady(document: Raw): boolean {
  const tabs = tabsOf(document);
  if (!tabs) return false;
  const roots = (title: string) => tabs.filter(tab => !tab.parent && tab.title === title);
  if (['README', 'Projects', 'Global Rules'].every(title => roots(title).length === 1 && hasText(roots(title)[0]!))) return true;
  return HUB_LAYOUT.every(page => {
    const parent = page.parent ? roots(page.parent)[0]?.id : undefined;
    if (page.parent && !parent) return false;
    const matches = tabs.filter(tab => tab.title === page.title && tab.parent === parent);
    return matches.length === 1 && hasText(matches[0]!);
  });
}

/** A copied page may contain only template text and the selected owner's chip. */
function matchesPage(tab: Tab, page: HubPage, account: string): boolean {
  let text = '';
  for (const block of tab.content) {
    if (!isRecord(block)) return false;
    if (block.sectionBreak !== undefined) continue;
    if (!isRecord(block.paragraph) || block.paragraph.positionedObjectIds) return false;
    for (const element of elementsOf(block)) {
      if (!isRecord(element) || element.suggestedInsertionIds || element.suggestedDeletionIds) return false;
      if (isRecord(element.textRun) && typeof element.textRun.content === 'string') {
        if (element.textRun.suggestedInsertionIds || element.textRun.suggestedDeletionIds) return false;
        text += element.textRun.content;
      } else if (page.title === 'README' && isRecord(element.person) && isRecord(element.person.personProperties)
        && typeof element.person.personProperties.email === 'string'
        && element.person.personProperties.email.toLowerCase() === account.toLowerCase()) text += OWNER;
      else return false;
    }
  }
  return text === page.lines.map(line => line.text).join('\n') + '\n';
}

/** Find the exact placeholder paragraph, including when Docs splits text runs. */
function ownerIndex(tab: Tab): number | undefined {
  for (const block of tab.content) {
    const elements = elementsOf(block);
    const text = elements.map(element => isRecord(element) && isRecord(element.textRun) ? element.textRun.content : '').join('');
    if (text !== OWNER + '\n') continue;
    const first = elements[0];
    if (isRecord(first) && typeof first.startIndex === 'number') return first.startIndex;
  }
  return undefined;
}

/** Reads before each atomic write. A lost response is recovered from content;
 * requiredRevisionId prevents a stale or still-in-flight batch from replaying. */
async function fillTabs(google: Workspace, gwscli: Gwscli, documentId: string): Promise<GoogleResult<null>> {
  const read = async () => {
    const document = await google.docs.read(documentId);
    if (!document.ok) return document;
    const tabs = tabsOf(document.value);
    const revision = document.value.revisionId;
    return tabs && typeof revision === 'string' && revision
      ? { ok: true as const, value: { tabs, revision, document: document.value } }
      : fail('failed', 'The Hub read has no native tabs or document revision; no changes were made.');
  };
  const stopped = () => fail('failed', 'The unfinished Hub has unknown or edited content. It was kept unchanged; recover it before retrying setup.');
  const profile = await gwscli.call('people', 'get_user_profile');
  if (!profile.ok) return profile;
  const email = isRecord(profile.value) ? profile.value.emailAddress : undefined;
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || email.toLowerCase() !== gwscli.account?.toLowerCase()) {
    return fail('failed', 'Google did not confirm the selected owner account. The owner placeholder was not bound.');
  }
  // Add one hierarchy level at a time: native IDs for parents come from reads.
  let lastRevision: string | undefined;
  for (let step = 0; step <= HUB_LAYOUT.length + 1; step += 1) {
    const snapshot = await read();
    if (!snapshot.ok) return snapshot;
    const { tabs, revision, document } = snapshot.value;
    if (revision === lastRevision) return fail('failed', 'The last Hub update is unconfirmed. No write was repeated; read the document again before recovery.');
    lastRevision = revision;
    if (tabs.some(tab => tab.title === 'Global Rules') && hubIsReady(document)) return { ok: true, value: null };
    const first = tabs[0]!;
    const fresh = tabs.length === 1 && !first.parent && first.title !== 'README' && isEmpty(first);
    if (fresh) {
      const renamed = await google.docs.update(documentId, [{ updateDocumentTabProperties: {
        tabProperties: { tabId: first.id, title: 'README' }, fields: 'title',
      } }], revision);
      if (!renamed.ok) return renamed;
      continue;
    }
    for (const tab of tabs) {
      const page = HUB_LAYOUT.find(page => page.title === tab.title);
      const parent = page?.parent ? tabs.find(candidate => candidate.title === page.parent && !candidate.parent)?.id : undefined;
      if (!page || (page.parent && !parent) || tab.parent !== parent
        || tabs.filter(candidate => candidate.title === tab.title).length !== 1
        || (!isEmpty(tab) && !matchesPage(tab, page, email))) return stopped();
    }
    const additions: object[] = [];
    for (const page of HUB_LAYOUT) {
      if (tabs.some(tab => tab.title === page.title)) continue;
      const parentId = page.parent ? tabs.find(tab => tab.title === page.parent && !tab.parent)?.id : undefined;
      if (page.parent && !parentId) continue;
      additions.push({ addDocumentTab: { tabProperties: { title: page.title,
        index: HUB_LAYOUT.filter(sibling => sibling.parent === page.parent).indexOf(page),
        ...(parentId ? { parentTabId: parentId } : {}),
      } } });
    }
    if (additions.length) {
      const updated = await google.docs.update(documentId, additions, revision);
      if (!updated.ok) return updated;
      continue;
    }
    if (tabs.length !== HUB_LAYOUT.length) return stopped();
    const requests: object[] = [];
    for (const page of HUB_LAYOUT) {
      const target = tabs.find(tab => tab.title === page.title)!;
      const empty = isEmpty(target);
      if (empty) requests.push(...hubPageRequests(page.lines, target.id));
      if (page.title !== 'README') continue;
      let owner = ownerIndex(target);
      if (empty) {
        const index = page.lines.findIndex(line => line.text === OWNER);
        if (index < 0 || page.lines.filter(line => line.text === OWNER).length !== 1) return stopped();
        owner = 1 + page.lines.slice(0, index).reduce((length, line) => length + line.text.length + 1, 0);
      }
      if (owner !== undefined) requests.push(
        { deleteContentRange: { range: { startIndex: owner, endIndex: owner + OWNER.length, tabId: target.id } } },
        { insertPerson: { personProperties: { email }, location: { index: owner, tabId: target.id } } },
      );
    }
    if (!requests.length) return { ok: true, value: null };
    const updated = await google.docs.update(documentId, requests, revision);
    if (!updated.ok) return updated;
    // Verify the acknowledged content instead of declaring an empty/partial Doc ready.
  }
  return fail('failed', 'The Hub could not be completed from its current native tab structure. Rerun hub ensure to read its current state.');
}
