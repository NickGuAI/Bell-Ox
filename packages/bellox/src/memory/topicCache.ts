/** Controller-owned page copies. Native seats need only their existing read tools. */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { configuredArchive, readArchiveConfig, type ArchiveCommandIO, type ArchiveConfig } from '../archive/command.js';
import { isRetiredDiscussion, type ArchiveDiscussion, type createArchive } from '../archive/index.js';
import { checkText } from '../backup/snapshot.js';
import { missingNativeFile, nativeDirectory, nativeRegular, readNativeFile, writeNativeFile } from '../native/nativeMemoryFiles.js';
import { NativeError } from '../native/store.js';
import { rolePaths } from './roles.js';
import { managedMemoryLines, sourceLines } from './topics.js';

export const TOPIC_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CACHE_LIMIT = 1024 * 1024;
const INDEX = /^- UWA #([1-9]\d*) \| [^\r\n|]+ \| covers: [^\r\n]+\r?$/gm;
const fail = () => new NativeError('memory-topic-unavailable', 'An indexed archive page is unavailable or outside this seat’s authorization. No native turn was started. Refresh the page or restore its source memory before retrying.');
const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const managed = (page: Pick<ArchiveDiscussion, 'labels'>) => (page.labels ?? []).filter(label => /^(?:pm\/|global$)/.test(label));

export function topicCachePath(home: string, roleId: string, number: number): string {
  if (!Number.isSafeInteger(number) || number < 1) throw fail();
  return join(rolePaths(home, roleId).root, 'agentcontext', 'uwa', `page-${number}.md`);
}

/** Index titles and summaries remain local. Only the numeric reference is used remotely. */
export function indexedTopicNumbers(memory: { working: string; longTerm: string }): number[] {
  const numbers = new Set<number>();
  for (const text of [memory.working, memory.longTerm]) {
    const protectedLines = managedMemoryLines(text);
    const eligible = sourceLines(text).filter((_, i) => !protectedLines.has(i + 1)).join('');
    for (const match of eligible.matchAll(INDEX)) {
      const number = Number(match[1]);
      if (!Number.isSafeInteger(number)) throw fail();
      numbers.add(number);
    }
  }
  return [...numbers].sort((a, b) => a - b);
}

function belongsToSeat(roleId: string, label: string): boolean {
  if (label === 'global') return true;
  if (roleId === 'oldblue' || !label.startsWith('pm/')) return false;
  const project = label.slice(3);
  return roleId === project || roleId === `pm-${digest(project)}`;
}

function authorization(config: ArchiveConfig, repository: string) {
  if (!config.owner || !config.repository || !config.category || !config.credentialName || !config.googleAccount
    || !config.memory || config.memory.repository.toLowerCase() !== repository.toLowerCase()
    || `${config.owner}/${config.repository}`.toLowerCase() !== repository.toLowerCase()) throw fail();
  // The receipt changes with account, category or credential selection without
  // exposing those settings in the readable page or its metadata.
  return { labels: config.memory.labels, binding: digest(JSON.stringify([
    config.owner, config.repository, config.category, config.credentialName, config.googleAccount,
  ])) };
}

function pageText(page: ArchiveDiscussion): string {
  const result = `# UWA #${page.number}: ${page.title}\n\nSource: ${page.url}\nLabels: ${(page.labels ?? []).join(', ')}\n\n${page.body}\n`;
  try { checkText(Buffer.from(result, 'utf8')); } catch { throw fail(); }
  if (Buffer.byteLength(result, 'utf8') > CACHE_LIMIT) throw fail();
  return result;
}

async function validated(home: string, roleId: string, repository: string, page: ArchiveDiscussion) {
  const path = topicCachePath(home, roleId, page.number);
  const config = await readArchiveConfig(home);
  const opt = authorization(config, repository), labels = managed(page);
  if (typeof page.url !== 'string' || typeof page.title !== 'string' || !page.title.trim() || typeof page.body !== 'string'
    || labels.length !== 1 || !opt.labels.includes(labels[0]!) || !belongsToSeat(roleId, labels[0]!)
    || isRetiredDiscussion(page) || page.url.toLowerCase() !== `https://github.com/${repository}/discussions/${page.number}`.toLowerCase()
  ) throw fail();
  const root = rolePaths(home, roleId).root;
  await nativeDirectory(join(root, 'agentcontext'));
  const folder = join(root, 'agentcontext', 'uwa');
  await nativeDirectory(folder).catch(error => { if (!missingNativeFile(error)) throw error; });
  for (const file of [path, path.replace(/\.md$/, '.json')]) {
    await nativeRegular(file).catch(error => { if (!missingNativeFile(error)) throw error; });
  }
  return { path, folder, text: pageText(page), binding: opt.binding, label: labels[0]! };
}

