/**
 * The BellOx Hub: one Google Doc in the BellOx Drive folder, where the user
 * gives work by comment (hub/README.md). `bellox hub ensure`, which setup also
 * runs, copies the template into that folder once the folder is chosen, and
 * records the Hub's ID in the BellOx home, so later runs reuse it and never
 * copy the template again. Other commands read that record with readHub.
 * BellOx never changes, moves or replaces a Hub that exists; it makes a new
 * one only when the recorded Hub is deleted for good.
 *
 * Drive converts the README tab from Markdown, with its table and code block.
 * Docs requests then name that tab README, add the Projects and Global Rules
 * tabs with their text, and put the signed-in user into the list of who may
 * trigger agents, as a person mention.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fail, type GoogleErrorKind, type GoogleResult, type Gwscli } from './gwscli.js';
import { HUB_TABS } from './hubTemplate.js';
import { createWorkspace, quote, type Workspace } from './workspace.js';

export const HUB_TITLE = 'BellOx Hub';
export const DOCUMENT_MIME_TYPE = 'application/vnd.google-apps.document';
const OWNER = '{{OWNER}}';
const CODE_FONT = 'Roboto Mono';
const RERUN = 'run bellox hub ensure';

/** What BellOx keeps about the Hub, in google/hub.json in the BellOx home. */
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

/** A Google Doc named BellOx Hub directly inside the BellOx folder. */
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
const damagedHint = (store: HubStore) => `Fix or delete ${store.path}, then ${RERUN}: it finds the ${HUB_TITLE} Doc in the BellOx Drive folder again, and copies the template only when there is none.`;
const damagedMessage = (error: unknown) => `BellOx could not read its Hub record: ${(error as Error).message}`;

/** A Hub record BellOx cannot read. It is reported, never replaced. */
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
 * The Hub recorded in this BellOx home: its Google account, document ID and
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
 * Makes sure the BellOx folder `folderId` has its Hub: the recorded one, or
 * the one Doc named BellOx Hub in the folder, or else a new copy of the
 * template. Running it again changes nothing.
 */
export async function ensureHub(gwscli: Gwscli, folderId: string, store: HubStore): Promise<HubResult> {
  const account = gwscli.account;
  if (!account) return fail('no-account', 'No Google account is selected for BellOx, so nothing was run.');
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
      return failure('hub-in-trash', `The BellOx Hub ${hubLink(saved.id)} is in the trash of your Google Drive.`,
        `Restore it from the trash, then ${RERUN}. BellOx makes a new Hub only once the old one is deleted for good.`);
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
      `The BellOx Drive folder holds ${found.value.length} Google Docs named ${HUB_TITLE} (${found.value.map((file) => file.id).join(', ')}). BellOx uses exactly one and will not pick one for you.`,
      `Rename, move or delete all but one of them, then ${RERUN}.`);
  }
  const [only] = found.value;
  if (only) {
    const hub: SavedHub = { account, id: only.id, filled: true };
    const recorded = await save(store, hub);
    return recorded.ok ? done(hub.id, 'found', replaced) : recorded;
  }

  const made = await google.drive.createDocument(HUB_TITLE, folderId, HUB_TABS[0].markdown);
  if (!made.ok) return made;
  if (made.value.mimeType && made.value.mimeType !== DOCUMENT_MIME_TYPE) {
    const trashed = await google.drive.trash(made.value.id);
    return fail('failed', `Drive kept the Hub template as ${made.value.mimeType} instead of converting it to a Google Doc; ${trashed.ok ? 'BellOx moved that file to the trash' : `delete that file (${made.value.id})`}.`);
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
    return failure(filled.error.kind, `The BellOx Hub ${hubLink(hub.id)} is copied, but its tabs are not all filled in: ${filled.error.message}`,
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
    return failure('failed', `BellOx could not record the Hub ${hubLink(hub.id)} in ${store.path}: ${(error as Error).message}`,
      `Check that the BellOx home can be written, then ${RERUN}.`);
  }
}

interface Tab { id: string; title: string; content: unknown[] }

