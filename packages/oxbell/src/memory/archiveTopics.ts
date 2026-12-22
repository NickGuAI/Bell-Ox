import { validateTopicCache, writeTopicCache } from './topicCache.js';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeMemoryRoleId } from '../native/roleMemory.js';
import { readNativeRole } from '../native/roleCommands.js';
import { canonicalTopicBody, canonicalTopicTitle, isRetiredDiscussion, validateArchiveLabel, type ArchiveDiscussion } from '../archive/index.js';
import { MEMORY_LOAD_LIMIT_BYTES, rolePaths } from './roles.js';
import { missingNativeFile, nativeDirectory, nativeRegular } from '../native/nativeMemoryFiles.js';
import { archivePoint, renderTopicPoint, askAgent, indexLine, invalidPlan, LAYERS, maintenance, memoryOptIn, noSecrets, noSecretsInMemory, record, resolveMemoryRole,
  shortText, snapshot, sourceLines, memoryLinePrefix, managedMemoryLines, memoryIndexSpace, replaceMemory, recordOwnedPage, recordPointProof, checkJournalSize, organizeMemoryIndexes, TOPIC_MARKER, topicClient, topicError, unchanged, type Layer, type TopicIO, type TopicPoint } from './topics.js';

interface Topic { title: string; summary: string; label: string; lines: { file: Layer; line: number }[]; body: string }
export interface ArchiveMapping extends TopicPoint { page: number }

/** Agent selects coherent topics; only the program can copy or remove source lines. */
export async function archiveMemory(home: string, role: string, io: TopicIO = {}) {
  const opt = (await memoryOptIn(home))!;
  const bound = await resolveMemoryRole(home, role);
  try { validateArchiveLabel(bound.label); }
  catch { throw topicError('memory-label-unsupported', 'This project ID cannot fit the archive label limit. Its memory stays local.'); }
  return archiveBoundMemory(home, bound, opt, io);
}

