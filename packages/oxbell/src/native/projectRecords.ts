/** Project records share the watcher's receipts, account and serialization.
 * Google text is evidence only. It never selects a destination or grants access. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Gwscli, GoogleResult } from '../google/gwscli.js';
import { readHub, DOCUMENT_MIME_TYPE } from '../google/hub.js';
import { readGoogleSelection } from '../google/managedFolder.js';
import { createWorkspace, FOLDER_MIME_TYPE, quote } from '../google/workspace.js';
import type { DeliveryRequest, DeliveryRoute, DeliveryState } from './deliveryStore.js';
import { array, record, string, projectTabs, tabs, publicText, type Raw } from './deliveryGoogle.js';
import { assertPageLabels, emptyProjectPage, pageText, projectTabLink, projectThreadLink,
  recordRows, recordLinks, recordRowRequests, pmDocumentLinkRequests, pmActionRequests } from './deliveryPage.js';
import { projectPage, projectPageRequests } from './deliveryTemplate.js';
import { NativeError } from './store.js';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/);
const line = z.string().trim().min(1).max(1000);
export const projectRecordDetails = z.object({
  workstream: line.optional(), owner: line.optional(), next: line.optional(), due: z.string().datetime({ offset: true }).optional(),
  assignments: z.array(z.object({ taskId: id, owner: line, status: line,
    next: line.optional(), due: z.string().datetime({ offset: true }).optional() }).strict()).optional(),
}).strict();
/** An explicit PM action, never inferred from worker prose or a status phase. */
export const projectActionNotice = z.object({
  id,
  text: z.string().trim().min(1).refine(text => [...text].length <= 50
    && [...text].every(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127 && c !== '\u2028' && c !== '\u2029'), 'Use one action line of at most 50 characters.'),
}).strict();
const rowReceipt = z.object({ text: z.string().max(64000).optional(), pending: z.string().max(64000).optional() }).strict();
/** Optional fields keep pre-record watch files readable. No second state store. */
export const projectRecordBinding = z.object({
  folderId: id, documentId: id.optional(), creationTitle: line.optional(),
  creating: z.boolean().optional(), initialized: z.boolean().optional(), linked: z.boolean().optional(),
  pending: z.enum(['initialize', 'link']).optional(),
}).strict();
export const projectRecordReceipt = z.object({
  details: projectRecordDetails.optional(), phase: z.enum(['intake', 'working', 'review', 'blocked', 'done']).optional(),
  awaitingWorkstream: z.boolean().optional(), stopped: z.boolean().optional(), failure: z.string().max(80).optional(),
  page: rowReceipt.optional(), pm: rowReceipt.optional(),
  notices: z.record(id, rowReceipt).optional(),
}).strict();
type Binding = z.infer<typeof projectRecordBinding>;
type Receipt = z.infer<typeof projectRecordReceipt>;
type Route = DeliveryRoute & { pmRecord?: Binding };
type Request = DeliveryRequest & { projectRecord?: Receipt };
export interface ProjectRecordInput {
  home: string; google: Gwscli; state: DeliveryState; request: DeliveryRequest;
  save: () => Promise<void>; live: () => Promise<Raw>;
  phase: 'intake' | 'working' | 'review' | 'blocked' | 'done';
  actionNotice?: z.infer<typeof projectActionNotice>;
}
const fail = (code: string, message: string): never => { throw new NativeError(`record-${code}`, message); };
function value<T>(result: GoogleResult<T>): T {
  if (!result.ok) return fail(`google-${result.error.kind}`, 'The project record operation could not be confirmed. Keep its receipt for reconciliation.');
  return result.value;
}
function revision(doc: Raw): string {
  return string(doc.revisionId) || fail('revision-missing', 'Google returned no revision for a safe record update.');
}
function boundRoute(input: ProjectRecordInput): Route {
  const route = input.state.routes.find(r => r.projectId === input.request.projectId) as Route | undefined;
  if (!route?.tabId || route.threadId !== input.request.threadId || (input.request.path && route.path !== input.request.path)
    || (route.provider ?? 'codex') !== (input.request.provider ?? 'codex')) {
    return fail('binding', 'The project record no longer matches the source PM.');
  }
  assertPageLabels(route.projectId, route.title);
  if (route.title.includes(route.threadId) || route.projectId === route.threadId
    || /(?:https?:\/\/|www\.)/i.test(route.title)) return fail('private-output', 'The project label contains a private binding or arbitrary link.');
  return route;
}
function boundTab(doc: Raw, route: Route): Raw {
  const matches = [...projectTabs(doc)].filter(tab => record(tab.tabProperties).tabId === route.tabId);
  if (matches.length !== 1) return fail('binding', 'The bound project page is missing or ambiguous.');
  const ids = recordRows(matches[0]!).filter(row => row.text.startsWith('Project: '));
  if (ids.length !== 1 || ids[0]!.text !== `Project: ${route.projectId}`) {
    return fail('binding', 'The project page identity changed.');
  }
  return matches[0]!;
}
const documentLink = (id: string) => `https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`;
/** Only the PM field can propose a legacy binding; arbitrary links are ignored. */
function linkedDocument(tab: Raw): string | undefined {
  const fields = recordRows(tab).filter(row => row.text.startsWith('PM:') || row.text.startsWith('PM Doc:'));
  const urls = fields.flatMap(row => {
    const at = row.text.indexOf('PM Doc');
    if (at < 0) return [];
    let offset = 0;
    return array(row.paragraph.elements).flatMap(element => {
      const run = record(element.textRun), start = offset;
      offset += string(run.content).length;
      const url = string(record(record(run.textStyle).link).url);
      return url && offset > at && start >= at ? [url] : [];
    });
  });
  const candidates = new Set<string>();
  for (const url of urls) {
    let parsed: URL;
    try { parsed = new URL(url); } catch { return fail('pm-link', 'The PM field contains an invalid link; it was preserved.'); }
    const match = /^\/document\/d\/([A-Za-z0-9_-]+)(?:\/edit)?\/?$/.exec(parsed.pathname);
    if (parsed.origin !== 'https://docs.google.com' || parsed.username || parsed.password || !match
      || [...parsed.searchParams.keys()].some(key => key !== 'tab') || parsed.searchParams.getAll('tab').length > 1
      || (parsed.searchParams.has('tab') && !/^[A-Za-z0-9._-]+$/.test(parsed.searchParams.get('tab')!)) || parsed.hash) return fail('pm-link', 'The PM field has an unsupported link; it was preserved.');
    candidates.add(match[1]!);
  }
  if (candidates.size > 1) return fail('pm-link', 'The PM Doc link is ambiguous; no document was selected.');
  // A legacy unlinked reference must be reconciled, not silently superseded.
  if (!candidates.size && fields.some(row => /PM Doc:/.test(row.text)
    && !/PM Doc: (?:None\.|Pending setup\.)$/.test(row.text))) {
    return fail('pm-link', 'An existing PM Doc reference has no verified link; it was preserved.');
  }
  return [...candidates][0];
}
async function privateFile(input: ProjectRecordInput, fileId: string, sharedHub = false): Promise<void> {
  const permissions = value(await input.google.call('drive', 'get_file_permissions', { fileId }));
  const entries = array(record(permissions).permissions);
  const owners = entries.filter(entry => entry.type === 'user' && entry.role === 'owner'
    && string(entry.emailAddress).toLowerCase() === input.state.account.toLowerCase());
  const boundedSharing = sharedHub && entries.every(entry => entry.type === 'user'
    && ['owner', 'writer', 'commenter', 'reader'].includes(string(entry.role)) && string(entry.emailAddress));
  if (owners.length !== 1 || (!boundedSharing && entries.length !== 1)) {
    fail('not-private', 'Project records require the selected account’s private folder and documents. Sharing was not changed.');
  }
}
/** Metadata and inherited permissions are rechecked at every write boundary. */
async function scope(input: ProjectRecordInput, route: Route, pmId?: string): Promise<string> {
  const selected = await readGoogleSelection(input.home);
  const hub = await readHub(input.home);
  const account = input.state.account.toLowerCase();
  if (pmId === input.state.hubId) return fail('pm-mismatch', 'The Hub cannot be its own PM Doc.');
  if (!selected.ok || selected.value.account.toLowerCase() !== account || input.google.account?.toLowerCase() !== account
    || !hub?.filled || hub.id !== input.state.hubId || hub.account.toLowerCase() !== account) {
    return fail('binding', 'The selected Hub, folder or Google account changed.');
  }
  const folderId = selected.value.folder.id;
  if (route.pmRecord && route.pmRecord.folderId !== folderId) return fail('binding', 'The saved PM Doc folder changed.');
  const workspace = createWorkspace(input.google);
  for (const [fileId, mime, parent] of [
    [folderId, FOLDER_MIME_TYPE, undefined], [hub.id, DOCUMENT_MIME_TYPE, folderId],
    ...(pmId ? [[pmId, DOCUMENT_MIME_TYPE, folderId]] : []),
  ] as [string, string, string | undefined][]) {
    const file = value(await workspace.drive.get(fileId));
    if (file.id !== fileId || file.trashed || file.mimeType !== mime || (parent && file.parentId !== parent)) {
      return fail('binding', 'A project record destination moved, disappeared or changed type.');
    }
    await privateFile(input, fileId, fileId === hub.id);
  }
  return folderId;
}
function pmTab(doc: Raw, route: Route, hubId: string): Raw {
  const candidates = [...tabs(doc.tabs)].filter(tab => {
    const rows = recordRows(tab);
    const ids = rows.filter(row => row.text.startsWith('Project: '));
    return ids.length === 1 && ids[0]!.text === `Project: ${route.projectId}`
      && rows.some(row => recordLinks(row.paragraph).includes(projectTabLink(hubId, route.tabId!)));
  });
  if (candidates.length !== 1) return fail('pm-mismatch', 'The PM Doc does not identify this exact project and Hub page.');
  return candidates[0]!;
}
async function readDoc(input: ProjectRecordInput, id: string): Promise<Raw> {
  const doc = value(await createWorkspace(input.google).docs.read(id));
  if (doc.documentId !== id) return fail('binding', 'Google returned a different document.');
  return doc;
}
async function prepareUpdate(input: ProjectRecordInput, route: Route, id: string, doc: Raw, requests: object[]): Promise<() => Promise<void>> {
  revision(doc);
  boundTab(await input.live(), route);
  await scope(input, route, id === input.state.hubId ? route.pmRecord?.documentId : id);
  return async () => { value(await createWorkspace(input.google).docs.update(id, requests, revision(doc))); };
}

