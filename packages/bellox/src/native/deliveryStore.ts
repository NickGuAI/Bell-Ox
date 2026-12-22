import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { NativeError } from './store.js';
import { withNativeLock } from './lock.js';
import { archiveIntake, archiveReceipt, archiveTopicGrant } from './archiveApproval.js';
import { projectAgreementDecisionSchema } from './projectAgreements.js';
import { workflowSchema } from './projectWorkflow.js';
import { projectRecordBinding, projectRecordReceipt } from './projectRecords.js';

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
const text = z.string().min(1).max(65536);
// Records written before provider selection existed always belonged to Codex.
const provider = z.enum(['codex', 'claude']).optional();
const plan = z.discriminatedUnion('action', [
  z.object({ action: z.literal('project'), projectId: id, title: z.string().trim().min(1).max(100), reply: text, agreement: projectAgreementDecisionSchema.optional() }).strict(),
  z.object({ action: z.literal('reply'), reply: text, agreement: projectAgreementDecisionSchema.optional() }).strict(),
]);
export const projectPlan = plan;
const route = z.object({ pmRecord: projectRecordBinding.optional(), projectId: id, title: text, tabId: id.optional(), tabCreating: z.boolean().optional(), tabCreatingParentId: id.optional(), provider, threadId: text, path: text }).strict();
// Archive continuation carries no freeform PM/context prose into a fields-only worker.
export const archiveCorrections = z.array(z.object({
  field: z.enum(['conclusion', 'evidence', 'check', 'applicability', 'limits']),
  issue: z.enum(['missing', 'unsupported', 'incorrect', 'out-of-scope', 'invalid-format']),
}).strict()).min(1);
const request = z.object({
  id: z.string().uuid(), commentId: text, postId: text, tabId: text, content: text,
  projectId: id.optional(), targetProjectId: id.optional(), projectsSource: z.boolean().optional(),
  anchorId: text.optional(), author: text.optional(), replyPostId: text.optional(),
  provider, threadId: text, path: text.optional(), pending: text.optional(), plan: plan.optional(),
  decision: z.object({ action: z.literal('reply'), taskId: text, accepted: z.boolean(), reply: text, agreement: projectAgreementDecisionSchema.optional() }).strict().optional(),
  backlog: z.object({ phase: z.enum(['reserved', 'prepared', 'returned']),
    threadId: text.optional(), evidence: z.string().min(1).max(24000).optional(),
    error: z.string().max(80).optional(),
  }).strict().optional(),
  brief: text.optional(), projectReady: z.boolean().optional(), tabReady: z.boolean().optional(),
  workerError: text.optional(), workerStarted: z.boolean().optional(), review: text.optional(), accepted: z.boolean().optional(),
  reply: text.optional(), posted: text.optional(), outcomeRecorded: z.boolean().optional(),
  agreement: projectAgreementDecisionSchema.optional(), workflow: workflowSchema.optional(), projectRecord: projectRecordReceipt.optional(),
  archiveRevision: z.object({ id: z.string(), brief: text, corrections: archiveCorrections }).strict().optional(),
  archiveRound: z.number().int().nonnegative().optional(),
  archivePlan: z.object({ provider: z.enum(['codex', 'claude']), review: z.enum(['self', 'independent']),
    reviewReason: text, reviewProvider: z.enum(['codex', 'claude']).optional() }).strict().optional(),
  archiveReviewer: z.object({ taskId: text, round: z.number().int().nonnegative().optional(), revision: z.object({ id: text, brief: text, corrections: archiveCorrections }).strict().optional(), result: text.optional(), review: text.optional(), accepted: z.boolean().optional() }).strict().optional(),
  archive: archiveReceipt.optional(),
  archiveHold: archiveIntake.optional(),
  archiveTopic: z.object({ name: z.string().min(1).max(128), createdTime: z.string(), grant: archiveTopicGrant.optional() }).strict().optional(),
  archiveBlocked: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/).optional(),
}).strict();
const schema = z.object({ version: z.literal(1), hubId: text, account: text,
  accessSyncAt: z.number().int().nonnegative().optional(),
  routes: z.array(route), requests: z.array(request),
}).strict();
export type DeliveryState = z.infer<typeof schema>;
export type DeliveryRequest = z.infer<typeof request>;
export type DeliveryRoute = z.infer<typeof route>;

const failure = () => new NativeError('unsafe-watch-state', 'Docs watch state must be private, owned, valid regular files. Keep the state for inspection.');
async function directory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077)
    || (process.getuid && stat.uid !== process.getuid())) throw failure();
}
async function read(path: string): Promise<string | undefined> {
  let file;
  try { file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw failure(); }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024 || (stat.mode & 0o077)
      || (process.getuid && stat.uid !== process.getuid())) throw failure();
    return await file.readFile('utf8');
  } finally { await file.close(); }
}
export async function withDeliveryStore<T>(home: string, action: (store: {
  read: (hubId: string, account: string) => Promise<DeliveryState>;
  save: (state: DeliveryState) => Promise<void>;
}) => Promise<T>): Promise<T> {
  const folder = join(home, 'native');
  await directory(folder);
  const lock = join(folder, 'docs-watch.lock');
  const file = join(folder, 'docs-watch.json');
  return withNativeLock(lock, { busyCode: 'watch-busy', busyMessage: 'Docs watch is busy or its previous lock owner is uncertain. Retry after the active pass finishes. Keep uncertain lock and delivery records for reconciliation; never remove a live lock.' }, async () => {
    return await action({
      async read(hubId, account) {
        const raw = await read(file);
        if (raw === undefined) return { version: 1, hubId, account, routes: [], requests: [] };
        let state: DeliveryState;
        try { state = schema.parse(JSON.parse(raw)); } catch { throw failure(); }
        if (state.hubId !== hubId || state.account !== account
          || new Set(state.routes.map(r => r.projectId)).size !== state.routes.length
          || new Set(state.routes.flatMap(r => r.tabId ? [r.tabId] : [])).size !== state.routes.filter(r => r.tabId).length
          || new Set(state.requests.map(r => JSON.stringify([r.commentId, r.postId]))).size !== state.requests.length
          || new Set(state.requests.map(r => r.id)).size !== state.requests.length) throw failure();
        return state;
      },
      async save(state) {
        schema.parse(state);
        const temporary = `${file}.${randomUUID()}.tmp`;
        const out = await open(temporary, 'wx', 0o600);
        try { await out.writeFile(JSON.stringify(state)); await out.sync(); } finally { await out.close(); }
        await rename(temporary, file);
      },
    });
  });
}