async function archiveBoundMemory(home: string, bound: Awaited<ReturnType<typeof resolveMemoryRole>>, opt: { repository: string; labels: string[] }, io: TopicIO) {
  const labels = opt.labels.filter(label => label === bound.label);
  if (!labels.includes(bound.label)) throw topicError('memory-label-not-allowed', 'The owner has not allowed this role’s memory label.');
  const archive = await topicClient(home, io, opt);
  return maintenance(home, async (journal, run) => {
    const memory = await snapshot(home, bound.id);
    const lines = { working: sourceLines(memory.working), longTerm: sourceLines(memory.longTerm) };
    const protectedLines = { working: managedMemoryLines(memory.working), longTerm: managedMemoryLines(memory.longTerm) };
    const unavailable = new Set(LAYERS.filter(layer => memoryIndexSpace(memory[layer]) === 0));
    await archive.identity();
    const allNumbered = Object.fromEntries(LAYERS.map(layer => [layer,
      lines[layer].map((text, i) => ({ n: i + 1, text, prefix: memoryLinePrefix(text) })),
    ])) as Record<Layer, { n: number; text: string; prefix: string }[]>;
    const numbered = Object.fromEntries(LAYERS.map(layer => [layer,
      allNumbered[layer].filter(line => !unavailable.has(layer) && !protectedLines[layer].has(line.n)),
    ]));
    const raw = record(await askAgent(home, 'memory-archive', { labels, lines: numbered }, io, bound.provider), ['topics']);
    if (!Array.isArray(raw.topics) || raw.topics.length > 30) throw invalidPlan();
    const used = new Set<string>();
    const titles = new Set<string>();
    let topics: Topic[] = raw.topics.map(value => {
      const item = record(value, ['title', 'summary', 'label', 'lines']);
      const title = canonicalTopicTitle(shortText(item.title)), summary = shortText(item.summary, 500), label = shortText(item.label);
      if (!labels.includes(label) || titles.has(title.toLowerCase()) || !Array.isArray(item.lines) || !item.lines.length) throw invalidPlan();
      titles.add(title.toLowerCase());
      const assigned = item.lines.map(value => {
        const point = record(value, ['file', 'n', 'prefix']);
        const file = point.file as Layer, line = point.n as number;
        if (!LAYERS.includes(file) || !Number.isSafeInteger(line) || line < 1 || line > lines[file].length) throw invalidPlan();
        const chosen = allNumbered[file][line - 1]!;
        const text = chosen.text;
        if (point.n !== chosen.n || point.prefix !== chosen.prefix || protectedLines[file].has(line) || unavailable.has(file)) throw invalidPlan();
        const key = `${file}:${line}`;
        if (used.has(key) || !text.trim() || text.includes('UWA #') || text.includes('<!-- oxbell-memory-point:')) throw invalidPlan();
        used.add(key);
        return { file, line };
      });
      const body = canonicalTopicBody(`${TOPIC_MARKER}\n# ${title}\n\n${summary}\n\n${assigned.map(point =>
        renderTopicPoint(archivePoint(run, bound.id, label, point.file, point.line, lines[point.file][point.line - 1]!))).join('\n')}`);
      if (body.length > 16000) throw invalidPlan();
      noSecrets(body);
      return { title, summary, label, lines: assigned, body };
    });
    const preview = { ...memory };
    // Validate the whole removal/index plan before a journal or mutation. Reserve
    // the longest possible page number, so final index byte sizes cannot grow.
    for (;;) {
      let skippedLayer = false;
      for (const layer of LAYERS) {
        preview[layer] = memory[layer];
        if (unavailable.has(layer)) continue;
        const removed = new Set(topics.flatMap(topic => topic.lines.filter(point => point.file === layer).map(point => point.line)));
        const indexes = topics.filter(topic => topic.lines.some(point => point.file === layer))
          .map(topic => indexLine(2147483647, topic.title, topic.summary)).join('');
        const kept = lines[layer].filter((_, i) => !removed.has(i + 1)).join('');
        try { preview[layer] = organizeMemoryIndexes(kept, indexes); }
        catch (error) {
          if ((error as { code?: string }).code !== 'memory-index-too-large' || memoryIndexSpace(memory[layer]) === MEMORY_LOAD_LIMIT_BYTES) throw error;
          // An opaque leading activity prefix can leave too little safe index
          // space. Keep every affected topic local, then recheck the rest.
          unavailable.add(layer);
          topics = topics.filter(topic => !topic.lines.some(point => point.file === layer));
          skippedLayer = true;
          break;
        }
      }
      if (!skippedLayer) break;
    }
    if (!topics.length && LAYERS.every(layer => preview[layer] === memory[layer])) return { pages: 0, removedLines: 0, state: 'unchanged' };
    for (const topic of topics) await validateTopicCache(home, bound.id, opt.repository, {
      number: 2147483647, title: topic.title, body: topic.body, labels: [topic.label], closed: false,
      url: `https://github.com/${opt.repository}/discussions/2147483647`,
    } as ArchiveDiscussion);
    await unchanged(home, memory);
    const mapping: ArchiveMapping[] = [];
    const pages: { page: number; title: string; summary: string; files: Layer[] }[] = [];
    const evidence = { version: 1, operation: 'archive', repository: opt.repository, role: bound.id, run, original: memory, topics, mapping, pages };
    checkJournalSize({ ...evidence, state: 'complete', replacement: preview,
      pages: topics.map(topic => ({ page: 2147483647, title: topic.title, summary: topic.summary, files: [...new Set(topic.lines.map(point => point.file))] })),
      mapping: topics.flatMap(topic => topic.lines.map(point => ({ ...archivePoint(run, bound.id, topic.label, point.file, point.line, lines[point.file][point.line - 1]!), page: 2147483647 }))),
    });
    // Intent is durable before the first write. A lost response cannot be replayed.
    await journal({ ...evidence, state: 'writing' });
    for (const topic of topics) {
      const created = await journal.mutate(() => archive.createPage({ title: topic.title, body: topic.body, labels: [topic.label] }));
      const shown = await archive.show(created.number);
      if (isRetiredDiscussion(created) || isRetiredDiscussion(shown) || shown.number !== created.number || shown.title !== topic.title || shown.body !== topic.body || JSON.stringify(shown.labels?.filter(label => /^(?:pm\/|global$)/.test(label))) !== JSON.stringify([topic.label])) {
        throw topicError('memory-readback-failed', 'The topic did not read back exactly. All local memory was kept.');
      }
      await recordOwnedPage(home, opt.repository, shown);
      await writeTopicCache(home, bound.id, opt.repository, shown);
      pages.push({ page: shown.number, title: topic.title, summary: topic.summary, files: [...new Set(topic.lines.map(point => point.file))] });
      for (const point of topic.lines) mapping.push({ ...archivePoint(run, bound.id, topic.label, point.file, point.line, lines[point.file][point.line - 1]!), page: shown.number });
      await journal({ ...evidence, state: 'writing' });
    }
    const verifyPages = async () => {
      for (let i = 0; i < pages.length; i++) {
        const page = pages[i]!, topic = topics[i]!, shown = await archive.show(page.page);
        if (isRetiredDiscussion(shown) || shown.number !== page.page || shown.title !== topic.title
          || shown.body !== topic.body || JSON.stringify(shown.labels?.filter(label => /^(?:pm\/|global$)/.test(label))) !== JSON.stringify([topic.label])) {
          throw topicError('memory-readback-failed', 'A topic changed or retired before local replacement. Keep the local text and mapping.');
        }
      }
    };
    const replacement = { ...memory };
    for (const layer of LAYERS) {
      if (unavailable.has(layer)) continue;
      const removed = new Set(mapping.filter(point => point.file === layer).map(point => point.line));
      replacement[layer] = lines[layer].filter((_, i) => !removed.has(i + 1)).join('');
      const indexes = pages.filter(page => page.files.includes(layer)).map(page => indexLine(page.page, page.title, page.summary)).join('');
      replacement[layer] = organizeMemoryIndexes(replacement[layer], indexes);
      noSecretsInMemory(replacement[layer]);
    }
    // The complete mapping names a verified page for every removed local line.
    if (mapping.length !== topics.reduce((count, topic) => count + topic.lines.length, 0)) throw invalidPlan();
    await journal({ ...evidence, state: 'verified', replacement });
    await verifyPages();
    await unchanged(home, memory);
    await replaceMemory(home, [memory], [replacement], { ...io, beforeReplace: verifyPages });
    journal.changed();
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i]!, topic = topics[i]!;
      await recordPointProof(home, opt.repository, { number: page.page, title: topic.title, body: topic.body }, topic.label,
        mapping.filter(point => point.page === page.page));
    }
    await journal({ ...evidence, state: 'complete', replacement });
    return { pages: pages.length, removedLines: mapping.length, mapping: `native/memory-archive/${run}.json`, state: 'complete' };
  });
}