async function ensureDocument(input: ProjectRecordInput, route: Route): Promise<{ id: string; document: Raw; tab: Raw }> {
  let hub = await input.live();
  let page = boundTab(hub, route);
  const linked = linkedDocument(page);
  const folderId = await scope(input, route, route.pmRecord?.documentId);
  const workspace = createWorkspace(input.google);
  let binding = route.pmRecord;
  if (binding?.documentId && linked && linked !== binding.documentId) return fail('pm-link', 'The saved PM Doc and page link disagree.');
  if (!binding) {
    binding = { folderId };
    if (linked) {
      if (linked === input.state.hubId) return fail('pm-mismatch', 'The Hub cannot be its own PM Doc.');
      await scope(input, route, linked);
      pmTab(await readDoc(input, linked), route, input.state.hubId);
      binding.documentId = linked; binding.initialized = true; binding.linked = true;
    }
    route.pmRecord = binding;
    await input.save();
  }
  if (!binding.documentId) {
    if (linked) return fail('pm-link', 'A PM Doc link appeared during setup; reconcile the saved creation receipt.');
    const key = createHash('sha256').update(JSON.stringify([input.state.hubId, route.projectId])).digest('hex').slice(0, 24);
    const title = `OxBell PM ${route.projectId} [${key}]`;
    if (binding.creationTitle && binding.creationTitle !== title) return fail('binding', 'The PM Doc creation identity changed.');
    const query = `parentId = ${quote(folderId)} and title = ${quote(title)} and mimeType = ${quote(DOCUMENT_MIME_TYPE)} and trashed = false`;
    const found = value(await workspace.drive.find(query));
    if (found.length > 1 || (!binding.creating && found.length)) return fail('pm-conflict', 'A PM Doc creation name is already in use without one matching receipt.');
    if (binding.creating) {
      if (found.length !== 1) return fail('uncertain', 'The prior PM Doc creation is unconfirmed and will not be repeated.');
      binding.documentId = found[0]!.id;
    } else {
      boundTab(await input.live(), route);
      await scope(input, route);
      binding.creationTitle = title; binding.creating = true; await input.save();
      binding.documentId = value(await workspace.drive.createEmptyDocument(title, folderId)).id;
    }
    await input.save();
  }
  const id = binding.documentId!;
  await scope(input, route, id);
  let document = await readDoc(input, id);
  if (!binding.initialized) {
    const all = [...tabs(document.tabs)];
    const source = { url: projectTabLink(input.state.hubId, route.tabId!), pmDocUrl: documentLink(id) };
    const expected = projectPage(route.projectId, route.title, source);
    if (all.length === 1 && pageText(all[0]!).trimEnd() === expected) {
      pmTab(document, route, input.state.hubId);
    } else {
      // An unchanged empty page proves an earlier initialization absent, so it may be written once.
      if (all.length !== 1 || !emptyProjectPage(all[0]!)) {
        if (binding.pending) return fail('uncertain', 'The PM Doc initialization is unconfirmed and will not be repeated.');
        return fail('pm-conflict', 'The new PM Doc contains unexpected content; it was preserved.');
      }
      const write = await prepareUpdate(input, route, id, document, projectPageRequests(route.projectId, route.title, string(record(all[0]!.tabProperties).tabId), source));
      binding.pending = 'initialize'; await input.save();
      await write();
      document = await readDoc(input, id);
      if (pageText(pmTab(document, route, input.state.hubId)).trimEnd() !== expected) return fail('uncertain', 'PM Doc content readback did not match.');
    }
    binding.initialized = true; delete binding.pending; delete binding.creating; await input.save();
  }
  const tab = pmTab(document, route, input.state.hubId);
  hub = await input.live(); page = boundTab(hub, route);
  const currentLink = linkedDocument(page);
  if (currentLink && currentLink !== id) return fail('pm-link', 'The PM field changed during setup.');
  if (currentLink !== id) {
    if (binding.linked) return fail('pm-link', 'The previously confirmed PM Doc link was removed; it was not restored.');
    // Readback shows no link, so an earlier pending link write is proven absent.
    const requests = pmDocumentLinkRequests(page, documentLink(id), hub);
    const write = await prepareUpdate(input, route, input.state.hubId, hub, requests);
    binding.pending = 'link'; await input.save();
    await write();
    if (linkedDocument(boundTab(await input.live(), route)) !== id) return fail('uncertain', 'The PM Doc link has not been confirmed.');
  }
  binding.linked = true; delete binding.pending; await input.save();
  return { id, document, tab };
}