/** The same complete checks as writing, without creating directories or files. */
export async function validateTopicCache(home: string, roleId: string, repository: string, page: ArchiveDiscussion): Promise<void> {
  await validated(home, roleId, repository, page);
}

async function readOnly(path: string): Promise<void> {
  await nativeRegular(path);
  const before = await lstat(path);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.dev !== before.dev || info.ino !== before.ino
      || (process.getuid && info.uid !== process.getuid())) throw fail();
    await file.chmod(0o400);
  } finally { await file.close(); }
}

/** Call only after verified archive readback, before publishing any local index. */
export async function writeTopicCache(home: string, roleId: string, repository: string, page: ArchiveDiscussion): Promise<string> {
  const value = await validated(home, roleId, repository, page);
  await nativeDirectory(value.folder, true, true);
  const receipt = { version: 1, number: page.number, repository: repository.toLowerCase(), binding: value.binding,
    label: value.label, digest: digest(value.text), checkedAt: Date.now() };
  await writeNativeFile(value.path, value.text);
  await readOnly(value.path);
  const metadata = value.path.replace(/\.md$/, '.json');
  await writeNativeFile(metadata, `${JSON.stringify(receipt)}\n`);
  await readOnly(metadata);
  return value.path;
}

export async function removeTopicCache(home: string, roleId: string, number: number): Promise<void> {
  const path = topicCachePath(home, roleId, number);
  for (const file of [path, path.replace(/\.md$/, '.json')]) {
    try { await nativeDirectory(join(rolePaths(home, roleId).root, 'agentcontext', 'uwa')); await nativeRegular(file); await unlink(file); }
    catch (error) { if (!missingNativeFile(error)) throw error; }
  }
}

async function fresh(home: string, roleId: string, number: number, repository: string, binding: string, labels: string[], now: number): Promise<boolean> {
  const path = topicCachePath(home, roleId, number);
  let metadata: unknown;
  try { metadata = JSON.parse((await readNativeFile(path.replace(/\.md$/, '.json'), 4096)).toString('utf8')); }
  catch (error) { if (missingNativeFile(error) || error instanceof SyntaxError) return false; throw error; }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  const value = metadata as Record<string, unknown>;
  if (value.version !== 1 || value.number !== number || value.repository !== repository.toLowerCase() || value.binding !== binding
    || typeof value.label !== 'string' || !labels.includes(value.label) || !belongsToSeat(roleId, value.label)
    || typeof value.digest !== 'string' || typeof value.checkedAt !== 'number'
    || now < value.checkedAt || now - value.checkedAt >= TOPIC_CACHE_MAX_AGE_MS) return false;
  try {
    const bytes = await readNativeFile(path, CACHE_LIMIT);
    checkText(bytes);
    return digest(bytes.toString('utf8')) === value.digest;
  } catch (error) { if (missingNativeFile(error)) return false; throw error; }
}

export interface TopicCacheIO extends ArchiveCommandIO {
  /** Trusted offline seams, not configuration or command options. */
  archive?: Pick<ReturnType<typeof createArchive>, 'identity' | 'show'>;
  now?: () => number;
}

/** The controller calls this before its provider. It never starts a provider. */
export async function refreshIndexedTopicCache(home: string, roleId: string, label: string,
  memory: { working: string; longTerm: string }, io: TopicCacheIO = {}): Promise<void> {
  const numbers = indexedTopicNumbers(memory);
  if (!numbers.length) return;
  if (!belongsToSeat(roleId, label) || (roleId === 'oldblue' && label !== 'global')) throw fail();
  const config = await readArchiveConfig(home);
  const repository = `${config.owner}/${config.repository}`, opt = authorization(config, repository);
  const now = io.now?.() ?? Date.now();
  const pending: number[] = [];
  for (const number of numbers) if (!await fresh(home, roleId, number, repository, opt.binding, opt.labels, now)) pending.push(number);
  if (!pending.length) return;
  try {
    const archive = io.archive ?? await configuredArchive(home, io, config.memory);
    await archive.identity();
    for (const number of pending) {
      const page = await archive.show(number);
      if (page.number !== number) throw fail();
      await writeTopicCache(home, roleId, repository, page);
    }
  } catch {
    // A failed refresh cannot silently fall back to stale details or start a seat.
    throw fail();
  }
}
