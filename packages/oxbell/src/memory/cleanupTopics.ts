import { canonicalTopicBody, canonicalTopicTitle, isRetiredDiscussion, RETIRED_MARKER, type ArchiveDiscussion } from '../archive/index.js';
import { missingNativeFile, nativeDirectory, readNativeFile, writeNativeFile } from '../native/nativeMemoryFiles.js';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { validateTopicCache, writeTopicCache, removeTopicCache } from './topicCache.js';
import { MEMORY_LOAD_LIMIT_BYTES } from './roles.js';
import { allSnapshots, askAgent, checkJournalSize, INDEX, indexLine, invalidPlan, LAYERS, maintenance, managedMemoryLines, MEMORY_LIMIT, memoryOptIn, noSecrets,
  memoryIndexSpace, noSecretsInMemory, organizeMemoryIndexes, ownedPageNumbers, recordOwnedPage, recordRetiredPage, replaceMemory, record,
  referencedPages, shortText, sourceLines, TOPIC_MARKER, topicClient, topicError, unchanged, verifiedPagePoints,
  type MemorySnapshot, type TopicIO } from './topics.js';

interface Merge { target: number; sources: number[]; body: string; title: string; label: string }
interface Retirement { page: number; reason: string }
interface Labels { page: number; labels: string[] }
interface GlobalDedupe { sources: number[]; body: string }
const managedLabels = (page: ArchiveDiscussion) => (page.labels ?? []).filter(label => /^(?:pm\/|global$)/.test(label));
const samePage = (a: ArchiveDiscussion, b: ArchiveDiscussion) => a.id === b.id && a.body === b.body && a.title === b.title
  && JSON.stringify(a.labels) === JSON.stringify(b.labels) && isRetiredDiscussion(a) === isRetiredDiscussion(b);
const BATCH_PAGES = 100;
const BATCH_BYTES = 600 * 1024;

