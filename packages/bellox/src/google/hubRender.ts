import type { HubLine } from './hubTemplate.js';

/** Native Docs requests for an EMPTY tab. Offsets are UTF-16 code units. */
export function hubPageRequests(lines: readonly HubLine[], tabId: string): object[] {
  if (!tabId) throw new Error('A destination tab is required.');
  if (lines.length === 0) return [];
  const range = (startIndex: number, endIndex: number) => ({ startIndex, endIndex, tabId });
  let inserted = 1;
  let final = 1;
  const positions = lines.map(line => {
    const depth = line.depth ?? 0;
    const hasControlCharacter = Array.from(line.text).some(character => {
      const code = character.charCodeAt(0);
      return code < 0x20 && code !== 0x09;
    });
    if (!Number.isInteger(depth) || depth < 0 || depth > 8 || (depth > 0 && !line.bulletPreset)
      || hasControlCharacter
      || (line.bulletPreset && line.text.startsWith('\t'))) {
      throw new Error('Hub lines must be single paragraphs with explicit list depths.');
    }
    for (const span of line.spans ?? []) {
      if (!Number.isInteger(span.start) || !Number.isInteger(span.end)
        || span.start < 0 || span.end <= span.start || span.end > line.text.length) {
        throw new Error('A Hub text span is outside its paragraph.');
      }
    }
    const position = { line, inserted, final, text: '\t'.repeat(depth) + line.text };
    inserted += position.text.length + 1;
    final += line.text.length + 1;
    return position;
  });
  // Retain the native tab's final newline.
  const text = positions.map(position => position.text).join('\n');
  const requests: object[] = text ? [{ insertText: { text, location: { index: 1, tabId } } }] : [];
  const lists: { start: number; end: number; preset: string }[] = [];
  for (const { line, inserted: start, text } of positions) {
    if (!line.bulletPreset) continue;
    const previous = lists[lists.length - 1];
    if (previous?.end === start && previous.preset === line.bulletPreset) previous.end = start + text.length + 1;
    else lists.push({ start, end: start + text.length + 1, preset: line.bulletPreset });
  }
  // Docs consumes leading tabs when making bullets. Work backwards so that
  // earlier ranges stay valid, then style the resulting tab-free indices.
  for (const list of lists.reverse()) requests.push({ createParagraphBullets: {
    range: range(list.start, list.end), bulletPreset: list.preset,
  } });
  for (const { line, final: start } of positions) {
    if (line.paragraphStyle && Object.keys(line.paragraphStyle).length) requests.push({ updateParagraphStyle: {
      range: range(start, start + line.text.length + 1), paragraphStyle: line.paragraphStyle,
      fields: Object.keys(line.paragraphStyle).join(','),
    } });
    if (line.textStyle && Object.keys(line.textStyle).length) requests.push({ updateTextStyle: {
      range: range(start, start + line.text.length + 1), textStyle: line.textStyle,
      fields: Object.keys(line.textStyle).join(','),
    } });
    for (const span of line.spans ?? []) {
      if (Object.keys(span.textStyle).length) requests.push({ updateTextStyle: {
        range: range(start + span.start, start + span.end), textStyle: span.textStyle,
        fields: Object.keys(span.textStyle).join(','),
      } });
    }
  }
  return requests;
}
