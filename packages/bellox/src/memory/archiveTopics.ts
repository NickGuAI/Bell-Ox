import { validateArchiveLabel } from '../archive/index.js';
import { rolePaths } from './roles.js';
import { writeNativeFile } from '../native/nativeMemoryFiles.js';
import { askAgent, indexLine, invalidPlan, LAYERS, maintenance, memoryOptIn, noSecrets, record, resolveMemoryRole,
  shortText, snapshot, sourceLines, TOPIC_MARKER, topicClient, topicError, unchanged, type Layer, type TopicIO } from './topics.js';

interface Topic { title: string; summary: string; label: string; lines: { file: Layer; line: number }[]; body: string }
export interface ArchiveMapping { file: Layer; line: number; text: string; page: number; source: string }

/** Agent selects coherent topics; only the program can copy or remove source lines. */
export async function archiveMemory(home: string, role: string, io: TopicIO = {}) {
  const opt = (await memoryOptIn(home))!;
  const bound = await resolveMemoryRole(home, role);
  try { validateArchiveLabel(bound.label); }
  catch { throw topicError('memory-label-unsupported', 'This project ID cannot fit the archive label limit. Its memory stays local.'); }
  const labels = opt.labels.filter(label => label === bound.label || label === 'global');
  if (!labels.includes(bound.label)) throw topicError('memory-label-not-allowed', 'The owner has not allowed this role’s memory label.');
  return maintenance(home, async (journal, run) => {
    const memory = await snapshot(home, bound.id);
    const lines = { working: sourceLines(memory.working), longTerm: sourceLines(memory.longTerm) };
    const raw = record(await askAgent(home, 'memory-archive', { labels, lines }, io, bound.provider), ['topics']);
    if (!Array.isArray(raw.topics) || raw.topics.length > 30) throw invalidPlan();
    const used = new Set<string>();
    const titles = new Set<string>();
    const topics: Topic[] = raw.topics.map(value => {
      const item = record(value, ['title', 'summary', 'label', 'lines']);
      const title = shortText(item.title), summary = shortText(item.summary, 500), label = shortText(item.label);
      if (!labels.includes(label) || titles.has(title.toLowerCase()) || !Array.isArray(item.lines) || !item.lines.length) throw invalidPlan();
      titles.add(title.toLowerCase());
      const assigned = item.lines.map(value => {
        const point = record(value, ['file', 'line']);
        const file = point.file as Layer, line = point.line as number;
        if (!LAYERS.includes(file) || !Number.isSafeInteger(line) || line < 1 || line > lines[file].length) throw invalidPlan();
        const text = lines[file][line - 1]!;
        const key = `${file}:${line}`;
        if (used.has(key) || !text.trim() || text.includes('UWA #')) throw invalidPlan();
        used.add(key);
        return { file, line };
      });
      const body = `${TOPIC_MARKER}\n# ${title}\n\n${summary}\n\n${assigned.map(point =>
        `[source:${bound.id}:${point.file === 'working' ? 'L2' : 'L3'}:${point.line}]\n${lines[point.file][point.line - 1]!}`).join('\n')}`;
      if (body.length > 16000) throw invalidPlan();
      noSecrets(body);
      return { title, summary, label, lines: assigned, body };
    });
    if (!topics.length) return { pages: 0, removedLines: 0, state: 'unchanged' };
    await unchanged(home, memory);
    const archive = await topicClient(home, io, opt);
    const mapping: ArchiveMapping[] = [];
    const pages: { page: number; title: string; summary: string; files: Layer[] }[] = [];
    const evidence = { version: 1, operation: 'archive', repository: opt.repository, role: bound.id, run, original: memory, topics, mapping, pages };
    // Intent is durable before the first write. A lost response cannot be replayed.
    await journal({ ...evidence, state: 'writing' });
    for (const topic of topics) {
      const created = await archive.createPage({ title: topic.title, body: topic.body, labels: [topic.label] });
      const shown = await archive.show(created.number);
      if (shown.number !== created.number || shown.title !== topic.title || shown.body !== topic.body || !shown.labels?.includes(topic.label)) {
        throw topicError('memory-readback-failed', 'The topic did not read back exactly. All local memory was kept.');
      }
      pages.push({ page: shown.number, title: topic.title, summary: topic.summary, files: [...new Set(topic.lines.map(point => point.file))] });
      for (const point of topic.lines) mapping.push({ ...point, text: lines[point.file][point.line - 1]!, page: shown.number,
        source: `${bound.id}:${point.file === 'working' ? 'L2' : 'L3'}:${point.line}` });
      await journal({ ...evidence, state: 'writing' });
    }
    const replacement = { ...memory };
    for (const layer of LAYERS) {
      const removed = new Set(mapping.filter(point => point.file === layer).map(point => point.line));
      replacement[layer] = lines[layer].filter((_, i) => !removed.has(i + 1)).join('');
      const indexes = pages.filter(page => page.files[0] === layer).map(page => indexLine(page.page, page.title, page.summary)).join('');
      if (indexes) replacement[layer] += `${replacement[layer] && !replacement[layer].endsWith('\n') ? '\n' : ''}${indexes}`;
      noSecrets(replacement[layer]);
    }
    // The complete mapping names a verified page for every removed local line.
    if (mapping.length !== used.size) throw invalidPlan();
    await journal({ ...evidence, state: 'verified', replacement });
    await unchanged(home, memory);
    const paths = rolePaths(home, bound.id);
    for (const layer of LAYERS) if (replacement[layer] !== memory[layer]) {
      // Each write has its own comparison, preventing an unrelated editor from
      // losing a change between publication of L2 and L3.
      const current = await snapshot(home, bound.id);
      if (current[layer] !== memory[layer]) throw topicError('memory-changed', 'Memory changed before replacement. Keep the journal to reconcile the verified pages.');
      await writeNativeFile(paths[layer], replacement[layer]);
    }
    await journal({ ...evidence, state: 'complete', replacement });
    return { pages: pages.length, removedLines: mapping.length, mapping: `native/memory-archive/${run}.json`, state: 'complete' };
  });
}
