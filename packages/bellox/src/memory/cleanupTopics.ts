import { isRetiredDiscussion, type ArchiveDiscussion } from '../archive/index.js';
import { missingNativeFile, nativeDirectory, writeNativeFile } from '../native/nativeMemoryFiles.js';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { rolePaths } from './roles.js';
import { allSnapshots, askAgent, INDEX, indexLine, invalidPlan, LAYERS, maintenance, memoryOptIn, noSecrets, record,
  referencedPages, shortText, sourceLines, TOPIC_MARKER, topicClient, topicError, unchanged, verifiedPagePoints,
  type MemorySnapshot, type TopicIO } from './topics.js';

interface Merge { target: number; sources: number[] }
interface Retirement { page: number; reason: string }
interface Labels { page: number; labels: string[] }
interface GlobalDedupe { sources: number[]; body: string }
const managedLabels = (page: ArchiveDiscussion) => (page.labels ?? []).filter(label => /^(?:pm\/|global$)/.test(label));
const samePage = (a: ArchiveDiscussion, b: ArchiveDiscussion) => a.id === b.id && a.body === b.body && a.title === b.title
  && JSON.stringify(a.labels) === JSON.stringify(b.labels) && isRetiredDiscussion(a) === isRetiredDiscussion(b);

export async function cleanupMemory(home: string, io: TopicIO = {}, scheduled = false) {
  const opt = await memoryOptIn(home, scheduled);
  if (!opt) return { state: 'disabled', merged: 0, retired: 0, labels: 0, global: 0 };
  try {
    await nativeDirectory(join(home, 'commanders'));
    if (!(await readdir(join(home, 'commanders'))).length) return { state: 'unchanged', merged: 0, retired: 0, labels: 0, global: 0 };
  } catch (error) {
    if (missingNativeFile(error)) return { state: 'unchanged', merged: 0, retired: 0, labels: 0, global: 0 };
    throw error;
  }
  return maintenance(home, async (journal, run) => {
    const memories = await allSnapshots(home);
    const references = referencedPages(memories);
    const archive = await topicClient(home, io, opt);
    const pages = new Map<number, ArchiveDiscussion>();
    const scopes = new Map<number, string>();
    const retiredIndexes = new Map<number, ArchiveDiscussion>();
    const collect = async (page: ArchiveDiscussion) => {
      // A pinned read proves a retired destination is unusable even when its
      // old label or topic marker is gone. Withdraw only the local pointer.
      if (isRetiredDiscussion(page)) {
        if (references.has(page.number)) retiredIndexes.set(page.number, page);
        return;
      }
      if (!page.body.includes(TOPIC_MARKER)) return;
      const labels = managedLabels(page);
      if (labels.length > 1 || labels.some(label => !opt.labels.includes(label))) return;
      let label = labels[0];
      if (!label) {
        const proof = await verifiedPagePoints(home, opt.repository, page);
        if (proof && opt.labels.includes(proof.label)) label = proof.label;
      }
      if (!label) return;
      if (!page.body.startsWith(TOPIC_MARKER)) return;
      if (!pages.has(page.number) && pages.size >= 100) throw topicError('memory-too-large', 'Archive exceeds one cleanup session. No changes were made.');
      noSecrets(page.title); noSecrets(page.body);
      pages.set(page.number, page); scopes.set(page.number, label);
    };
    for (const label of opt.labels) {
      const found = await archive.list(label);
      if (!found.complete) throw topicError('memory-incomplete', 'Archive listing is incomplete. Cleanup made no changes.');
      for (const page of found.items) {
        if (!page.labels?.includes(label)) throw invalidPlan();
        await collect(page);
      }
    }
    // Search excludes retired pages. Inspect all references locally to withdraw
    // stale indexes, but never send foreign page content or private index text to a model.
    for (const number of references) if (!pages.has(number)) await collect(await archive.show(number));
    const empty = { merges: [], retire: [], labels: [], global: [] };
    const raw = pages.size ? record(await askAgent(home, 'uwa-cleanup', { labels: opt.labels,
      pages: [...pages.values()].map(page => ({ number: page.number, title: page.title, body: page.body,
        label: scopes.get(page.number), currentLabels: managedLabels(page) })),
      references: [...pages.keys()].map(page => ({ page, indexed: references.has(page) })) }, io), ['merges', 'retire', 'labels', 'global']) : empty;
    raw.global ??= [];
    if (![raw.merges, raw.retire, raw.labels, raw.global].every(value => Array.isArray(value) && value.length <= 100)) throw invalidPlan();
    const pageNumber = (value: unknown) => {
      if (!Number.isSafeInteger(value) || !pages.has(value as number)) throw invalidPlan();
      return value as number;
    };
    const touched = new Set<number>();
    const reserve = (page: number) => { if (touched.has(page)) throw invalidPlan(); touched.add(page); };
    const merges: Merge[] = (raw.merges as unknown[]).map(value => {
      const item = record(value, ['target', 'sources']), target = pageNumber(item.target); reserve(target);
      if (!Array.isArray(item.sources) || !item.sources.length) throw invalidPlan();
      const sources = item.sources.map(pageNumber); sources.forEach(reserve);
      const label = scopes.get(target)!;
      if ([target, ...sources].some(number => scopes.get(number) !== label
        || JSON.stringify(managedLabels(pages.get(number)!)) !== JSON.stringify([label]))) throw invalidPlan();
      return { target, sources };
    });
    const retire: Retirement[] = (raw.retire as unknown[]).map(value => {
      const item = record(value, ['page', 'reason']), page = pageNumber(item.page); reserve(page);
      return { page, reason: shortText(item.reason, 500) };
    });
    const labels: Labels[] = (raw.labels as unknown[]).map(value => {
      const item = record(value, ['page', 'labels']), page = pageNumber(item.page); reserve(page);
      if (!Array.isArray(item.labels) || item.labels.length !== 1 || item.labels[0] !== scopes.get(page)) throw invalidPlan();
      return { page, labels: item.labels as string[] };
    });
    const global: GlobalDedupe[] = [];
    const globalKnowledge = new Set<string>();
    for (const value of raw.global as unknown[]) {
      const item = record(value, ['sources']);
      if (!opt.labels.includes('global') || !Array.isArray(item.sources) || item.sources.length < 2) throw invalidPlan();
      const sources = item.sources.map(pageNumber); sources.forEach(reserve);
      const sourceLabels = sources.map(number => scopes.get(number)!);
      if (sourceLabels.some((label, i) => !label.startsWith('pm/') || JSON.stringify(managedLabels(pages.get(sources[i]!)!)) !== JSON.stringify([label]))
        || new Set(sourceLabels).size < 2) throw invalidPlan();
      const proofs = await Promise.all(sources.map(number => verifiedPagePoints(home, opt.repository, pages.get(number)!)));
      if (proofs.some((proof, i) => !proof || proof.label !== sourceLabels[i] || !proof.points.length || proof.points.some(point => !point.shareable))) throw invalidPlan();
      // Only exact same knowledge can move across labels. Model prose and page
      // headings are not copied into global storage; the code emits proved points.
      const knowledge = (proof: NonNullable<typeof proofs[number]>) => [...new Set(proof.points.map(point => point.text))].sort();
      const first = knowledge(proofs[0]!);
      if (first.some(text => !text.replace(/<!-- uwa:shareable-beyond-project -->/g, '').trim())
        || proofs.some(proof => JSON.stringify(knowledge(proof!)) !== JSON.stringify(first)) || globalKnowledge.has(JSON.stringify(first))) throw invalidPlan();
      globalKnowledge.add(JSON.stringify(first));
      const body = `${TOPIC_MARKER}\n# Shared knowledge\n\n` + first.map(text =>
        `${proofs.flatMap(proof => proof!.points.filter(point => point.text === text).map(point => `[source:${point.source}]`)).join('\n')}\n${text}`).join('\n');
      if (body.length > 16000) throw invalidPlan();
      noSecrets(body); global.push({ sources, body });
    }
    if (!touched.size && !retiredIndexes.size) return { state: 'unchanged', merged: 0, retired: 0, labels: 0, global: 0 };
    for (const memory of memories) await unchanged(home, memory);
    for (const number of touched) {
      const expected = pages.get(number)!, now = await archive.show(number);
      if (!samePage(now, expected) || isRetiredDiscussion(now)) throw topicError('memory-page-changed', 'A topic changed or retired during planning. Cleanup made no changes.');
    }
    const edits: { role: string; file: string; line: number; before: string; after: string; page: number | null }[] = [];
    const evidence = { version: 1, operation: 'cleanup', repository: opt.repository, run, original: memories, merges, retire, labels, global, edits };
    await journal({ ...evidence, state: 'writing' });
    const current: MemorySnapshot[] = memories.map(memory => ({ ...memory }));
    const checkRoster = async () => {
      const actual = await allSnapshots(home);
      if (actual.length !== current.length || actual.some((memory, i) => memory.id !== current[i]!.id
        || LAYERS.some(layer => memory[layer] !== current[i]![layer]))) throw topicError('memory-changed', 'Seat memory changed during cleanup. Keep the journal; no source was retired as an orphan.');
    };
    const saveIndexes = async (from: number, target: ArchiveDiscussion | null, reason: string) => {
      await checkRoster();
      if (target) {
        const active = await archive.show(target.number);
        if (!samePage(active, target) || isRetiredDiscussion(active)) throw topicError('memory-page-changed', 'The replacement topic changed or retired. Source indexes were kept.');
      }
      const updates: { memory: MemorySnapshot; layer: 'working' | 'longTerm'; text: string }[] = [];
      for (const memory of current) for (const layer of LAYERS) {
        const text = sourceLines(memory[layer]).map((line, i) => {
          const match = INDEX.exec(line);
          if (!match || Number(match[1]) !== from) return line;
          const after = target ? indexLine(target.number, target.title, match[3]!)
            : `- Archive reference withdrawn: page ${from}; ${reason}.\n`;
          edits.push({ role: memory.id, file: layer, line: i + 1, before: line, after, page: target?.number ?? null });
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
    const retireSources = async (sources: number[], target: ArchiveDiscussion | null, reason: string) => {
      for (const source of sources) {
        const before = await archive.show(source);
        if (!samePage(before, pages.get(source)!) || isRetiredDiscussion(before)) throw topicError('memory-page-changed', 'A source topic changed before index updates. Source indexes were kept.');
      }
      for (const source of sources) await saveIndexes(source, target, reason);
      await checkRoster();
      const remaining = referencedPages(await allSnapshots(home));
      if (sources.some(source => remaining.has(source))) throw topicError('memory-index-remains', 'A source still has a local index. It was not retired.');
      if (target && (isRetiredDiscussion(await archive.show(target.number)))) throw topicError('memory-page-changed', 'The replacement retired. Source pages were kept.');
      for (const source of sources) {
        const expected = pages.get(source)!, before = await archive.show(source);
        if (!samePage(before, expected)) throw topicError('memory-page-changed', 'A source topic changed. Keep the journal to reconcile its references.');
        await archive.retirePage(source, reason);
        const retired = await archive.show(source);
        if (!isRetiredDiscussion(retired) || !retired.body.includes(expected.body)) throw topicError('memory-readback-failed', 'Retirement readback failed. Content and journal were retained.');
      }
    };
    for (const [number, expected] of retiredIndexes) {
      const now = await archive.show(number);
      if (!samePage(now, expected) || !isRetiredDiscussion(now)) throw topicError('memory-page-changed', 'A retired topic changed before index repair.');
      await saveIndexes(number, null, 'topic is retired');
    }
    for (const change of labels) {
      await archive.setLabels(change.page, change.labels);
      const shown = await archive.show(change.page);
      if (isRetiredDiscussion(shown) || JSON.stringify(managedLabels(shown)) !== JSON.stringify(change.labels)) throw topicError('memory-readback-failed', 'Label readback failed. Cleanup stopped.');
      await journal({ ...evidence, state: 'writing' });
    }
    for (const merge of merges) {
      const target = pages.get(merge.target)!;
      const body = target.body + merge.sources.map(number => `\n\n## Merged page ${number}\n\n${pages.get(number)!.body}`).join('');
      if (body.length > 16000) throw invalidPlan();
      const label = scopes.get(merge.target)!;
      await archive.updatePage(merge.target, { title: target.title, body, labels: [label] });
      const shown = await archive.show(merge.target);
      if (isRetiredDiscussion(shown) || shown.body !== body || shown.title !== target.title || JSON.stringify(managedLabels(shown)) !== JSON.stringify([label])) throw topicError('memory-readback-failed', 'Merged page did not read back. Source indexes and pages were kept.');
      await retireSources(merge.sources, shown, `Merged into page ${merge.target}`);
      await journal({ ...evidence, state: 'writing' });
    }
    for (const dedupe of global) {
      const created = await archive.createPage({ title: 'Shared knowledge', body: dedupe.body, labels: ['global'] });
      const shown = await archive.show(created.number);
      if (isRetiredDiscussion(shown) || shown.title !== 'Shared knowledge' || shown.body !== dedupe.body
        || JSON.stringify(managedLabels(shown)) !== JSON.stringify(['global'])) throw topicError('memory-readback-failed', 'Global page did not read back. Project indexes and pages were kept.');
      await retireSources(dedupe.sources, shown, `Shared knowledge in page ${shown.number}`);
      await journal({ ...evidence, state: 'writing' });
    }
    for (const item of retire) {
      await retireSources([item.page], null, item.reason);
      await journal({ ...evidence, state: 'writing' });
    }
    await journal({ ...evidence, state: 'complete' });
    return { state: 'complete', merged: merges.reduce((n, merge) => n + merge.sources.length, 0), retired: retire.length + retiredIndexes.size,
      labels: labels.length, global: global.length, mapping: `native/memory-archive/${run}.json` };
  });
}