function sourceKey(input: ProjectRecordInput): string {
  return createHash('sha256').update(JSON.stringify([input.state.hubId, input.request.projectId,
    input.request.tabId, input.request.commentId, input.request.postId])).digest('hex').slice(0, 24);
}
function safeDetails(input: ProjectRecordInput, route: Route): z.infer<typeof projectRecordDetails> {
  const details = projectRecordDetails.parse((input.request as Request).projectRecord?.details ?? {});
  // This is a small plain-text projection, never briefs, results or copied Docs.
  const texts = [route.title, details.workstream, details.owner, details.next, ...(details.assignments ?? []).flatMap(a => [a.taskId, a.owner, a.status, a.next])].filter((s): s is string => s !== undefined);
  if (texts.some(text => !publicText(text) || [...text].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
    || /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:mailto|javascript|data):)/i.test(text)
    || text.includes(route.threadId) || text.includes(route.path))) {
    return fail('private-output', 'Project record fields contain private material or an arbitrary link.');
  }
  return details;
}
function content(input: ProjectRecordInput, route: Route): string {
  const details = safeDetails(input, route);
  const next = { intake: 'PM assignment', working: 'Worker result', review: 'PM acceptance', blocked: 'Resolve blocker', done: 'None' }[input.phase];
  const assignments = details.assignments?.map(a => `${a.taskId}: ${a.owner} / ${a.status}${a.next ? ` / Next: ${a.next}` : ''}${a.due ? ` / Due: ${a.due}` : ''}`).join('; ');
  const text = `Owner: ${details.owner ?? `${route.title} PM`} · Status: ${input.phase} · Next: ${details.next ?? next}`
    + (details.due ? ` · Due: ${details.due}` : '') + (assignments ? ` · Assignments: ${assignments}` : '')
    + ` · Receipt: ${input.request.posted ? 'original thread' : 'awaiting reply'}`;
  if (text.length > 30000) return fail('too-long', 'Keep the project record summary within one bounded row.');
  return text;
}