/** Weekly maintenance examines only opted-in labels and already existing seats.
 * No missing role, state or memory directory is created while discovering work.
 */
export async function archiveScheduledMemory(home: string, io: TopicIO = {}) {
  const opt = await memoryOptIn(home, true);
  if (!opt) return { state: 'disabled', seats: 0, pages: 0, removedLines: 0 };
  const folder = join(home, 'commanders');
  let names: Set<string>;
  try { await nativeDirectory(folder); names = new Set(await readdir(folder)); }
  catch (error) { if (missingNativeFile(error)) return { state: 'unchanged', seats: 0, pages: 0, removedLines: 0 }; throw error; }
  const selected: Awaited<ReturnType<typeof resolveMemoryRole>>[] = [];
  const seen = new Set<string>();
  for (const label of opt.labels) {
    const project = label === 'global' ? undefined : label.slice(3);
    const ids = project === undefined ? ['oldblue'] : [nativeMemoryRoleId(project), project];
    for (const id of ids) {
      if (seen.has(id) || !names.has(id) || (id === 'oldblue' && label !== 'global')) continue;
      const paths = rolePaths(home, id);
      try {
        await nativeDirectory(paths.memoryFolder);
        for (const path of [paths.roleFile, paths.working, paths.longTerm]) await nativeRegular(path);
      } catch (error) { if (missingNativeFile(error)) continue; throw error; }
      const native = await readNativeRole(home, project);
      selected.push({ id, label, provider: native?.provider ?? 'codex' }); seen.add(id);
    }
  }
  let pages = 0, removedLines = 0;
  for (const bound of selected) {
    // A preceding seat may take time. Recheck owner authorization before each
    // subsequent seat; revocation stops rather than silently broadening scope.
    const current = await memoryOptIn(home, true);
    if (!current || current.repository !== opt.repository || !current.labels.includes(bound.label)) {
      throw topicError('memory-opt-in-changed', 'Memory authorization changed during the scheduled archive pass. Later seats were not processed.');
    }
    const result = await archiveBoundMemory(home, bound, current, io);
    pages += result.pages; removedLines += result.removedLines;
  }
  return { state: selected.length ? 'complete' : 'unchanged', seats: selected.length, pages, removedLines };
}
