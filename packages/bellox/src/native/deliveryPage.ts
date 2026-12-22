import { array, projectsTabs, publicText, record, string, type Raw } from './deliveryGoogle.js';
import { NativeError } from './store.js';

const fail = (code: string, message: string): never => { throw new NativeError(code, message); };
export const projectTabLink = (hubId: string, tabId: string) =>
  `https://docs.google.com/document/d/${encodeURIComponent(hubId)}/edit?tab=${encodeURIComponent(tabId)}`;
export const projectThreadLink = (hubId: string, tabId: string, commentId: string) =>
  `${projectTabLink(hubId, tabId)}&disco=${encodeURIComponent(commentId)}`;

export function assertPageLabels(projectId: string, title: string): void {
  if (![projectId, title].every(text => text.trim() && publicText(text) && [...text].every(character => {
    const code = character.charCodeAt(0);
    return code > 0x1f && code !== 0x7f;
  }))) {
    fail('private-output', 'The project page labels contain private material or invalid text.');
  }
}
export const pageBody = (tab: Raw) => array(record(record(tab.documentTab).body).content);
export const pageText = (tab: Raw) => pageBody(tab).flatMap(block => array(record(block.paragraph).elements))
  .map(element => string(record(element.textRun).content)).join('');
export function emptyProjectPage(tab: Raw): boolean {
  return !pageText(tab).trim() && !Object.keys(record(record(tab.documentTab).commentAnchors)).length
    && pageBody(tab).every(block => !block.table && !block.tableOfContents
      && array(record(block.paragraph).elements).every(element => element.textRun && !string(record(element.textRun).content).trim()));
}
function paragraphs(tab: Raw) {
  return pageBody(tab).filter(block => block.paragraph).map(block => ({
    start: block.startIndex as number, end: block.endIndex as number,
    text: array(record(block.paragraph).elements).map(element => string(record(element.textRun).content)).join('').trim(),
    style: string(record(record(block.paragraph).paragraphStyle).namedStyleType),
    paragraph: record(block.paragraph),
  }));
}
function validIndex(index: number): boolean { return Number.isInteger(index) && index >= 1; }
function links(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(links);
  if (!value || typeof value !== 'object') return [];
  const object = record(value);
  const link = record(record(object.textStyle).link);
  return [...(typeof link.url === 'string' ? [link.url] : []), ...Object.values(object).flatMap(links)];
}
function sameTabLink(url: string, hubId: string, tabId: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.origin === 'https://docs.google.com' && parsed.pathname === `/document/d/${encodeURIComponent(hubId)}/edit`
      && parsed.searchParams.get('tab') === tabId;
  } catch { return false; }
}

/** Append one linked row within the template's Projects section. Never replace
 * a user's row; the actual assigned tab link is the durable retry receipt. */
