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
export function recordRows(tab: Raw) {
  return pageBody(tab).filter(block => block.paragraph).map(block => ({
    start: block.startIndex as number, end: block.endIndex as number,
    text: array(record(block.paragraph).elements).map(element => string(record(element.textRun).content)).join('').trim(),
    rawText: array(record(block.paragraph).elements).map(element => string(record(element.textRun).content)).join('').replace(/\n$/, ''),
    style: string(record(record(block.paragraph).paragraphStyle).namedStyleType),
    paragraph: record(block.paragraph),
  }));
}
function validIndex(index: number): boolean { return Number.isInteger(index) && index >= 1; }
export function recordLinks(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(recordLinks);
  if (!value || typeof value !== 'object') return [];
  const object = record(value);
  const link = record(record(object.textStyle).link);
  return [...(typeof link.url === 'string' ? [link.url] : []), ...Object.values(object).flatMap(recordLinks)];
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
  const rows = recordRows(tab);
  const headings = rows.filter(row => row.text === 'Projects' && /^HEADING_[1-6]$/.test(row.style));
  // Legacy hubs have a page title and a separate list heading. New hubs use
  // the source layout's single Projects heading, at its original level.
  if (headings.length === 2 && headings[0]!.style === 'HEADING_1' && headings[1]!.style === 'HEADING_3') headings.shift();
  if (!tabId || headings.length !== 1) return fail('projects-layout-changed', 'The Projects list heading is missing or ambiguous.');
  const heading = headings[0]!;
  const next = rows.find(row => row.start > heading.start && /^HEADING_[1-6]$/.test(row.style)
    && Number(row.style.slice(-1)) <= Number(heading.style.slice(-1)));
  const members = rows.filter(row => row.start >= heading.end && (!next || row.start < next.start));
  if (members.some(row => recordLinks(row.paragraph).some(url => sameTabLink(url, hubId, project.tabId)))) return [];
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
  const rows = recordRows(tab);
  const section = rows.findIndex(row => row.text === 'Workstreams');
  const workstream = section >= 0 ? section : rows.findIndex(row => row.text === 'Workstream-1');
  // A workstream heading may itself be named Review; plain legacy labels
  // remain valid even when their paragraphs have no bullet/style metadata.
  const review = rows.findIndex((row, index) => index > workstream && row.text === 'Review' && !/^HEADING_/.test(row.style));
  if (workstream < 0 || review < 0) return fail('review-layout-changed', 'The project Review section is missing; existing edits were preserved.');
  const next = rows.findIndex((row, index) => index > review && ['In Flight', 'Completed', 'Not started'].includes(row.text));
  if (next < 0) return fail('review-layout-changed', 'The project Review section boundary is missing.');
  if (rows.slice(review + 1, next).some(row => recordLinks(row.paragraph).includes(sourceUrl))) return [];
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

/** Unknown anchor shapes protect the whole tab. Numeric ranges use UTF-16,
 * just as Docs indices do. Never delete commented or named user characters. */
function protectedRange(doc: Raw, tab: Raw, start: number, end: number): boolean {
  const tabId = string(record(tab.tabProperties).tabId);
  const overlaps = (value: unknown): boolean => {
    const ranges: Raw[] = [];
    const visit = (item: unknown) => {
      if (Array.isArray(item)) { item.forEach(visit); return; }
      if (!item || typeof item !== 'object') return;
      const raw = record(item);
      if (typeof raw.startIndex === 'number' && typeof raw.endIndex === 'number') ranges.push(raw);
      else Object.values(raw).forEach(visit);
    };
    visit(value);
    return !ranges.length || ranges.some(range => (!range.tabId || range.tabId === tabId)
      && Number(range.startIndex) < end && Number(range.endIndex) > start);
  };
  return [record(record(tab.documentTab).commentAnchors), record(record(tab.documentTab).namedRanges), record(doc.namedRanges)]
    .some(container => Object.values(container).some(overlaps));
}
function plainStyle(tabId: string, start: number, end: number): object[] {
  const range = { tabId, startIndex: start, endIndex: end };
  return [
    { updateParagraphStyle: { range, paragraphStyle: { namedStyleType: 'NORMAL_TEXT' }, fields: 'namedStyleType' } },
    { updateTextStyle: { range, textStyle: { bold: false, italic: false }, fields: 'link,bold,italic,foregroundColor,backgroundColor' } },
  ];
}

/** Keep the canonical PM/Project header contiguous, including on legacy pages.
 * An anchored placeholder stays verbatim and receives the confirmed link after it. */
export function pmDocumentLinkRequests(tab: Raw, url: string, doc: Raw = {}): object[] {
  const rows = recordRows(tab);
  const existing = rows.filter(row => row.text.startsWith('PM:') || row.text.startsWith('PM Doc:'));
  if (existing.some(row => recordLinks(row.paragraph).includes(url))) return [];
  const field = existing[existing.length - 1];
  const tabId = string(record(tab.tabProperties).tabId);
  const label = 'Open project record';
  if (field) {
    if (field.rawText !== field.text || array(field.paragraph.elements).some(element => !element.textRun)) {
      return fail('record-layout', 'The PM field contains content that needs owner reconciliation.');
    }
    const placeholder = /PM Doc: (?:None\.|Pending setup\.)$/.exec(field.text);
    const start = placeholder ? field.start + placeholder.index : field.start + field.text.length;
    const end = field.start + field.text.length;
    const replacing = placeholder && !protectedRange(doc, tab, start, end);
    const index = replacing ? start : end;
    if (!validIndex(index)) return fail('record-layout', 'The PM field has no safe insertion point.');
    const text = `${replacing ? '' : ' '}PM Doc: ${label}`;
    return [
      ...(replacing ? [{ deleteContentRange: { range: { tabId, startIndex: start, endIndex: end } } }] : []),
      { insertText: { location: { tabId, index }, text } },
      { updateTextStyle: { range: { tabId, startIndex: index, endIndex: index + text.length }, textStyle: {}, fields: 'link' } },
      { updateTextStyle: { range: { tabId, startIndex: index + text.length - label.length, endIndex: index + text.length }, textStyle: { link: { url } }, fields: 'link' } },
    ];
  }
  const index = rows.find(row => row.text.startsWith('Project: '))?.start;
  if (!index || !validIndex(index)) return fail('record-layout', 'The project header has no safe insertion point.');
  const text = `PM: assigned. PM Doc: ${label}\n`;
  const range = { tabId, startIndex: index, endIndex: index + text.length - 1 };
  return [
    { insertText: { location: { tabId, index }, text } },
    { deleteParagraphBullets: { range } },
    ...plainStyle(tabId, index, index + text.length - 1),
    { updateTextStyle: { range: { ...range, startIndex: index + text.length - 1 - label.length }, textStyle: { link: { url } }, fields: 'link' } },
  ];
}

/** The selected workstream comes from an explicit PM choice or the real source
 * anchor, never a guessed topic. Existing rows keep their original workstream. */
function recordGroup(tab: Raw, phase: string, existing?: number, selection?: { workstream?: string; anchorId?: string }) {
  const rows = recordRows(tab);
  const section = rows.findIndex(row => row.text === 'Workstreams' || row.text === 'Workstream-1');
  if (section < 0) return fail('record-layout', 'The workstream section is missing.');
  let members = rows.slice(section + 1);
  const headings = members.filter(row => row.style === 'HEADING_4');
  let position = existing;
  if (position === undefined && selection?.anchorId) {
    const starts: number[] = [];
    const visit = (value: unknown) => {
      if (Array.isArray(value)) { value.forEach(visit); return; }
      const raw = record(value);
      if (typeof raw.startIndex === 'number') starts.push(raw.startIndex);
      else Object.values(raw).filter(v => v && typeof v === 'object').forEach(visit);
    };
    visit(record(record(tab.documentTab).commentAnchors)[selection.anchorId]);
    if (starts.length === 1) position = starts[0];
  }
  let heading = position === undefined ? undefined : headings.filter(row => row.start <= position!).at(-1);
  if (existing === undefined && selection?.workstream) {
    const matches = headings.filter(row => row.text === selection.workstream);
    if (matches.length !== 1 || (heading && heading !== matches[0])) return fail('record-layout', 'The chosen workstream does not match one source workstream.');
    heading = matches[0];
  }
  if (heading) {
    const next = rows.find(row => row.start > heading!.start && /^HEADING_[1-4]$/.test(row.style));
    members = rows.filter(row => row.start > heading!.start && (!next || row.start < next.start));
  }
  const label = phase === 'done' ? 'Completed' : phase === 'intake' ? 'Not started' : 'In Flight';
  const matches = members.filter(row => row.text === label && !/^HEADING_/.test(row.style));
  if (!heading && !selection?.workstream && matches.length > 1) {
    return fail('record-workstream-required', 'Select one workstream after reading the project context.');
  }
  if (matches.length !== 1) return fail('record-layout', 'Select one unambiguous workstream before inserting its record.');
  return matches[0]!;
}
function insertRecord(tabId: string, index: number, text: string, prefix: string, source: string, paragraph: Raw): object[] {
  if (!validIndex(index)) return fail('record-layout', 'The workstream has no safe record insertion point.');
  const bullet = record(paragraph.bullet);
  const depth = Number.isInteger(bullet.nestingLevel) ? Number(bullet.nestingLevel) + 1 : undefined;
  if (depth !== undefined && (depth < 0 || depth > 8)) return fail('record-layout', 'The workstream list depth is invalid.');
  const inserted = `${depth === undefined ? '' : '\t'.repeat(depth)}${text}\n`;
  const range = { tabId, startIndex: index, endIndex: index + inserted.length };
  const requests: object[] = [{ insertText: { location: { tabId, index }, text: inserted } }];
  if (depth !== undefined) requests.push(
    { deleteParagraphBullets: { range } },
    { updateParagraphStyle: { range, paragraphStyle: {}, fields: 'indentStart,indentEnd,indentFirstLine' } },
    { createParagraphBullets: { range, bulletPreset: 'NUMBERED_DECIMAL_ALPHA_ROMAN' } },
  );
  requests.push(...plainStyle(tabId, index, index + text.length),
    { updateTextStyle: { range: { tabId, startIndex: index, endIndex: index + prefix.length - 3 }, textStyle: { link: { url: source } }, fields: 'link' } });
  return requests;
}

/** Exactly one row per source post. Human edits are never overwritten. Anchored
 * status text stays verbatim; corrections are appended on that same row. */
export function recordRowRequests(doc: Raw, tab: Raw, key: string, status: string, source: string,
  previous: string | undefined, phase: string, selection?: { workstream?: string; anchorId?: string }): { text: string; requests: object[] } {
  const prefix = `Request ${key} · `;
  const rows = recordRows(tab);
  const matching = rows.filter(row => row.text.startsWith(prefix));
  if (matching.length > 1) return fail('record-conflict', 'The source has more than one project record row.');
  const row = matching[0];
  const tabId = string(record(tab.tabProperties).tabId);
  let text = `${prefix}${status}`;
  if (row) {
    if (!previous || row.text !== previous || row.rawText !== row.text || !recordLinks(row.paragraph).includes(source)
      || recordLinks(row.paragraph).some(link => link !== source)
      || array(row.paragraph.elements).some(element => !element.textRun || element.suggestedInsertionIds
        || record(element.textRun).suggestedInsertionIds || record(element.textRun).suggestedDeletionIds)) {
      return fail('record-edited', 'The project record was edited outside its receipt; the edit was preserved.');
    }
    if (row.text === text || row.text.endsWith(` | Update: ${status}`)) return { text: row.text, requests: [] };
    const start = row.start + prefix.length, end = row.start + row.text.length;
    if (!validIndex(start) || !validIndex(end) || end >= row.end) return fail('record-layout', 'The record row has no safe text range.');
    const group = recordGroup(tab, phase, row.start);
    const lastGroup = rows.filter(candidate => candidate.start < row.start && ['Review', 'In Flight', 'Completed', 'Not started'].includes(candidate.text)).at(-1);
    // An unanchored managed row follows its status group. Anchored rows stay
    // where the user commented, showing the current status on that same row.
    if (lastGroup?.start !== group.start && !protectedRange(doc, tab, row.start, row.end)) {
      const index = group.end > row.start ? group.end - (row.end - row.start) : group.end;
      return { text, requests: [
        { deleteContentRange: { range: { tabId, startIndex: row.start, endIndex: row.end } } },
        ...insertRecord(tabId, index, text, prefix, source, group.paragraph),
      ] };
    }
    if (protectedRange(doc, tab, start, end)) {
      const suffix = ` | Update: ${status}`;
      text = row.text + suffix;
      if (text.length > 64000) return fail('record-anchored', 'The anchored record needs owner reconciliation before another update.');
      return { text, requests: [
        { insertText: { location: { tabId, index: end }, text: suffix } },
        ...plainStyle(tabId, end, end + suffix.length),
      ] };
    }
    return { text, requests: [
      { deleteContentRange: { range: { tabId, startIndex: start, endIndex: end } } },
      { insertText: { location: { tabId, index: start }, text: status } },
      ...plainStyle(tabId, start, start + status.length),
    ] };
  }
  if (previous) return fail('record-missing', 'The saved project record row was removed; it was not recreated.');
  const group = recordGroup(tab, phase, undefined, selection);
  return { text, requests: insertRecord(tabId, group.end, text, prefix, source, group.paragraph) };
}

/** Private PM actions are short linked lines, never lifecycle mirrors. Insert
 * without deleting human text, placeholders, comment anchors or named ranges. */
export function pmActionRequests(tab: Raw, text: string, source: string): object[] {
  if (!text.trim() || text !== text.trim() || [...text].length > 50 || [...text].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 || c === '\u2028' || c === '\u2029')) {
    return fail('record-notice', 'Use one action line of at most 50 characters.');
  }
  const rows = recordRows(tab);
  const headings = rows.filter(row => row.text === 'PM actions');
  if (headings.length > 1 || (headings[0] && headings[0].style !== 'HEADING_3')) {
    return fail('record-layout', 'The PM actions heading is ambiguous; it was preserved.');
  }
  const tabId = string(record(tab.tabProperties).tabId);
  // Older private Docs get a small dedicated section before Workstreams.
  const index = headings[0]?.end ?? rows.find(row => row.text === 'Workstreams' || row.text === 'Workstream-1')?.start;
  if (!tabId || index === undefined || !validIndex(index)) return fail('record-layout', 'The private Doc has no safe action insertion point.');
  const heading = headings.length ? '' : 'PM actions\n';
  const start = index + heading.length;
  const range = { tabId, startIndex: index, endIndex: start + text.length };
  return [
    { insertText: { location: { tabId, index }, text: `${heading}${text}\n` } },
    { deleteParagraphBullets: { range } },
    ...plainStyle(tabId, index, start + text.length),
    ...(heading ? [{ updateParagraphStyle: { range: { tabId, startIndex: index, endIndex: start - 1 },
      paragraphStyle: { namedStyleType: 'HEADING_3' }, fields: 'namedStyleType' } }] : []),
    { updateTextStyle: { range: { tabId, startIndex: start, endIndex: start + text.length },
      textStyle: { link: { url: source } }, fields: 'link' } },
  ];
}