/** The document's top-level tabs, in order. */
function tabsOf(document: Raw): Tab[] | undefined {
  const tabs = items(document.tabs).map((tab): Tab | undefined => {
    if (!isRecord(tab) || !isRecord(tab.tabProperties) || typeof tab.tabProperties.tabId !== 'string') return undefined;
    const body = isRecord(tab.documentTab) && isRecord(tab.documentTab.body) ? tab.documentTab.body : {};
    const title = typeof tab.tabProperties.title === 'string' ? tab.tabProperties.title.trim() : '';
    return { id: tab.tabProperties.tabId, title, content: items(body.content) };
  });
  return tabs.length > 0 && tabs.every((tab) => tab !== undefined) ? (tabs as Tab[]) : undefined;
}

const elementsOf = (block: unknown) => (isRecord(block) && isRecord(block.paragraph) ? items(block.paragraph.elements) : []);

/** A tab without text: a new tab holds one empty paragraph. */
function isEmpty(tab: Tab): boolean {
  return tab.content.every((block) => isRecord(block) && (block.sectionBreak !== undefined || (isRecord(block.paragraph)
    && elementsOf(block).every((element) => isRecord(element) && isRecord(element.textRun)
      && !(typeof element.textRun.content === 'string' && element.textRun.content.trim())))));
}

/** The document index of `text` in a tab, when one text run holds it. */
function indexIn(tab: Tab, text: string): number | undefined {
  for (const block of tab.content) {
    for (const element of elementsOf(block)) {
      if (!isRecord(element) || !isRecord(element.textRun) || typeof element.textRun.content !== 'string') continue;
      const at = element.textRun.content.indexOf(text);
      if (at >= 0) return (typeof element.startIndex === 'number' ? element.startIndex : 0) + at;
    }
  }
  return undefined;
}

/** Fills in what the Hub's tabs still lack. It reads the Doc first, so a run that stopped part-way is finished. */
async function fillTabs(google: Workspace, gwscli: Gwscli, documentId: string): Promise<GoogleResult<null>> {
  const read = async (): Promise<GoogleResult<Tab[]>> => {
    const document = await google.docs.read(documentId);
    if (!document.ok) return document;
    const tabs = tabsOf(document.value);
    return tabs ? { ok: true, value: tabs } : fail('failed', 'gwscli docs read_doc returned the Hub without its tabs.');
  };
  const first = await read();
  if (!first.ok) return first;
  let tabs = first.value;
  const [readmeTab, ...laterTabs] = HUB_TABS;
  const readme = tabs.find((tab) => tab.title === readmeTab.title) ?? tabs[0];
  if (!readme) return fail('failed', 'gwscli docs read_doc returned the Hub without its tabs.');
  const requests: object[] = [];
  if (readme.title !== readmeTab.title) {
    requests.push({ updateDocumentTabProperties: { tabProperties: { tabId: readme.id, title: readmeTab.title }, fields: 'title' } });
  }
  laterTabs.forEach((tab, offset) => {
    if (!first.value.some((existing) => existing.title === tab.title)) requests.push({ addDocumentTab: { tabProperties: { title: tab.title, index: offset + 1 } } });
  });
  const owner = indexIn(readme, OWNER);
  if (owner !== undefined) {
    const profile = await gwscli.call('people', 'get_user_profile');
    if (!profile.ok) return profile;
    const { emailAddress, name }: Raw = isRecord(profile.value) ? profile.value : {};
    // The comment watcher reads the mention's name. Without a name the placeholder stays, and the watcher reads it as the owner.
    if (typeof emailAddress === 'string' && emailAddress && typeof name === 'string' && name.trim()) {
      requests.push(
        { deleteContentRange: { range: { startIndex: owner, endIndex: owner + OWNER.length, tabId: readme.id } } },
        // Docs resolves the display name; insertPerson accepts only the email.
        { insertPerson: { personProperties: { email: emailAddress }, location: { index: owner, tabId: readme.id } } },
      );
    }
  }
  if (requests.length > 0) {
    const updated = await google.docs.update(documentId, requests);
    if (!updated.ok) return updated;
    const again = await read();
    if (!again.ok) return again;
    tabs = again.value;
  }
  const content: object[] = [];
  for (const tab of laterTabs) {
    const target = tabs.find((existing) => existing.title === tab.title);
    if (!target) return fail('failed', `The Hub has no ${tab.title} tab after BellOx added it.`);
    if (isEmpty(target)) content.push(...markdownRequests(tab.markdown, target.id));
  }
  if (content.length > 0) {
    const updated = await google.docs.update(documentId, content);
    if (!updated.ok) return updated;
  }
  return { ok: true, value: null };
}

