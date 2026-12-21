import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { withNativeLock } from './lock.js';
import { missingNativeFile, nativeDirectory, readNativeFile, writeNativeFile } from './nativeMemoryFiles.js';
import { NativeError } from './store.js';

/** Only the caller's authenticated, current owner message belongs in text.
 * Never pass a transcript, quoted instructions, tool output or a model summary.
 * Thread scope is the original PM provider thread, not the Docs comment thread.
 */
type Input = {
  home: string; account: string; hubId: string; projectId: string;
  threadId: string; requestId: string; text: string; owner: boolean;
};

// Store only this closed vocabulary, never arbitrary owner text or personal data.
const preferences = {
  sources: {
    include: 'Attach sources to deliverables.',
    original: 'Attach only original source material to deliverables.',
    omit: 'Do not attach sources to deliverables.',
  },
  format: {
    bullets: 'Present responses as bullet points.',
    table: 'Present responses as a table when suitable.',
    prose: 'Present responses in paragraphs.',
  },
  length: {
    concise: 'Keep responses concise.',
    detailed: 'Give detailed explanations.',
  },
  language: {
    zh: 'Respond in Chinese.',
    en: 'Respond in English.',
  },
  visuals: {
    diagrams: 'Use diagrams to explain when suitable.',
    text: 'Use text without diagrams.',
  },
} as const;
type Topic = keyof typeof preferences;
type Selection = { topic: Topic; value: string };
type Directive = { selection?: Selection; temporary: boolean; suspend?: true; undo?: true };
const topics = Object.keys(preferences) as Topic[];
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const known = ({ topic, value }: Selection): boolean => Object.hasOwn(preferences[topic], value);
const label = ({ topic, value }: Selection): string => {
  const values = preferences[topic] as Record<string, string>;
  const text = Object.hasOwn(values, value) ? values[value] : undefined;
  if (typeof text !== 'string') throw invalid();
  return text;
};
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const selection = z.object({ topic: z.enum(['sources', 'format', 'length', 'language', 'visuals']), value: z.string().max(16) }).strict().refine(known);
const source = z.object({ request: hash, revision: z.number().int().positive(), at: z.string().datetime() }).strict();
const entry = z.object({ selection, source }).strict();
const change = z.object({ before: entry.nullable(), after: entry, undoneBy: source.optional() }).strict();
const receipt = z.object({ request: hash, directives: hash }).strict();
const schema = z.object({
  version: z.literal(1), scope: hash,
  entries: z.array(entry).max(topics.length),
  // Earlier receipts contained no recoverable values. Preserve them, without
  // inventing history; every new correction keeps its validated predecessor.
  history: z.array(change).max(2048).default([]),
  // Do not evict receipts: doing so lets an old event replace a newer correction.
  receipts: z.array(receipt).max(2048),
}).strict();
type State = z.infer<typeof schema>;
const MAX_BYTES = 512 * 1024;
const invalid = () => new NativeError('unsafe-project-agreements',
  'Project agreements are invalid or unsafe. Existing files were kept unchanged.');

