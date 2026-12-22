import { lstat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { nativeDirectory, readNativeFile, missingNativeFile, writeNativeFile } from './nativeMemoryFiles.js';
import { NativeError, validateProjectId } from './store.js';

const text = (max: number) => z.string().trim().min(1).max(max).refine(value => !value.includes('\0'));
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
export const archiveEvidence = z.object({
  conclusion: text(16000), evidence: z.array(text(2000)).min(1).max(20),
  check: text(8000), applicability: text(4000), limits: text(4000),
}).strict();
export const archiveApproval = z.object({
  id, customerId: id, hubId: text(256), account: z.string().regex(/^[^\s@\p{C}]{1,128}@[^\s@\p{C}]{1,125}$/u), projectId: id,
  credentialFolderId: text(256), routeTabId: text(256),
  identity: z.object({ repositoryId: text(256), categoryId: text(256) }).strict(),
  provider: z.enum(['codex', 'claude']), pmThreadId: text(256),
  path: text(4096).refine(isAbsolute),
  source: z.object({ commentId: text(256), postId: text(256), tabId: text(256), anchorId: text(256), author: text(4096),
    // Preserve the exact request, including whitespace, for the binding check.
    content: z.string().min(1).max(65536),
  }).strict(),
  archive: z.object({
    owner: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/),
    repository: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/).refine(v => v !== '.' && v !== '..'),
    category: z.string().regex(/^[\p{L}\p{N} _&-]{1,100}$/u),
    credentialName: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/),
  }).strict(),
  query: text(500).refine(v => /^[\p{L}\p{N} ]+$/u.test(v.normalize('NFKC')) && !/\b(?:AND|OR|NOT)\b/i.test(v)),
  // Absence means reads only. This projection is written verbatim; a model may
  // neither invent a question nor turn a source comment into an archive post.
  question: z.object({ title: text(256), question: text(16000), constraints: text(16000), evidenceRequired: text(16000) }).strict().optional(),
}).strict();
export type ArchiveApproval = z.infer<typeof archiveApproval>;
// Permission to HOLD explicitly marked requests, never permission to disclose.
export const archiveIntake = archiveApproval.pick({ hubId: true, account: true, projectId: true,
  provider: true, pmThreadId: true, path: true, routeTabId: true }).strict();
export type ArchiveIntake = z.infer<typeof archiveIntake>;
export const archiveRequested = (content: string) => /^\[UWA\](?:[ \t]|\r?\n)/.test(content);
export const archiveTopicInvalidated = (blocked?: string) => !!blocked && (blocked.startsWith('archive-topic-') || blocked.startsWith('owner-identity-')
    || ['source-changed', 'route-changed', 'access-changed', 'owner-mismatch', 'provider-mismatch', 'thread-mismatch',
      'archive-scope', 'archive-binding-changed', 'archive-credential-scope', 'hub-recovery-required',
      'unsafe-watch-state', 'unsafe-path', 'invalid-record'].includes(blocked));

export const archiveTopicName = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).max(40);
export const topicRequested = (content: string) => /^\[UWA:([^\]\r\n]{1,128})\](?:[ \t]|\r?\n)/.exec(content)?.[1];
export const archiveTopic = archiveApproval.omit({ source: true }).extend({
  name: archiveTopicName,
  ownerIdentity: z.object({ account: archiveApproval.shape.account, user: z.string().regex(/^users\/[0-9]+$/) }).strict(),
  notBefore: z.number().int().nonnegative(),
  excludedSources: z.array(z.object({ commentId: text(256), postId: text(256) }).strict()).max(10000),
}).strict();
export type ArchiveTopic = z.infer<typeof archiveTopic>;
// Receipts pin executable authority, without copying the entire old-post list
// into every future job. That exclusion list is consulted only at first intake.
export const archiveTopicGrant = archiveTopic.omit({ excludedSources: true }).strict();
export const topicGrant = (topic: ArchiveTopic) => archiveTopicGrant.parse(Object.fromEntries(
  Object.entries(topic).filter(([key]) => key !== 'excludedSources')));

/** A single bounded topic is granted locally; comments never create or update it. */
export async function readArchiveTopic(home: string, projectId: string): Promise<ArchiveTopic | undefined> {
  validateProjectId(projectId);
  const file = join(home, 'native', 'archive-topics', `${projectId}.json`);
  try {
    if (((await lstat(file)).mode & 0o077) !== 0) return archiveFailure();
    const parsed = z.object({ version: z.literal(1), topic: archiveTopic.optional() }).strict()
      .parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readNativeFile(file, 1024 * 1024))));
    if (parsed.topic && parsed.topic.projectId !== projectId) return archiveFailure();
    return parsed.topic;
  } catch (error) {
    if (missingNativeFile(error)) return undefined;
    return archiveFailure();
  }
}
export async function writeArchiveTopic(home: string, projectId: string, topic?: ArchiveTopic) {
  validateProjectId(projectId);
  if (topic && topic.projectId !== projectId) return archiveFailure();
  const directory = join(home, 'native', 'archive-topics');
  await nativeDirectory(directory, true, true);
  await writeNativeFile(join(directory, `${projectId}.json`), JSON.stringify({ version: 1, ...(topic ? { topic: archiveTopic.parse(topic) } : {}) }));
}