type Preset = 'BULLET_DISC_CIRCLE_SQUARE' | 'NUMBERED_DECIMAL_ALPHA_ROMAN';
type Span = { start: number; end: number; code: true } | { start: number; end: number; link: string };
export interface Paragraph { text: string; spans: Span[]; heading?: number; list?: Preset }

/**
 * The Markdown of the Hub's later tabs, one paragraph each: headings, text,
 * bulleted and numbered items, inline code and links. Anything else throws, so
 * a template these requests would get wrong fails hub.test.mjs before it ships.
 */
export function parseMarkdown(markdown: string): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length > 0) paragraphs.push(inline(lines.join(' ')));
    lines = [];
  };
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) {
      flush();
      continue;
    }
    if (/^\s/.test(line) || /^(```|~~~|\||>)/.test(line)) throw new Error(`The Hub cannot hold this Markdown line yet: ${line.trim()}`);
    const [, marks, title] = /^(#{1,6})\s+(.+)$/.exec(line) ?? [];
    const [, marker, item] = /^([-*+]|\d+[.)])\s+(.+)$/.exec(line) ?? [];
    if (marks && title) {
      flush();
      paragraphs.push({ ...inline(title), heading: marks.length });
    } else if (marker && item) {
      flush();
      paragraphs.push({ ...inline(item), list: /\d/.test(marker) ? 'NUMBERED_DECIMAL_ALPHA_ROMAN' : 'BULLET_DISC_CIRCLE_SQUARE' });
    } else {
      lines.push(line.trim());
    }
  }
  flush();
  return paragraphs;
}

function inline(source: string): Paragraph {
  const spans: Span[] = [];
  let text = '';
  let plain = '';
  let last = 0;
  for (const match of source.matchAll(/`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g)) {
    const before = source.slice(last, match.index);
    text += before;
    plain += before;
    const start = text.length;
    const [, code, label = '', url = ''] = match;
    text += code ?? label;
    spans.push(code !== undefined ? { start, end: text.length, code: true } : { start, end: text.length, link: url });
    last = (match.index ?? 0) + match[0].length;
  }
  text += source.slice(last);
  plain += source.slice(last);
  if (/`|\*\*|__/.test(plain)) throw new Error(`The Hub cannot hold this Markdown yet: ${source}`);
  return { text, spans };
}

/** Docs requests that write `markdown` into an empty tab. */
export function markdownRequests(markdown: string, tabId: string): object[] {
  const paragraphs = parseMarkdown(markdown);
  const range = (startIndex: number, endIndex: number) => ({ startIndex, endIndex, tabId });
  // The tab keeps its own last newline, so the text needs none at its end.
  const requests: object[] = [{ insertText: { text: paragraphs.map((paragraph) => paragraph.text).join('\n'), location: { index: 1, tabId } } }];
  const lists: { preset: Preset; start: number; end: number }[] = [];
  let at = 1;
  for (const paragraph of paragraphs) {
    const end = at + paragraph.text.length;
    if (paragraph.heading) {
      requests.push({ updateParagraphStyle: { range: range(at, end), paragraphStyle: { namedStyleType: `HEADING_${paragraph.heading}` }, fields: 'namedStyleType' } });
    }
    for (const span of paragraph.spans) {
      requests.push({
        updateTextStyle: 'code' in span
          ? { range: range(at + span.start, at + span.end), textStyle: { weightedFontFamily: { fontFamily: CODE_FONT } }, fields: 'weightedFontFamily' }
          : { range: range(at + span.start, at + span.end), textStyle: { link: { url: span.link } }, fields: 'link' },
      });
    }
    const previous = lists[lists.length - 1];
    if (paragraph.list && previous?.preset === paragraph.list && previous.end === at - 1) previous.end = end;
    else if (paragraph.list) lists.push({ preset: paragraph.list, start: at, end });
    at = end + 1;
  }
  for (const list of lists) requests.push({ createParagraphBullets: { range: range(list.start, list.end), bulletPreset: list.preset } });
  return requests;
}