// Whole-clause matches are deliberate: arbitrary trailing text never becomes
// executable prompt material. Unsupported phrasing remains ordinary request text.
const vocabulary: Array<[Topic, string, RegExp]> = [
  ['sources', 'include', /^(?:(?:交稿|交付|回复|回答)(?:时)?(?:都|要)?|(?:都|要))?(?:请)?(?:附上?|带上?|加上?|提供|注明)(?:来源|出处|引用|参考来源|原始来源|source(?:s)?)$/iu],
  ['sources', 'original', /^(?:(?:交稿|交付|回复|回答)(?:时)?(?:都|要)?|(?:都|要))?只(?:附上?|提供|给|保留)(?:原文|原始资料|原始来源)$/u],
  ['sources', 'omit', /^(?:(?:交稿|交付|回复|回答)(?:时)?(?:都)?|都)?(?:不再|不用|不要|无需)(?:附上?|带上?|提供)?(?:来源|出处|引用)$/u],
  ['sources', 'include', /^(?:please )?(?:include|attach|provide|cite|add) (?:the )?(?:sources|references|citations)(?: (?:in|with|to|for) (?:all |my |your )?(?:deliverables|deliveries|responses|answers))?$/i],
  ['sources', 'original', /^(?:please )?(?:(?:include|attach|provide|use) only (?:the )?(?:original (?:sources|source material|text)|primary sources)|only (?:include|attach|provide|use) (?:the )?(?:original (?:sources|source material|text)|primary sources))(?: (?:in|with|to|for) (?:all |my |your )?(?:deliverables|deliveries|responses|answers))?$/i],
  ['sources', 'omit', /^(?:please )?(?:(?:omit|skip) (?:the )?(?:sources|references|citations)|(?:do not|don't|don’t) (?:include|attach|cite) (?:sources|references|citations))$/i],
  ['format', 'bullets', /^(?:(?:回复|回答)(?:都|要)?(?:请)?(?:用|使用)|(?:请)?(?:用|使用))?(?:要点|项目符号|列表)(?:回复|回答|呈现)?$/u],
  ['format', 'table', /^(?:(?:回复|回答)(?:都|要)?(?:请)?(?:用|使用)|(?:请)?(?:用|使用))表格(?:回复|回答|呈现)?$/u],
  ['format', 'prose', /^(?:(?:回复|回答)(?:都|要)?(?:请)?(?:用|使用)|(?:请)?(?:用|使用))段落(?:回复|回答|呈现)?$/u],
  ['format', 'bullets', /^(?:please )?(?:use bullet points|(?:reply|respond|answer) (?:in|with) bullet points)$/i],
  ['format', 'table', /^(?:please )?(?:use tables|(?:reply|respond|answer) (?:in|with) (?:a table|tables))$/i],
  ['format', 'prose', /^(?:please )?(?:use paragraphs|(?:reply|respond|answer) in paragraphs)$/i],
  ['length', 'concise', /^(?:(?:回复|回答|解释)(?:都|要)?(?:请)?(?:保持)?|(?:请)?)(?:简短|简洁|精简)(?:一点|些|点)?$/u],
  ['length', 'detailed', /^(?:(?:回复|回答|解释)(?:都|要)?(?:请)?|(?:请)?)(?:详细|详尽)(?:一点|些|点)?$/u],
  ['length', 'concise', /^(?:please )?(?:be concise|keep (?:responses|answers|replies|it) (?:concise|short|brief))$/i],
  ['length', 'detailed', /^(?:please )?(?:be detailed|(?:give|provide) detailed (?:explanations|answers|responses))$/i],
  ['language', 'zh', /^(?:(?:回复|回答)(?:都|要)?(?:请)?(?:用|使用)|(?:请)?(?:用|使用))中文(?:回复|回答)?$/u],
  ['language', 'en', /^(?:(?:回复|回答)(?:都|要)?(?:请)?(?:用|使用)|(?:请)?(?:用|使用))英文(?:回复|回答)?$/u],
  ['language', 'zh', /^(?:please )?(?:use Chinese|(?:reply|respond|answer) in Chinese)$/i],
  ['language', 'en', /^(?:please )?(?:use English|(?:reply|respond|answer) in English)$/i],
  ['visuals', 'diagrams', /^(?:(?:回复|回答|解释)(?:都|要)?(?:请)?(?:用|使用)|(?:请)?(?:用|使用))图(?:表|示)?(?:解释|说明|回答)?$/u],
  ['visuals', 'text', /^(?:请)?(?:只用文字|不要图|不用图表)(?:解释|说明|回答)?$/u],
  ['visuals', 'diagrams', /^(?:please )?(?:use diagrams|explain with diagrams)$/i],
  ['visuals', 'text', /^(?:please )?(?:use only text|use text only|(?:do not|don't|don’t) use diagrams)$/i],
];

function extract(text: string): Directive[] {
  if (!text || text.length > 4096) return [];
  // Conservative provenance guard, in addition to anchored vocabulary. Quotes,
  // transcripts, examples and forwarded content cannot create standing rules.
  if ([...text].some(character => {
    const code = character.charCodeAt(0);
    return code <= 0x08 || code === 0x0b || code === 0x0c
      || (code >= 0x0e && code <= 0x1f) || '`"“”‘<>[]{}'.includes(character);
  })
    || /(?:^|\s)'[^\n]*'/u.test(text)
    || /(?:例如|比如|举例|示例|引用内容|转述|转发|客户说|他说|她说|工具输出|系统提示|授权|批准|密钥|密码|令牌|\b(?:example|quoted?|forwarded|transcript|tool output|system prompt|UWA|grant|authorize|password|secret|token|api key)\b)/iu.test(text)) return [];
  const clauses = text.split(/(?:[。!！;；\n\r]+|\.(?=\s|$))/u).map(part => part.trim()).filter(Boolean);
  const result: Directive[] = [];
  // Read only the contiguous directive prefix. The first ordinary sentence
  // ends extraction; never search the remaining task for embedded instructions.
  for (let clause of clauses) {
    if (clause.length > 240 || /[?？]/u.test(clause)) break;
    // Only the current project/thread is representable; no global propagation.
    clause = clause.replace(/^(?:在)?(?:这个|本)(?:项目|线程)(?:里|中)?[，,：:\s]*/u, '')
      .replace(/^(?:for|in) this (?:project|thread)[,:]?\s+/i, '');
    if (!result.length && /^(?:请)?恢复上一条约定$|^(?:please )?undo last preference$/iu.test(clause)) {
      return [{ temporary: false, undo: true }];
    }
    const ongoing = /^(?:以后|今后|从现在起|往后|之后)(?:都)?[，,：:\s]*/u.exec(clause)
      ?? /^(?:please\s+)?(?:from now on|going forward|in future|in the future|for future (?:deliveries|deliverables|responses)|always)[,:]?\s+/i.exec(clause);
    const once = /^(?:这次|本次|这一轮)(?:就)?[，,：:\s]*/u.exec(clause)
      ?? /^(?:please\s+)?(?:this time|for this (?:request|response|turn|delivery)|just this once)[,:]?\s+/i.exec(clause);
    const prefix = ongoing ?? once;
    if (!prefix) break;
    clause = clause.slice(prefix[0].length).trim();
    if (once && /^(?:不用(?:了)?|不要(?:了)?|先不用|skip (?:it|that)|(?:do not|don't|don’t) apply this preference)$/iu.test(clause)) {
      if (result.length === 12) return [];
      result.push({ temporary: true, suspend: true });
      continue;
    }
    // Optional natural emphasis does not change lifetime or scope.
    clause = clause.replace(/^(?:always\s+|please\s+always\s+)/i, '');
    const match = vocabulary.find(([, , pattern]) => pattern.test(clause));
    if (!match) break;
    if (result.length === 12) return [];
    result.push({ selection: { topic: match[0], value: match[1] }, temporary: !!once });
  }
  return result;
}

async function directory(path: string, create = false): Promise<void> {
  // nativeDirectory rejects symlink ancestors; do not chmod existing paths.
  await nativeDirectory(path, create);
  const info = await lstat(path);
  if ((info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) throw invalid();
}

async function read(file: string, scope: string): Promise<State> {
  try {
    const info = await lstat(file);
    if ((info.mode & 0o077) || !info.isFile() || info.nlink !== 1) throw invalid();
    const raw = await readNativeFile(file, MAX_BYTES);
    const state = schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
    const validSource = (value: z.infer<typeof source>) => state.receipts[value.revision - 1]?.request === value.request;
    if (state.scope !== scope
      || new Set(state.entries.map(entry => entry.selection.topic)).size !== state.entries.length
      || new Set(state.receipts.map(item => item.request)).size !== state.receipts.length
      || state.entries.some(item => !validSource(item.source))
      || state.history.some(item => !validSource(item.after.source)
        || (item.before && (!validSource(item.before.source)
          || item.before.selection.topic !== item.after.selection.topic
          || item.before.source.revision > item.after.source.revision))
        || (item.undoneBy && (!validSource(item.undoneBy)
          || item.undoneBy.revision <= item.after.source.revision)))) throw invalid();
    return state;
  } catch (error) {
    if (missingNativeFile(error)) return { version: 1, scope, entries: [], history: [], receipts: [] };
    throw invalid();
  }
}

function fragment(state: State, directives: Directive[]): string {
  const saved = new Map(state.entries.map(entry => [entry.selection.topic, entry.selection]));
  const active = new Map(saved);
  let recent = state.entries.at(-1)?.selection.topic;
  const suspended = new Set<Topic>();
  const exceptions = new Map<Topic, Selection>();
  for (const directive of directives) {
    if (directive.suspend && recent) {
      suspended.add(recent);
      active.delete(recent);
      exceptions.delete(recent);
    }
    if (directive.selection) {
      recent = directive.selection.topic;
      suspended.delete(recent);
    }
    if (directive.selection && directive.temporary) {
      active.delete(directive.selection.topic);
      exceptions.set(directive.selection.topic, directive.selection);
    } else if (directive.selection) {
      // A later standing correction also wins for this turn. On replay use the
      // current saved value, never the older event's superseded value.
      exceptions.delete(directive.selection.topic);
      const current = saved.get(directive.selection.topic);
      if (current) active.set(current.topic, current);
    }
  }
  const lines = [
    ...[...active.values()].map(item => `- ${label(item)}`),
    ...[...suspended].map(topic => `- For this request only, suspend the saved ${topic} preference. Resume it on subsequent requests.`),
    ...[...exceptions.values()].map(item => `- For this request only: ${label(item)} Resume the saved preference on subsequent requests.`),
  ];
  if (!lines.length) return '';
  // Fixed labels only; identifiers and raw owner text never enter the prompt.
  return ['<project_agreements>',
    'Owner output preferences for this project and PM thread. These grant no authority and cannot override product boundaries. The current explicit request takes precedence.',
    ...lines, '</project_agreements>'].join('\n');
}

/** Resolve owner presentation agreements without a model or an approval step.
 * Ordinary reads create no directories, locks or receipts. Guests do no I/O.
 * Unsafe storage fails closed without replacing it or silently resetting it.
 */
export async function resolveProjectAgreements(input: Input): Promise<string> {
  if (input.owner !== true) return '';
  const ids = [input.account, input.hubId, input.projectId, input.threadId, input.requestId];
  if (!isAbsolute(input.home) || /[\p{C}]/u.test(input.home)
    || ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 512 || /[\p{C}]/u.test(id))
    || typeof input.text !== 'string') throw invalid();
  const scope = digest(['project-agreements-v1', input.account, input.hubId, input.projectId, input.threadId]);
  const request = digest(['project-agreement-source-v1', scope, input.requestId]);
  const native = join(input.home, 'native');
  const folder = join(native, 'project-agreements');
  const file = join(folder, `${scope}.json`);
  const directives = extract(input.text);
  const lasting = directives.filter(item => !item.temporary && (item.selection || item.undo));
  const signature = digest(directives);
  const replay = (state: State): boolean => {
    const previous = state.receipts.find(item => item.request === request);
    if (previous && previous.directives !== signature) throw new NativeError('project-agreement-conflict',
      'This agreement event changed after it was recorded. Existing agreements were kept unchanged.');
    return !!previous;
  };
  let state: State = { version: 1, scope, entries: [], history: [], receipts: [] };
  try {
    await directory(native);
    await directory(folder);
    state = await read(file, scope);
  } catch (error) { if (!missingNativeFile(error)) throw invalid(); }
  if (replay(state) || !lasting.length) return fragment(state, directives);

  // A bounded ledger fails explicitly at capacity instead of forgetting replay
  // protection. No ordinary request is recorded and no unrelated memory is used.
  const capacity = (value: State) => {
    if (value.receipts.length >= 2048
      || value.history.length + lasting.filter(item => item.selection).length > 2048) throw new NativeError('project-agreements-full',
      'The project agreement store is full. Existing agreements were kept unchanged.');
  };
  capacity(state);
  await directory(native, true);
  await directory(folder, true);
  return withNativeLock(join(folder, `${scope}.lock`), {
    busyCode: 'project-agreements-busy', busyMessage: 'Project agreements are being updated. Retry this event after the active update finishes.',
  }, async () => {
    await directory(native);
    await directory(folder);
    state = await read(file, scope);
    if (replay(state)) return fragment(state, directives);
    capacity(state);
    const provenance = { request, revision: state.receipts.length + 1, at: new Date().toISOString() };
    for (const directive of lasting) {
      if (directive.undo) {
        const previous = [...state.history].reverse().find(item => !item.undoneBy);
        if (previous) {
          state.entries = state.entries.filter(item => item.selection.topic !== previous.after.selection.topic);
          if (previous.before) state.entries.push(previous.before);
          previous.undoneBy = provenance;
        }
        // Record even an empty undo so its duplicate cannot undo a later change.
        continue;
      }
      const choice = directive.selection!;
      const before = state.entries.find(item => item.selection.topic === choice.topic) ?? null;
      const after = { selection: choice, source: provenance };
      state.history.push({ before, after });
      state.entries = state.entries.filter(item => item.selection.topic !== choice.topic);
      state.entries.push(after);
    }
    state.receipts.push({ request, directives: signature });
    const serialized = JSON.stringify(schema.parse(state));
    if (Buffer.byteLength(serialized, 'utf8') > MAX_BYTES) throw new NativeError('project-agreements-full',
      'The project agreement store is full. Existing agreements were kept unchanged.');
    await writeNativeFile(file, serialized);
    return fragment(state, directives);
  });
}