export async function readArchiveIntake(home: string, projectId: string): Promise<ArchiveIntake | undefined> {
  validateProjectId(projectId);
  const file = join(home, 'native', 'archive-intake', `${projectId}.json`);
  try {
    if (((await lstat(file)).mode & 0o077) !== 0) return archiveFailure();
    const parsed = archiveIntake.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readNativeFile(file, 16384))));
    if (parsed.projectId !== projectId) return archiveFailure();
    return parsed;
  } catch (error) {
    if (missingNativeFile(error)) return undefined;
    return archiveFailure();
  }
}
export async function writeArchiveIntake(home: string, value: ArchiveIntake) {
  const parsed = archiveIntake.parse(value);
  const directory = join(home, 'native', 'archive-intake');
  await nativeDirectory(directory, true, true);
  await writeNativeFile(join(directory, `${parsed.projectId}.json`), JSON.stringify(parsed));
}
export const archiveReceipt = z.object({
  approval: archiveApproval,
  authorized: z.object({ approved: z.boolean() }).strict().optional(),
  searched: z.object({ number: z.number().int().positive().optional() }).strict().optional(),
  question: z.object({ number: z.number().int().positive(), url: text(2048) }).strict().optional(),
  workerStarted: z.boolean().optional(), review: text(65536).optional(), evidence: archiveEvidence.optional(),
  answer: z.object({ id: text(256), url: text(2048) }).strict().optional(),
  archiveAccepted: z.boolean().optional(), workerAccepted: z.boolean().optional(), reply: text(8000).optional(),
  citation: z.object({ question: text(2048), answer: text(2048) }).strict().optional(),
}).strict();

export const archiveFailure = (code = 'archive-scope'): never => {
  throw new NativeError(code, 'Native archive approval or evidence is missing, changed or unconfirmed. Keep the private receipt and reconcile with the local owner; no automatic archive retry is permitted.');
};

/** Written by the explicit owner authorization command, never a watched comment or model. */
export async function readArchiveApprovals(home: string, projectId: string): Promise<ArchiveApproval[]> {
  validateProjectId(projectId);
  const file = join(home, 'native', 'archive-approvals', `${projectId}.json`);
  try {
    const stat = await lstat(file);
    if ((stat.mode & 0o077) !== 0) return archiveFailure();
    const raw = await readNativeFile(file, 512 * 1024);
    const parsed = z.object({ version: z.literal(1), approvals: z.array(archiveApproval).max(100) }).strict()
      .parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
    const ids = new Set<string>(), sources = new Set<string>();
    for (const entry of parsed.approvals) {
      if (entry.projectId !== projectId) return archiveFailure();
      const source = JSON.stringify([entry.hubId, entry.source.commentId, entry.source.postId]);
      if (ids.has(entry.id) || sources.has(source)) return archiveFailure();
      ids.add(entry.id); sources.add(source);
      for (const other of parsed.approvals) {
        if (sameArchive(entry, other) && entry.customerId !== other.customerId) return archiveFailure();
        if (entry.projectId === other.projectId && !sameProjectScope(entry, other)) return archiveFailure();
      }
    }
    return parsed.approvals;
  } catch (error) {
    if (missingNativeFile(error)) return [];
    return archiveFailure();
  }
}

export function sameArchive(a: Pick<ArchiveApproval, 'archive'>, b: Pick<ArchiveApproval, 'archive'>): boolean {
  return `${a.archive.owner}/${a.archive.repository}`.toLowerCase() === `${b.archive.owner}/${b.archive.repository}`.toLowerCase();
}
export function sameProjectScope(a: Omit<ArchiveApproval, 'source'>, b: Omit<ArchiveApproval, 'source'>): boolean {
  return a.customerId === b.customerId && a.hubId === b.hubId && a.account === b.account
    && a.credentialFolderId === b.credentialFolderId && a.routeTabId === b.routeTabId
    && JSON.stringify(a.identity) === JSON.stringify(b.identity)
    && a.path === b.path && a.provider === b.provider && a.pmThreadId === b.pmThreadId
    && JSON.stringify(a.archive) === JSON.stringify(b.archive);
}

/** Caller holds the existing Docs watch lock; this is configuration, not a delivery receipt. */
export async function writeArchiveApprovals(home: string, projectId: string, approvals: ArchiveApproval[]) {
  validateProjectId(projectId);
  if (approvals.length > 100 || approvals.some(a => a.projectId !== projectId)) return archiveFailure();
  const parsed = approvals.map(a => archiveApproval.parse(a));
  const directory = join(home, 'native', 'archive-approvals');
  await nativeDirectory(directory, true, true);
  await writeNativeFile(join(directory, `${projectId}.json`), JSON.stringify({ version: 1, approvals: parsed }));
}
