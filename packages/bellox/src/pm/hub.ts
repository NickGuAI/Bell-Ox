import { randomUUID } from 'node:crypto';
import { createGwscli, type Gwscli } from '../google/gwscli.js';
import { createWorkspace } from '../google/workspace.js';

/** The Hub record owner supplies these fields; this module does not read a second registry. */
export interface ProjectManagerHub {
  documentId: string;
  account: string;
}

export interface ProjectManagerTabOptions {
  hub: ProjectManagerHub;
  projectId: string;
  projectName: string;
  sessionId: string;
  /** Persist this before creation to reuse the same tab after an interrupted command. */
  tabId?: string;
}

export interface ProjectManagerTab {
  tabId: string;
  tabUrl: string;
}

type Raw = Record<string, unknown>;
const record = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);

function titleFor(name: string): string {
  const title = name.replace(/[\r\n,]+/g, ' ').trim();
  if (!title) throw new Error('The Project needs a name for its Hub tab.');
  return title;
}

function headerFor(name: string, sessionId: string): string {
  if (!/^[\w-]+$/.test(sessionId)) throw new Error('Invalid project-manager session ID.');
  // This is the routing line read by hub/scripts/watch_comments.py (PM_LINE).
  return `PM: ${titleFor(name)}, session ${sessionId}.`;
}

function findTab(tabs: unknown, tabId: string): Raw | undefined {
  if (!Array.isArray(tabs)) return undefined;
  for (const tab of tabs) {
    if (!record(tab)) continue;
    if (record(tab.tabProperties) && tab.tabProperties.tabId === tabId) return tab;
    const child = findTab(tab.childTabs, tabId);
    if (child) return child;
  }
  return undefined;
}

function firstLine(tab: Raw): string {
  const content = record(tab.documentTab) && record(tab.documentTab.body) ? tab.documentTab.body.content : undefined;
  if (!Array.isArray(content)) return '';
  for (const block of content) {
    if (!record(block) || !record(block.paragraph) || !Array.isArray(block.paragraph.elements)) continue;
    const text = block.paragraph.elements.map((element: unknown) => record(element) && record(element.textRun)
      && typeof element.textRun.content === 'string' ? element.textRun.content : '').join('').trim();
    if (text) return text;
  }
  return '';
}

async function readDocument(gwscli: Gwscli, documentId: string): Promise<Raw> {
  const result = await createWorkspace(gwscli).docs.read(documentId);
  if (!result.ok) throw new Error(`${result.error.message} ${result.error.hint}`);
  return result.value;
}

async function update(gwscli: Gwscli, documentId: string, requests: Raw[], revisionId?: string): Promise<void> {
  // gwscli docs update_doc --help: repeated --requests, one JSON object each.
  // https://developers.google.com/workspace/docs/api/reference/mcp/tools_list/update_doc
  const result = await gwscli.call('docs', 'update_doc', {
    documentId,
    requests: requests.map((request) => JSON.stringify(request)),
    ...(revisionId ? { writeControl: JSON.stringify({ requiredRevisionId: revisionId }) } : {}),
  });
  if (!result.ok) throw new Error(`${result.error.message} ${result.error.hint}`);
  // update_doc can include per-request errors in its opaque replies. Read-back
  // below is the success check, rather than trusting the process exit alone.
}

/** Create a tab and routing header atomically, then verify what the watcher will read. */
export async function createProjectManagerTab(
  options: ProjectManagerTabOptions,
  dependencies: { gwscli?: Gwscli } = {},
): Promise<ProjectManagerTab> {
  const { hub, projectId, projectName, sessionId } = options;
  const tabId = options.tabId ?? `t.pm_${randomUUID().replace(/-/g, '')}`;
  if (!/^[A-Za-z0-9_.-]+$/.test(tabId)) throw new Error('Invalid project-manager Hub tab ID.');
  const header = headerFor(projectName, sessionId);
  const gwscli = dependencies.gwscli ?? createGwscli({ account: hub.account });
  const before = await readDocument(gwscli, hub.documentId);
  const existing = findTab(before.tabs, tabId);
  if (existing) {
    if (firstLine(existing) !== header) throw new Error(`Hub tab ${tabId} belongs to a different session; it was not changed.`);
  } else {
    await update(gwscli, hub.documentId, [
      { addDocumentTab: { tabProperties: { tabId, title: titleFor(projectName) } } },
      { insertText: { location: { tabId, index: 1 }, text: `${header}\nProject: ${projectId}\n\nAdd a comment here to give this project manager a task.\n` } },
    ]);
    const after = await readDocument(gwscli, hub.documentId);
    const added = findTab(after.tabs, tabId);
    if (!added || firstLine(added) !== header) {
      throw new Error(`The project-manager Hub tab ${tabId} could not be verified. Keep the saved PM record and retry the command.`);
    }
  }
  return { tabId, tabUrl: `https://docs.google.com/document/d/${encodeURIComponent(hub.documentId)}/edit?tab=${encodeURIComponent(tabId)}` };
}

/** Keep the tab and its discussion, but remove its active PM routing line. */
export async function archiveProjectManagerTab(
  options: ProjectManagerTabOptions & { tabId: string },
  dependencies: { gwscli?: Gwscli } = {},
): Promise<void> {
  const { hub, tabId, projectName, sessionId } = options;
  const header = headerFor(projectName, sessionId);
  const archived = `Archived ${header}`;
  const gwscli = dependencies.gwscli ?? createGwscli({ account: hub.account });
  const before = await readDocument(gwscli, hub.documentId);
  const tab = findTab(before.tabs, tabId);
  if (!tab || firstLine(tab) === archived) return;
  if (firstLine(tab) !== header) throw new Error(`Hub tab ${tabId} no longer names this session; it was not changed.`);
  // Inserting a prefix preserves every existing character, including comment
  // anchors. A revision guard avoids prepending to a concurrently moved header.
  if (typeof before.revisionId !== 'string' || !before.revisionId) {
    throw new Error('The Hub revision is missing; its PM tab was not changed.');
  }
  await update(gwscli, hub.documentId, [
    { insertText: { location: { tabId, index: 1 }, text: 'Archived ' } },
    { updateDocumentTabProperties: { tabProperties: { tabId, title: `Archived: ${titleFor(projectName)}` }, fields: 'title' } },
  ], before.revisionId);
  const after = await readDocument(gwscli, hub.documentId);
  const changed = findTab(after.tabs, tabId);
  if (!changed || firstLine(changed) !== archived) throw new Error(`Archiving Hub tab ${tabId} could not be verified.`);
}