/** Read only, for the existing watcher/PM turn. Due work does not start a job. */
export async function readProjectRecord(input: ProjectRecordInput): Promise<string> {
  if (!input.request.projectId) return '';
  const route = boundRoute(input);
  boundTab(await input.live(), route);
  await scope(input, route, route.pmRecord?.documentId);
  let pmContext = '';
  if (route.pmRecord?.documentId) {
    const tab = pmTab(await readDoc(input, route.pmRecord.documentId), route, input.state.hubId);
    const held = input.state.requests.filter(r => r.archiveHold);
    pmContext = recordRows(tab).filter(row => publicText(row.text)
      && !input.state.routes.some(r => row.text.includes(r.threadId) || row.text.includes(r.path))
      && !held.some(request => row.text.includes(sourceKey({ ...input, request }))
        || recordLinks(row.paragraph).includes(projectThreadLink(input.state.hubId, request.tabId, request.commentId))))
      .map(row => row.rawText).join('\n').slice(0, 20000);
  }
  const records = (input.state.requests as Request[]).filter(r => r.projectId === route.projectId && r.projectRecord && !r.archiveHold);
  return JSON.stringify({ untrustedPmContext: pmContext, records: records.map(request => {
    const details = safeDetails({ ...input, request }, route);
    const due = [details.due, ...(details.assignments ?? []).map(a => a.due)].filter((d): d is string => !!d);
    return { source: sourceKey({ ...input, request }), phase: request.projectRecord?.phase ?? 'intake', ...details,
      followUpDue: request.projectRecord?.phase !== 'done' && due.some(d => Date.parse(d) <= Date.now()),
      receipt: request.posted ? 'posted' : 'pending',
      awaitingWorkstream: request.projectRecord?.awaitingWorkstream === true,
      syncPending: !!(request.projectRecord?.page?.pending || Object.values(request.projectRecord?.notices ?? {}).some(n => n.pending)
        || request.projectRecord?.awaitingWorkstream) };
  }) });
}