export function projectsOverviewRequests(doc: Raw, hubId: string, project: { tabId: string; title: string }): object[] {
  const shared = projectsTabs(doc);
  if (shared.length !== 1) return fail('projects-conflict', 'The Hub must have one Projects tab.');
  const tab = shared[0]!;
  const tabId = string(record(tab.tabProperties).tabId);
  const rows = paragraphs(tab);
  const headings = rows.filter(row => row.text === 'Projects' && /^HEADING_[1-6]$/.test(row.style));
  // Legacy hubs have a page title and a separate list heading. New hubs use
  // the source layout's single Projects heading, at its original level.
  if (headings.length === 2 && headings[0]!.style === 'HEADING_1' && headings[1]!.style === 'HEADING_3') headings.shift();
  if (!tabId || headings.length !== 1) return fail('projects-layout-changed', 'The Projects list heading is missing or ambiguous.');
  const heading = headings[0]!;
  const next = rows.find(row => row.start > heading.start && /^HEADING_[1-6]$/.test(row.style)
    && Number(row.style.slice(-1)) <= Number(heading.style.slice(-1)));
  const members = rows.filter(row => row.start >= heading.end && (!next || row.start < next.start));
  if (members.some(row => links(row.paragraph).some(url => sameTabLink(url, hubId, project.tabId)))) return [];
  if (members.some(row => row.text === project.title || row.text.startsWith(`${project.title} —`))) {
    return fail('projects-conflict', 'An existing project row has no matching project page link; it was preserved.');
  }
  if (!validIndex(heading.end)) return fail('projects-layout-changed', 'The Projects heading has no safe insertion position.');
  const index = heading.end;
  const text = `${project.title} — PM assigned · Open project page for tasks and updates.\n`;
  const range = { tabId, startIndex: index, endIndex: index + text.length - 1 };
  const requests: object[] = [];
  // Only remove the untouched empty-list placeholder when the tab has no
  // comment anchors at all. An anchored placeholder belongs to its thread.
  const nonempty = members.filter(row => row.text);
  if (nonempty.length === 1 && nonempty[0]!.text === 'None.'
    && !Object.keys(record(record(tab.documentTab).commentAnchors)).length
    && !Object.keys(record(record(tab.documentTab).namedRanges)).length
    && !Object.keys(record(doc.namedRanges)).length
    && array(nonempty[0]!.paragraph.elements).every(element => element.textRun
      && !record(record(element.textRun).textStyle).link)) {
    const placeholder = nonempty[0]!;
    if (validIndex(placeholder.start) && validIndex(placeholder.end) && next && placeholder.end <= next.start) {
      requests.push({ deleteContentRange: { range: { tabId, startIndex: placeholder.start, endIndex: placeholder.end } } });
    }
  }
  requests.push(
    { insertText: { location: { tabId, index }, text } },
    { updateParagraphStyle: { range, paragraphStyle: { namedStyleType: 'NORMAL_TEXT', indentStart: { magnitude: 0, unit: 'PT' }, indentEnd: { magnitude: 0, unit: 'PT' }, indentFirstLine: { magnitude: 0, unit: 'PT' } }, fields: 'namedStyleType,indentStart,indentEnd,indentFirstLine' } },
    { createParagraphBullets: { range, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE' } },
    { updateTextStyle: { range, textStyle: {}, fields: 'link' } },
    { updateTextStyle: { range: { ...range, endIndex: index + project.title.length }, textStyle: { link: { url: projectTabLink(hubId, project.tabId) } }, fields: 'link' } },
  );
  return requests;
}

/** Legacy pages receive only a static pointer. No result text, completion claim,
 * comment reply, or replacement of an existing Review entry is generated. */
export function projectReviewRequests(tab: Raw, sourceUrl: string): object[] {
  const rows = paragraphs(tab);
  const section = rows.findIndex(row => row.text === 'Workstreams');
  const workstream = section >= 0 ? section : rows.findIndex(row => row.text === 'Workstream-1');
  // A workstream heading may itself be named Review; plain legacy labels
  // remain valid even when their paragraphs have no bullet/style metadata.
  const review = rows.findIndex((row, index) => index > workstream && row.text === 'Review' && !/^HEADING_/.test(row.style));
  if (workstream < 0 || review < 0) return fail('review-layout-changed', 'The project Review section is missing; existing edits were preserved.');
  const next = rows.findIndex((row, index) => index > review && ['In Flight', 'Completed', 'Not started'].includes(row.text));
  if (next < 0) return fail('review-layout-changed', 'The project Review section boundary is missing.');
  if (rows.slice(review + 1, next).some(row => links(row.paragraph).includes(sourceUrl))) return [];
  const index = rows[review]!.end;
  if (!validIndex(index)) return fail('review-layout-changed', 'The project Review section has no safe insertion position.');
  const tabId = string(record(tab.tabProperties).tabId);
  const text = 'Responses and results: original thread.\n';
  const range = { tabId, startIndex: index, endIndex: index + text.length - 1 };
  return [
    { insertText: { location: { tabId, index }, text } },
    { updateParagraphStyle: { range, paragraphStyle: { namedStyleType: 'NORMAL_TEXT' }, fields: 'namedStyleType' } },
    { updateTextStyle: { range, textStyle: {}, fields: 'link' } },
    { updateTextStyle: { range: { ...range, startIndex: index + text.indexOf('original thread'), endIndex: index + text.indexOf('original thread') + 'original thread'.length }, textStyle: { link: { url: sourceUrl } }, fields: 'link' } },
  ];
}
