import { HUB_LAYOUT, type HubLine } from '../google/hubTemplate.js';
import { hubPageRequests } from '../google/hubRender.js';
import { NativeError } from './store.js';

/** Runtime values only; the shipped template owns all layout and styling. */
export interface ProjectPageSource { url: string; pmDocUrl?: string }
const invalid = (): never => { throw new NativeError('template-missing', 'The shipped project template is missing its runtime fields.'); };

/** Keep source formatting across a runtime text substitution, in UTF-16 units. */
function replace(line: HubLine, start: number, end: number, text: string): HubLine {
  const delta = text.length - (end - start);
  const spans = line.spans?.map(span => ({ ...span,
    start: span.start <= start ? span.start : span.start >= end ? span.start + delta : start,
    end: span.end <= start ? span.end : span.end >= end ? span.end + delta : start + text.length,
  })).filter(span => span.end > span.start);
  return { ...line, text: line.text.slice(0, start) + text + line.text.slice(end), ...(spans ? { spans } : {}) };
}
function linked(line: HubLine, text: string, label: string, url: string): HubLine {
  const changed = replace(line, 0, line.text.length, text);
  return { ...changed, spans: [...(changed.spans ?? []), {
    start: text.indexOf(label), end: text.indexOf(label) + label.length, textStyle: { link: { url } },
  }] };
}

function lines(projectId: string, title: string, source?: ProjectPageSource): HubLine[] {
  const template = HUB_LAYOUT.find(page => page.title === 'template');
  if (!template) return invalid();
  // Authoring directions belong to the reusable template, never to a real
  // project's empty fields. Substitute whole paragraphs to keep their styles
  // and list depths while avoiding fragments of the template's instructions.
  const rows = template.lines.map(line => {
    if (line.text === '<Workstream name>') return replace(line, 0, line.text.length, title);
    if (/^<.*>$/.test(line.text)) return replace(line, 0, line.text.length, 'None.');
    return { ...line };
  });
  const pm = rows.findIndex(line => line.text.startsWith('PM:'));
  if (pm < 0) return invalid();
  const pmLine = rows[pm]!;
  // A link is supplied only after the controller confirms the actual private Doc.
  rows[pm] = source?.pmDocUrl
    ? linked(pmLine, `PM: ${title} PM. PM Doc`, 'PM Doc', source.pmDocUrl)
    : replace(pmLine, 0, pmLine.text.length, `PM: ${title} PM. PM Doc: Pending setup.`);
  // Public project ID is the existing recovery label, never a native thread ID.
  // Keep it beside the source's PM field, without another page definition.
  if (rows[pm + 1]?.text.startsWith('Project:')) {
    const receipt = rows[pm + 1]!;
    rows[pm + 1] = replace(receipt, 0, receipt.text.length, `Project: ${projectId}`);
  } else rows.splice(pm + 1, 0, { text: `Project: ${projectId}`,
    paragraphStyle: pmLine.paragraphStyle, textStyle: pmLine.textStyle });
  if (source) {
    for (const [field, text, label] of [
      ['context', 'Original thread', 'Original thread'],
      ['Review', 'Responses and results: original thread.', 'original thread'],
    ] as const) {
      const at = rows.findIndex(line => line.bulletPreset && line.text.trim() === field);
      const parent = rows[at], child = rows[at + 1];
      if (at < 0 || !parent || !child || child.depth === undefined || child.depth <= (parent.depth ?? -1)) return invalid();
      rows[at + 1] = linked(child, text, label, source.url);
    }
  }
  return rows;
}

/** Text after Docs has consumed the list indentation tabs. */
export function projectPage(projectId: string, title: string, source?: ProjectPageSource): string {
  return lines(projectId, title, source).map(line => line.text).join('\n').trimEnd();
}
export function projectPageRequests(projectId: string, title: string, tabId: string, source?: ProjectPageSource): object[] {
  return hubPageRequests(lines(projectId, title, source), tabId);
}