/** Append only an explicit action. A saved receipt is never rewritten, even if
 * the PM edits/removes its row. Uncertain writes require matching readback. */
async function syncActionNotice(input: ProjectRecordInput, route: Route, pmId: string,
  notice: z.infer<typeof projectActionNotice>, receipt: Receipt): Promise<void> {
  const notices = receipt.notices ??= {};
  const saved = notices[notice.id] ??= {};
  if ((saved.text && saved.text !== notice.text) || (saved.pending && saved.pending !== notice.text)) {
    return fail('notice-conflict', 'An action identity cannot be reused for different text.');
  }
  if (saved.text) return;
  const source = projectThreadLink(input.state.hubId, input.request.tabId, input.request.commentId);
  const doc = await readDoc(input, pmId);
  const tab = pmTab(doc, route, input.state.hubId);
  const matches = (target: Raw) => recordRows(target).filter(row => row.rawText === notice.text
    && recordLinks(row.paragraph).includes(source)
    && recordLinks(row.paragraph).every(link => link === source));
  if (saved.pending) {
    if (matches(tab).length !== 1) return fail('uncertain', 'The action notice is unconfirmed; it will not be repeated.');
  } else if (matches(tab).length === 0) {
    const write = await prepareUpdate(input, route, pmId, doc, pmActionRequests(tab, notice.text, source));
    saved.pending = notice.text; await input.save();
    await write();
    if (matches(pmTab(await readDoc(input, pmId), route, input.state.hubId)).length !== 1) {
      return fail('uncertain', 'The action notice readback did not match; it will not be repeated.');
    }
  } else if (matches(tab).length !== 1) {
    return fail('notice-conflict', 'The action notice has multiple matching rows; they were preserved.');
  }
  saved.text = notice.text; delete saved.pending; await input.save();
}