/** One bounded planning session per invocation; cursor advances only on success. */
async function cleanupBatch(home: string, repository: string, pages: Map<number, ArchiveDiscussion>, scopes: Map<number, string>) {
  const path = join(home, 'native', 'memory-archive', 'cleanup-cursor.json');
  let cursor = 0;
  try {
    const saved = JSON.parse((await readNativeFile(path, 4096, true)).toString('utf8'));
    if (saved.repository === repository && Number.isSafeInteger(saved.cursor) && saved.cursor >= 0) cursor = saved.cursor;
  } catch (error) { if (!missingNativeFile(error)) throw error; }
  const grouped = new Map<string, ArchiveDiscussion[]>();
  for (const page of [...pages.values()].sort((a, b) => a.number - b.number)) {
    const proof = await verifiedPagePoints(home, repository, page);
    const key = proof?.label.startsWith('pm/') && proof.points.length && proof.points.every(point => point.shareable)
      ? JSON.stringify([...new Set(proof.points.map(point => point.text))].sort()) : `page:${page.number}`;
    const group = grouped.get(key) ?? []; group.push(page); grouped.set(key, group);
  }
  const units: ArchiveDiscussion[][] = [];
  const size = (page: ArchiveDiscussion) => Buffer.byteLength(JSON.stringify({ number: page.number, title: page.title,
    body: page.body, label: scopes.get(page.number), currentLabels: managedLabels(page) }));
  for (const group of grouped.values()) {
    // Keep proved duplicates together while they fit. Large identical sets can
    // still be visited as bounded chunks, without granting broader scope.
    let unit: ArchiveDiscussion[] = [], bytes = 0;
    for (const page of group) {
      const length = size(page);
      if (length > BATCH_BYTES) throw topicError('memory-too-large', 'One topic exceeds the cleanup evidence limit.');
      if (unit.length === BATCH_PAGES || bytes + length > BATCH_BYTES) { units.push(unit); unit = []; bytes = 0; }
      unit.push(page); bytes += length;
    }
    if (unit.length) units.push(unit);
  }
  units.sort((a, b) => a[0]!.number - b[0]!.number);
  let pending = units.filter(unit => unit[0]!.number > cursor);
  if (!pending.length) pending = units;
  const selected: ArchiveDiscussion[] = []; let bytes = 0, consumed = 0, last = 0;
  for (const unit of pending) {
    const length = unit.reduce((n, page) => n + size(page), 0);
    if (selected.length && (selected.length + unit.length > BATCH_PAGES || bytes + length > BATCH_BYTES)) break;
    selected.push(...unit); bytes += length; consumed++; last = unit[0]!.number;
  }
  const remaining = pending.slice(consumed).reduce((n, unit) => n + unit.length, 0);
  return { selected, remaining, advance: () => writeNativeFile(path, JSON.stringify({ repository, cursor: remaining ? last : 0 })) };
}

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
    const immutableReferences = new Set<number>();
    for (const memory of memories) for (const layer of LAYERS) {
      const text = memory[layer], available = memoryIndexSpace(text);
      if (available === MEMORY_LOAD_LIMIT_BYTES) continue;
      const protectedLines = managedMemoryLines(text), numbers = new Set<number>();
      let maximumBytes = 2;
      for (const [i, line] of sourceLines(text).entries()) {
        if (protectedLines.has(i + 1)) continue;
        const match = INDEX.exec(line);
        if (!match) continue;
        numbers.add(Number(match[1]));
        maximumBytes += Buffer.byteLength(indexLine(Number.MAX_SAFE_INTEGER, 'x'.repeat(256), match[3]!)) + 512;
      }
      // A damaged prefix must not turn ordinary cleanup into a held run.
      // Reserve enough room for every possible replacement before planning.
      if (maximumBytes > available) for (const number of numbers) immutableReferences.add(number);
    }
    const archive = await topicClient(home, io, opt);
    await archive.identity();
    const owned = await ownedPageNumbers(home, opt.repository);
    const pages = new Map<number, ArchiveDiscussion>();
    const scopes = new Map<number, string>();
    const retiredIndexes = new Map<number, ArchiveDiscussion>();
    const collect = async (page: ArchiveDiscussion) => {
      // A pinned read proves a retired destination is unusable even when its
      // old label or topic marker is gone. Withdraw only the local pointer.
      if (isRetiredDiscussion(page)) {
        // A prior retirement may have succeeded without returning a reply.
        // Preserve its source proof while completing the local retired receipt.
        if (owned.has(page.number)) await recordRetiredPage(home, opt.repository, page);
        if (references.has(page.number)) retiredIndexes.set(page.number, page);
        return;
      }
      if (immutableReferences.has(page.number)) return;
      // Legacy pages may contain controller activity. Do not expose or rewrite
      // any active page with such content, including a marker in its title.
      if (managedMemoryLines(page.title).size || managedMemoryLines(page.body).size) return;
      if (!owned.has(page.number) && !references.has(page.number)) return;
      const labels = managedLabels(page);
      if (labels.length > 1 || labels.some(label => !opt.labels.includes(label))) return;
      let label = labels[0];
      if (!label) {
        const proof = await verifiedPagePoints(home, opt.repository, page);
        if (proof && opt.labels.includes(proof.label)) label = proof.label;
      }
      if (!label) return;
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
    for (const number of new Set([...references, ...owned])) if (!pages.has(number)) await collect(await archive.show(number));
    const batch = await cleanupBatch(home, opt.repository, pages, scopes);
    pages.clear();
    for (const page of batch.selected) pages.set(page.number, page);
    const progress = { processed: pages.size, remaining: batch.remaining };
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
      const title = shortText(canonicalTopicTitle(pages.get(target)!.title));
      const body = canonicalTopicBody(pages.get(target)!.body + sources.map(number => `\n\n## Merged page ${number}\n\n${pages.get(number)!.body}`).join(''));
      if (body.length > 16000) throw invalidPlan();
      noSecrets(body);
      return { target, sources, body, title, label };
    });
    const retire: Retirement[] = (raw.retire as unknown[]).map(value => {
      const item = record(value, ['page', 'reason']), page = pageNumber(item.page); reserve(page);
      const reason = shortText(item.reason, 500);
      if (managedMemoryLines(reason).size) throw invalidPlan();
      return { page, reason };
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
      const body = canonicalTopicBody(`${TOPIC_MARKER}\n# Shared knowledge\n\n` + first.map(text =>
        `${proofs.flatMap(proof => proof!.points.filter(point => point.text === text).map(point => `[source:${point.source}]`)).join('\n')}\n${text}`).join('\n'));
      if (body.length > 16000) throw invalidPlan();
      noSecrets(body); global.push({ sources, body });
    }
    // Validate every planned local replacement and cache destination before
    // journaling or issuing even the first label mutation.
    const organizeReplacement = (text: string, target: ArchiveDiscussion | null) => {
      try { return organizeMemoryIndexes(text); }
      catch (error) {
        // Withdrawing a retired pointer adds no index. A damaged prefix must
        // not force unrelated, already oversized indexes to move or disappear.
        if (target === null && memoryIndexSpace(text) < MEMORY_LOAD_LIMIT_BYTES
          && (error as { code?: string }).code === 'memory-index-too-large') return text;
        throw error;
      }
    };
    const preview = memories.map(memory => ({ ...memory }));
    const previewEdits: { role: string; file: string; line: number; before: string; after: string; page: number | null }[] = [];
    const previewIndexes = async (sources: number[], target: ArchiveDiscussion | null, reason: string) => {
      for (const number of sources) {
        const page = pages.get(number);
        if (page && canonicalTopicBody(`${RETIRED_MARKER}\nRetired: ${reason}\n\n${page.body}`).length > 64000) throw invalidPlan();
      }
      for (const memory of preview) {
        const references = referencedPages([memory]);
        const hasReference = sources.some(number => references.has(number)) || (target !== null && references.has(target.number));
        if (target && hasReference) await validateTopicCache(home, memory.id, opt.repository, target);
        for (const layer of LAYERS) {
          const protectedLines = managedMemoryLines(memory[layer]);
          const replaced = sourceLines(memory[layer]).map((line, i) => {
            if (protectedLines.has(i + 1)) return line;
            const match = INDEX.exec(line);
            if (!match || !sources.includes(Number(match[1]))) return line;
            const after = target ? indexLine(target.number, target.title, match[3]!) : `- Archive reference withdrawn: page ${match[1]}; ${reason}.\n`;
            previewEdits.push({ role: memory.id, file: layer, line: i + 1, before: line, after, page: target?.number ?? null });
            return after;
          }).join('');
          memory[layer] = replaced === memory[layer] ? replaced : organizeReplacement(replaced, target);
          noSecretsInMemory(memory[layer]);
          if (Buffer.byteLength(memory[layer]) > MEMORY_LIMIT) throw invalidPlan();
        }
      }
      referencedPages(preview);
    };
    for (const number of retiredIndexes.keys()) await previewIndexes([number], null, 'topic is retired');
    for (const merge of merges) await previewIndexes(merge.sources, { ...pages.get(merge.target)!, title: merge.title, body: merge.body }, `Merged into page ${merge.target}`);
    for (const dedupe of global) await previewIndexes(dedupe.sources, { ...pages.get(dedupe.sources[0]!)!,
      number: Number.MAX_SAFE_INTEGER, url: `https://github.com/${opt.repository}/discussions/${Number.MAX_SAFE_INTEGER}`,
      title: 'Shared knowledge', body: dedupe.body, labels: ['global'] }, `Shared knowledge in page ${Number.MAX_SAFE_INTEGER}`);
    for (const item of retire) await previewIndexes([item.page], null, item.reason);
    if (!touched.size && !retiredIndexes.size) {
      await batch.advance();
      return { state: 'unchanged', merged: 0, retired: 0, labels: 0, global: 0, ...progress };
    }
    for (const memory of memories) await unchanged(home, memory);
    for (const number of touched) {
      const expected = pages.get(number)!, now = await archive.show(number);
      if (!samePage(now, expected) || isRetiredDiscussion(now)) throw topicError('memory-page-changed', 'A topic changed or retired during planning. Cleanup made no changes.');
    }
    const edits: { role: string; file: string; line: number; before: string; after: string; page: number | null }[] = [];
    const affected = new Set(previewEdits.map(edit => edit.role));
    const evidence = { version: 1, operation: 'cleanup', repository: opt.repository, run,
      original: memories.filter(memory => affected.has(memory.id)), originalPages: [...touched].map(number => pages.get(number)!),
      merges, retire, labels, global, edits };
    checkJournalSize({ ...evidence, state: 'indexes-verified', edits: previewEdits });
    await journal({ ...evidence, state: 'writing' });
    const current: MemorySnapshot[] = memories.map(memory => ({ ...memory }));
    const checkRoster = async () => {
      const actual = await allSnapshots(home);
      if (actual.length !== current.length || actual.some((memory, i) => memory.id !== current[i]!.id
        || LAYERS.some(layer => memory[layer] !== current[i]![layer]))) throw topicError('memory-changed', 'Seat memory changed during cleanup. Keep the journal; no source was retired as an orphan.');
    };
    const saveIndexes = async (from: number[], target: ArchiveDiscussion | null, reason: string) => {
      await checkRoster();
      if (target) {
        const active = await archive.show(target.number);
        if (!samePage(active, target) || isRetiredDiscussion(active)) throw topicError('memory-page-changed', 'The replacement topic changed or retired. Source indexes were kept.');
      }
      const replacement = current.map(memory => ({ ...memory }));
      for (const memory of replacement) for (const layer of LAYERS) {
        const protectedLines = managedMemoryLines(memory[layer]);
        const text = sourceLines(memory[layer]).map((line, i) => {
          if (protectedLines.has(i + 1)) return line;
          const match = INDEX.exec(line);
          if (!match || !from.includes(Number(match[1]))) return line;
          const after = target ? indexLine(target.number, target.title, match[3]!)
            : `- Archive reference withdrawn: page ${match[1]}; ${reason}.\n`;
          edits.push({ role: memory.id, file: layer, line: i + 1, before: line, after, page: target?.number ?? null });
          return after;
        }).join('');
        if (text !== memory[layer]) { noSecretsInMemory(text); memory[layer] = organizeReplacement(text, target); }
      }
      if (target) for (const memory of replacement) if (referencedPages([memory]).has(target.number)) {
        await writeTopicCache(home, memory.id, opt.repository, target);
      }
      await journal({ ...evidence, state: 'indexes-verified' });
      await replaceMemory(home, current, replacement, { ...io, beforeReplace: async () => {
        await io.beforeReplace?.();
        if (target && !samePage(await archive.show(target.number), target)) throw topicError('memory-page-changed', 'The replacement changed before the locked index update. Source indexes were kept.');
        for (const number of from) {
          const expected = pages.get(number) ?? retiredIndexes.get(number)!;
          if (!samePage(await archive.show(number), expected)) throw topicError('memory-page-changed', 'A source changed before the locked index update. Source indexes were kept.');
        }
      } });
      if (replacement.some((memory, i) => LAYERS.some(layer => memory[layer] !== current[i]![layer]))) journal.changed();
      current.splice(0, current.length, ...replacement);
      for (const memory of current) for (const number of from) await removeTopicCache(home, memory.id, number);
    };
    const retireSources = async (sources: number[], target: ArchiveDiscussion | null, reason: string) => {
      for (const source of sources) {
        const before = await archive.show(source);
        if (!samePage(before, pages.get(source)!) || isRetiredDiscussion(before)) throw topicError('memory-page-changed', 'A source topic changed before index updates. Source indexes were kept.');
      }
      await saveIndexes(sources, target, reason);
      await checkRoster();
      const remaining = referencedPages(await allSnapshots(home));
      if (sources.some(source => remaining.has(source))) throw topicError('memory-index-remains', 'A source still has a local index. It was not retired.');
      if (target && (isRetiredDiscussion(await archive.show(target.number)))) throw topicError('memory-page-changed', 'The replacement retired. Source pages were kept.');
      for (const source of sources) {
        const expected = pages.get(source)!, before = await archive.show(source);
        if (!samePage(before, expected)) throw topicError('memory-page-changed', 'A source topic changed. Keep the journal to reconcile its references.');
        const written = await journal.mutate(() => archive.retirePage(source, reason));
        const retired = await archive.show(source);
        const expectedBody = canonicalTopicBody(`${RETIRED_MARKER}\nRetired: ${reason}\n\n${expected.body}`);
        if (!samePage(retired, written) || !isRetiredDiscussion(retired) || retired.number !== source || retired.id !== expected.id
          || retired.title !== canonicalTopicTitle(expected.title) || retired.body !== expectedBody) throw topicError('memory-readback-failed', 'Retirement readback failed. Content and journal were retained.');
        await recordRetiredPage(home, opt.repository, retired);
      }
    };
    for (const [number, expected] of retiredIndexes) {
      const now = await archive.show(number);
      if (!samePage(now, expected) || !isRetiredDiscussion(now)) throw topicError('memory-page-changed', 'A retired topic changed before index repair.');
      await saveIndexes([number], null, 'topic is retired');
    }
    for (const change of labels) {
      await journal.mutate(() => archive.setLabels(change.page, change.labels));
      const shown = await archive.show(change.page);
      if (isRetiredDiscussion(shown) || JSON.stringify(managedLabels(shown)) !== JSON.stringify(change.labels)) throw topicError('memory-readback-failed', 'Label readback failed. Cleanup stopped.');
      await journal({ ...evidence, state: 'writing' });
    }
    for (const merge of merges) {
      const { title, body, label } = merge;
      await journal.mutate(() => archive.updatePage(merge.target, { title, body, labels: [label] }));
      const shown = await archive.show(merge.target);
      if (isRetiredDiscussion(shown) || shown.body !== body || shown.title !== title || JSON.stringify(managedLabels(shown)) !== JSON.stringify([label])) throw topicError('memory-readback-failed', 'Merged page did not read back. Source indexes and pages were kept.');
      await retireSources(merge.sources, shown, `Merged into page ${merge.target}`);
      await journal({ ...evidence, state: 'writing' });
    }
    for (const dedupe of global) {
      const created = await journal.mutate(() => archive.createPage({ title: 'Shared knowledge', body: dedupe.body, labels: ['global'] }));
      const shown = await archive.show(created.number);
      if (isRetiredDiscussion(shown) || shown.title !== 'Shared knowledge' || shown.body !== dedupe.body
        || JSON.stringify(managedLabels(shown)) !== JSON.stringify(['global'])) throw topicError('memory-readback-failed', 'Global page did not read back. Project indexes and pages were kept.');
      await recordOwnedPage(home, opt.repository, shown);
      await retireSources(dedupe.sources, shown, `Shared knowledge in page ${shown.number}`);
      await journal({ ...evidence, state: 'writing' });
    }
    for (const item of retire) {
      await retireSources([item.page], null, item.reason);
      await journal({ ...evidence, state: 'writing' });
    }
    await journal({ ...evidence, state: 'complete' });
    await batch.advance();
    return { state: 'complete', merged: merges.reduce((n, merge) => n + merge.sources.length, 0), retired: retire.length + retiredIndexes.size,
      labels: labels.length, global: global.length, ...progress, mapping: `native/memory-archive/${run}.json` };
  });
}
