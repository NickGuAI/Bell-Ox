/** Small Docs fixture for presentation tests: UTF-16 positions, paragraph/link
 * styles and the tab removal performed by createParagraphBullets. No I/O. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = Record<string, any>;
export function textTab(tabId: string, title: string, text: string): Raw {
  let at = 1;
  return { tabProperties: { tabId, title }, documentTab: { commentAnchors: {}, body: { content:
    text.split(/(?<=\n)/).filter(Boolean).map(line => {
      const startIndex = at; at += line.length;
      return { startIndex, endIndex: at, paragraph: { elements: [{ textRun: { content: line } }] } };
    }),
  } } };
}
export function projectsTab(): Raw {
  const tab = textTab('projects', 'Projects', 'Projects\nStart a project with a comment.\nProjects\nNone.\nInbox\nNone.\nMessage to post\nNone.\n');
  tab.documentTab.body.content[0].paragraph.paragraphStyle = { namedStyleType: 'HEADING_1' };
  for (const at of [2, 4, 6]) tab.documentTab.body.content[at].paragraph.paragraphStyle = { namedStyleType: 'HEADING_3' };
  return tab;
}
export function applyPresentationRequest(tab: Raw, request: Raw): void {
  type Char = { text: string; style: Raw; paragraph: Raw; bullet?: Raw };
  const chars: Char[] = tab.documentTab.body.content.flatMap((block: Raw) => (block.paragraph?.elements ?? [])
    .flatMap((element: Raw) => (element.textRun?.content ?? '').split('').map((text: string) => ({ text,
      style: structuredClone(element.textRun.textStyle ?? {}), paragraph: structuredClone(block.paragraph.paragraphStyle ?? {}),
      bullet: structuredClone(block.paragraph.bullet),
    }))));
  if (!chars.length) chars.push({ text: '\n', style: {}, paragraph: {} });
  if (request.insertText) chars.splice(request.insertText.location.index - 1, 0,
    ...request.insertText.text.split('').map((text: string) => ({ text, style: {}, paragraph: {} })));
  if (request.deleteContentRange) {
    const range = request.deleteContentRange.range;
    chars.splice(range.startIndex - 1, range.endIndex - range.startIndex);
  }
  if (request.updateTextStyle) {
    const { range, textStyle, fields } = request.updateTextStyle;
    for (const char of chars.slice(range.startIndex - 1, range.endIndex - 1)) {
      for (const key of fields.split(',')) {
        if (key in textStyle) char.style[key] = structuredClone(textStyle[key]);
        else delete char.style[key];
      }
    }
  }
  const operation = request.updateParagraphStyle ?? request.createParagraphBullets;
  if (operation) {
    const starts = [0, ...chars.flatMap((char, index) => char.text === '\n' && index + 1 < chars.length ? [index + 1] : [])];
    // Descending ranges keep the earlier positions valid when tabs disappear.
    for (let n = starts.length - 1; n >= 0; n--) {
      const start = starts[n]!; const end = starts[n + 1] ?? chars.length;
      if (end <= operation.range.startIndex - 1 || start >= operation.range.endIndex - 1) continue;
      if (request.updateParagraphStyle) {
        for (const char of chars.slice(start, end)) Object.assign(char.paragraph, operation.paragraphStyle);
      } else {
        let depth = 0;
        while (chars[start + depth]?.text === '\t') depth++;
        for (const char of chars.slice(start, end)) char.bullet = { listId: 'fixture-list', nestingLevel: depth };
        chars.splice(start, depth);
      }
    }
  }
  const content: Raw[] = [];
  let start = 0;
  while (start < chars.length) {
    const newline = chars.findIndex((char, index) => index >= start && char.text === '\n');
    const end = newline < 0 ? chars.length : newline + 1;
    const elements: Raw[] = [];
    for (let at = start; at < end; at++) {
      const char = chars[at]!;
      const last = elements[elements.length - 1];
      if (last && JSON.stringify(last.textRun.textStyle) === JSON.stringify(char.style)) {
        last.textRun.content += char.text; last.endIndex = at + 2;
      } else elements.push({ startIndex: at + 1, endIndex: at + 2, textRun: { content: char.text, textStyle: char.style } });
    }
    content.push({ startIndex: start + 1, endIndex: end + 1, paragraph: {
      elements, paragraphStyle: chars[start]!.paragraph, ...(chars[start]!.bullet ? { bullet: chars[start]!.bullet } : {}),
    } });
    start = end;
  }
  tab.documentTab.body.content = content;
}
