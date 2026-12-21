/** Native project pages follow hub/template/4-project-page.md.
 * Only presentation labels and Google links belong here, never native bindings. */
export interface ProjectPageSource { url: string }
interface Line { text: string; heading?: string; depth?: number; link?: string; label?: string }

function lines(projectId: string, title: string, source?: ProjectPageSource): Line[] {
  return [
    { text: `PM: ${title} PM.` }, { text: `Project: ${projectId}` }, { text: '' },
    { text: 'Project Level Rules', heading: 'HEADING_3' },
    { text: "Follow the Hub's Global Rules.", depth: 0 }, { text: '' },
    { text: 'Inbox', heading: 'HEADING_3' }, { text: 'None.', depth: 0 }, { text: '' },
    { text: 'Message to post', heading: 'HEADING_3' }, { text: 'None.', depth: 0 }, { text: '' },
    { text: 'Workstreams', heading: 'HEADING_3' }, { text: '' },
    { text: 'Workstream-1', heading: 'HEADING_4' },
    { text: 'outcome', depth: 0 }, { text: "Define the project's outcome with the PM.", depth: 1 },
    { text: 'context', depth: 0 },
    { text: source ? 'Original thread' : 'The originating Projects comment.', depth: 1, link: source?.url, label: 'Original thread' },
    { text: 'todos', depth: 0 }, { text: 'None.', depth: 1 },
    { text: 'work-items', depth: 0 },
    { text: 'Review', depth: 1 },
    { text: source ? 'Responses and results: original thread.' : 'None.', depth: 2, link: source?.url, label: 'original thread' },
    { text: 'In Flight', depth: 1 }, { text: 'None.', depth: 2 },
    { text: 'Completed', depth: 1 }, { text: 'None.', depth: 2 },
    { text: 'Not started', depth: 1 }, { text: "Add a comment here to give this project's PM a task.", depth: 2 },
  ];
}

/** Text after Docs has consumed the list indentation tabs. */
export function projectPage(projectId: string, title: string, source?: ProjectPageSource): string {
  return lines(projectId, title, source).map(line => line.text).join('\n');
}
export function projectPageRequests(projectId: string, title: string, tabId: string, source?: ProjectPageSource): object[] {
  const rows = lines(projectId, title, source);
  const text = rows.map(line => '\t'.repeat(line.depth ?? 0) + line.text).join('\n');
  const range = (startIndex: number, endIndex: number) => ({ tabId, startIndex, endIndex });
  const requests: object[] = [{ insertText: { location: { tabId, index: 1 }, text } }];
  const lists: { start: number; end: number; numbered: boolean }[] = [];
  let index = 1;
  let numbered = false;
  for (const line of rows) {
    if (line.text === 'Workstream-1') numbered = true;
    const start = index + (line.depth ?? 0);
    const end = start + line.text.length;
    if (line.heading) requests.push({ updateParagraphStyle: { range: range(start, end), paragraphStyle: { namedStyleType: line.heading }, fields: 'namedStyleType' } });
    if (line.link && line.label) {
      const at = start + line.text.indexOf(line.label);
      requests.push({ updateTextStyle: { range: range(at, at + line.label.length), textStyle: { link: { url: line.link } }, fields: 'link' } });
    }
    if (line.depth !== undefined) {
      const last = lists[lists.length - 1];
      if (last && last.end + 1 === index && last.numbered === numbered) last.end = end;
      else lists.push({ start: index, end, numbered });
    }
    index = end + 1;
  }
  // Lists remove leading tabs. Work backwards after all styles/links so their
  // original UTF-16 ranges remain valid, including non-ASCII project names.
  for (const list of lists.reverse()) requests.push({ createParagraphBullets: {
    range: range(list.start, list.end), bulletPreset: list.numbered ? 'NUMBERED_DIGIT_DIGIT_DIGIT' : 'BULLET_DISC_CIRCLE_SQUARE',
  } });
  return requests;
}
