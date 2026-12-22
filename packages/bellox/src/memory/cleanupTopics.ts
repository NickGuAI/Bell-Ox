import type { ArchiveDiscussion } from '../archive/index.js';
import { writeNativeFile } from '../native/nativeMemoryFiles.js';
import { rolePaths } from './roles.js';
import { nativeMemoryRoleId } from '../native/roleMemory.js';
import { allSnapshots, askAgent, INDEX, indexLine, invalidPlan, LAYERS, maintenance, memoryOptIn, noSecrets, record,
  referencedPages, shortText, sourceLines, TOPIC_MARKER, topicClient, topicError, unchanged, type MemorySnapshot, type TopicIO } from './topics.js';

const RETIRED = '<!-- bellox-uwa-retired -->';
interface Merge { target: number; sources: number[] }
interface Retirement { page: number; reason: string }
interface Labels { page: number; labels: string[] }

export async function cleanupMemory(home: string, io: TopicIO = {}, scheduled = false) {
  const opt = await memoryOptIn(home, scheduled);
  if (!opt) return { state: 'disabled', merged: 0, retired: 0, labels: 0 };
  return maintenance(home, async (journal, run) => {
    const memories = await allSnapshots(home);
    const references = referencedPages(memories); // Refuse malformed indexes before model or remote writes.
    const archive = await topicClient(home, io, opt);
    const pages = new Map<number, ArchiveDiscussion>();
    for (const label of opt.labels) {
      const found = await archive.list(label);
      if (!found.complete) throw topicError('memory-incomplete', 'Archive listing is incomplete. Cleanup made no changes.');
      for (const page of found.items) {
        if (!page.body.startsWith(TOPIC_MARKER) || page.body.includes(RETIRED)) continue;
        if ((page.labels ?? []).some(label => /^(?:pm\/|global$)/.test(label) && !opt.labels.includes(label))) continue;
        if (!pages.has(page.number) && pages.size >= 100) throw topicError('memory-too-large', 'Archive exceeds one cleanup session. No changes were made.');
        noSecrets(page.title); noSecrets(page.body);
        pages.set(page.number, page);
      }
    }
    // Indexed pages whose labels were accidentally removed remain discoverable.
    // A foreign managed label is not permission to repair another project's page.
    const allowedRoles = new Set(opt.labels.flatMap(label => label === 'global' ? ['oldblue'] : [label.slice(3), nativeMemoryRoleId(label.slice(3))]));
    const repairReferences = referencedPages(memories.filter(memory => allowedRoles.has(memory.id)));
    for (const number of repairReferences) if (!pages.has(number)) {
      const page = await archive.show(number);
      if (!page.body.startsWith(TOPIC_MARKER) || page.body.includes(RETIRED)) continue;
      if ((page.labels ?? []).some(label => /^(?:pm\/|global$)/.test(label) && !opt.labels.includes(label))) continue;
      if (!pages.has(page.number) && pages.size >= 100) throw topicError('memory-too-large', 'Archive exceeds one cleanup session. No changes were made.');
      noSecrets(page.title); noSecrets(page.body);
      pages.set(page.number, page);
    }
    if (!pages.size) return { state: 'unchanged', merged: 0, retired: 0, labels: 0 };
    const raw = record(await askAgent(home, 'uwa-cleanup', { labels: opt.labels, pages: [...pages.values()].map(page =>
      ({ number: page.number, title: page.title, body: page.body, labels: page.labels })),
      references: [...pages.keys()].map(page => ({ page, indexed: references.has(page) })) }, io), ['merges', 'retire', 'labels']);
    if (![raw.merges, raw.retire, raw.labels].every(value => Array.isArray(value) && value.length <= 100)) throw invalidPlan();
    const pageNumber = (value: unknown) => {
      if (!Number.isSafeInteger(value) || !pages.has(value as number)) throw invalidPlan();
      return value as number;
    };
    const touched = new Set<number>();
    const reserve = (page: number) => { if (touched.has(page)) throw invalidPlan(); touched.add(page); };
    const merges: Merge[] = (raw.merges as unknown[]).map(value => {
      const item = record(value, ['target', 'sources']), target = pageNumber(item.target);
      reserve(target);
      if (!Array.isArray(item.sources) || !item.sources.length) throw invalidPlan();
      const sources = item.sources.map(pageNumber); sources.forEach(reserve);
      return { target, sources };
    });
    const retire: Retirement[] = (raw.retire as unknown[]).map(value => {
      const item = record(value, ['page', 'reason']), page = pageNumber(item.page); reserve(page);
      return { page, reason: shortText(item.reason, 500) };
    });
    const labels: Labels[] = (raw.labels as unknown[]).map(value => {
      const item = record(value, ['page', 'labels']), page = pageNumber(item.page); reserve(page);
      if (!Array.isArray(item.labels) || !item.labels.length || item.labels.some(label => !opt.labels.includes(label as string))
        || new Set(item.labels).size !== item.labels.length) throw invalidPlan();
      return { page, labels: item.labels as string[] };
    });
    if (!touched.size) return { state: 'unchanged', merged: 0, retired: 0, labels: 0 };
    // Revalidate all source text and every local owner before the first mutation.
    for (const memory of memories) await unchanged(home, memory);
    for (const number of touched) {
      const expected = pages.get(number)!, now = await archive.show(number);
      if (now.body !== expected.body || now.title !== expected.title || JSON.stringify(now.labels) !== JSON.stringify(expected.labels)) {
        throw topicError('memory-page-changed', 'A topic changed during planning. Cleanup made no changes.');
      }
      if ((now.labels ?? []).some(label => /^(?:pm\/|global$)/.test(label) && !opt.labels.includes(label))) throw invalidPlan();
    }
    const edits: { role: string; file: string; line: number; before: string; after: string; page: number }[] = [];
    const evidence = { version: 1, operation: 'cleanup', repository: opt.repository, run, original: memories, merges, retire, labels, edits };
    await journal({ ...evidence, state: 'writing' });
    const current: MemorySnapshot[] = memories.map(memory => ({ ...memory }));
    const saveIndexes = async (from: number, to: number, title: string, retired?: string) => {
      // Read the entire roster again so a newly added owner cannot be overlooked.
      const actual = await allSnapshots(home);
      if (actual.length !== current.length || actual.some((memory, i) => memory.id !== current[i]!.id
        || LAYERS.some(layer => memory[layer] !== current[i]![layer]))) throw topicError('memory-changed', 'Seat memory changed during cleanup. Keep the journal; no source page was retired as an orphan.');
      const updates: { memory: MemorySnapshot; layer: 'working' | 'longTerm'; text: string }[] = [];
      for (const memory of current) for (const layer of LAYERS) {
        const text = sourceLines(memory[layer]).map((line, i) => {
          const match = INDEX.exec(line);
          if (!match || Number(match[1]) !== from) return line;
          const after = indexLine(to, title, `${match[3]!}${retired ? ` [retired: ${retired}]` : ''}`);
          edits.push({ role: memory.id, file: layer, line: i + 1, before: line, after, page: to });
          return after;
        }).join('');
        if (text !== memory[layer]) { noSecrets(text); updates.push({ memory, layer, text }); }
      }
      await journal({ ...evidence, state: 'indexes-verified' });
      for (const update of updates) {
        await unchanged(home, update.memory);
        await writeNativeFile(rolePaths(home, update.memory.id)[update.layer], update.text);
        update.memory[update.layer] = update.text;
      }
    };
    for (const change of labels) {
      await archive.setLabels(change.page, change.labels);
      const shown = await archive.show(change.page);
      if (change.labels.some(label => !shown.labels?.includes(label))) throw topicError('memory-readback-failed', 'Label readback failed. Cleanup stopped.');
      await journal({ ...evidence, state: 'writing' });
    }
    for (const merge of merges) {
      const target = pages.get(merge.target)!;
      const body = target.body + merge.sources.map(number => `\n\n## Merged page ${number}\n\n${pages.get(number)!.body}`).join('');
      if (body.length > 16000) throw invalidPlan();
      const mergedLabels = [...new Set([target, ...merge.sources.map(number => pages.get(number)!)].flatMap(page => (page.labels ?? []).filter(label => opt.labels.includes(label))))];
      await archive.updatePage(merge.target, { title: target.title, body, labels: mergedLabels });
      const shown = await archive.show(merge.target);
      if (shown.body !== body || shown.title !== target.title || mergedLabels.some(label => !shown.labels?.includes(label))) throw topicError('memory-readback-failed', 'Merged page did not read back. Source indexes and pages were kept.');
      for (const source of merge.sources) {
        await saveIndexes(source, merge.target, target.title);
        const all = await allSnapshots(home);
        if (referencedPages(all).has(source)) throw topicError('memory-index-remains', 'A source still has a local index. It was not retired.');
        await archive.retirePage(source, `Merged into page ${merge.target}`);
        const retired = await archive.show(source);
        if (!retired.body.includes(RETIRED) || !retired.body.includes(pages.get(source)!.body)) throw topicError('memory-readback-failed', 'Retirement readback failed. Content and journal were retained.');
      }
      await journal({ ...evidence, state: 'writing' });
    }
    for (const item of retire) {
      // Both orphans and explicitly obsolete indexed pages are marked, never deleted.
      const fresh = await allSnapshots(home);
      if (fresh.length !== current.length || fresh.some((memory, i) => memory.id !== current[i]!.id
        || LAYERS.some(layer => memory[layer] !== current[i]![layer]))) throw topicError('memory-changed', 'Seat memory changed before retirement. Cleanup stopped.');
      await archive.retirePage(item.page, item.reason);
      const shown = await archive.show(item.page);
      if (!shown.body.includes(RETIRED) || !shown.body.includes(pages.get(item.page)!.body)) throw topicError('memory-readback-failed', 'Retirement did not read back. Indexes were kept.');
      await saveIndexes(item.page, item.page, pages.get(item.page)!.title, item.reason);
      await journal({ ...evidence, state: 'writing' });
    }
    await journal({ ...evidence, state: 'complete' });
    return { state: 'complete', merged: merges.reduce((n, merge) => n + merge.sources.length, 0), retired: retire.length,
      labels: labels.length, mapping: `native/memory-archive/${run}.json` };
  });
}