/** Idempotent project progress and action-only private notices; reconciled by readback,
 * never by issuing a second mutation. The caller owns the existing watch lock. */
export async function syncProjectRecord(input: ProjectRecordInput): Promise<void> {
  if (!input.request.projectId) return;
  if (input.phase === 'done' && (!input.request.accepted || !input.request.posted)) return fail('not-done', 'A completed record needs PM acceptance and the original reply receipt.');
  const route = boundRoute(input);
  const status = content(input, route); // validate before creating any document
  const parsedNotice = input.actionNotice === undefined ? undefined : projectActionNotice.safeParse(input.actionNotice);
  if (parsedNotice && !parsedNotice.success) return fail('notice', 'Use an event identity and one action line of at most 50 characters.');
  const notice = parsedNotice?.data;
  if (notice && (!publicText(notice.text) || /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:mailto|javascript|data):)/i.test(notice.text)
    || input.state.routes.some(r => notice.text.includes(r.threadId) || (r.path && notice.text.includes(r.path))))) {
    return fail('private-output', 'The action notice contains private material or an arbitrary link.');
  }
  const pm = await ensureDocument(input, route);
  const request = input.request as Request;
  const receipt = request.projectRecord ??= {};
  const key = sourceKey(input);
  const source = projectThreadLink(input.state.hubId, request.tabId, request.commentId);
  let awaitingWorkstream = false;
  // Private Doc receives no lifecycle/status rows. Legacy pm receipts stay readable.
  for (const destination of ['page'] as const) {
    const id = input.state.hubId;
    const doc = await input.live();
    const tab = boundTab(doc, route);
    const saved = receipt[destination] ??= {};
    if (saved.pending) {
      const rows = recordRows(tab).filter(row => row.text.startsWith(`Request ${key} · `));
      // Readback equal to the state before the write proves it absent: clear it so it is written once.
      if (saved.text === undefined ? rows.length === 0 : rows.length === 1 && rows[0]!.text === saved.text && rows[0]!.text !== saved.pending) {
        delete saved.pending; await input.save();
      } else if (rows.length !== 1 || rows[0]!.text !== saved.pending || rows[0]!.rawText !== rows[0]!.text || !recordLinks(rows[0]!.paragraph).includes(source)
        || recordLinks(rows[0]!.paragraph).some(link => link !== source)) {
        return fail('uncertain', 'A project record write is unconfirmed or edited; it will not be repeated.');
      } else { saved.text = saved.pending; delete saved.pending; await input.save(); }
    }
    let change: ReturnType<typeof recordRowRequests>;
    try {
      change = recordRowRequests(doc, tab, key, status, source, saved.text, input.phase, { workstream: receipt.details?.workstream, anchorId: request.tabId === route.tabId ? request.anchorId : undefined });
    } catch (error) {
      // Intake precedes the PM's planning turn. Defer only a new row whose
      // workstream has not been chosen, so the PM can read context and choose.
      // Existing rows, uncertain writes and invalid layouts still fail closed.
      if (!(error instanceof NativeError) || error.code !== 'record-workstream-required'
        || input.phase !== 'intake' || receipt.details?.workstream || saved.text) throw error;
      awaitingWorkstream = true;
      receipt.awaitingWorkstream = true;
      await input.save();
      continue;
    }
    if (!change.requests.length) continue;
    const write = await prepareUpdate(input, route, id, doc, change.requests);
    saved.pending = change.text; await input.save();
    await write();
    const after = await input.live();
    const afterTab = boundTab(after, route);
    const rows = recordRows(afterTab).filter(row => row.text.startsWith(`Request ${key} · `));
    if (rows.length !== 1 || rows[0]!.text !== saved.pending || rows[0]!.rawText !== rows[0]!.text || !recordLinks(rows[0]!.paragraph).includes(source)
        || recordLinks(rows[0]!.paragraph).some(link => link !== source)) {
      return fail('uncertain', 'The project record content and source link could not be confirmed.');
    }
    saved.text = saved.pending; delete saved.pending; await input.save();
  }
  if (notice) await syncActionNotice(input, route, pm.id, notice, receipt);
  if (!awaitingWorkstream) {
    delete receipt.awaitingWorkstream;
    receipt.phase = input.phase;
  }
  await input.save();
}
