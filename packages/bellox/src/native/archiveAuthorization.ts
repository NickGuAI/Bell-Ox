import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { belloxHome } from '../artifacts/record.js';
import { readHub } from '../google/hub.js';
import { readAllowedAuthors } from '../google/access.js';
import { createGwscli, type Gwscli } from '../google/gwscli.js';
import { archiveApproval, archiveFailure, readArchiveApprovals, sameArchive, sameProjectScope, writeArchiveApprovals, type ArchiveApproval } from './archiveApproval.js';
import { archiveGoogleSelection, createNativeArchive } from './archiveConnection.js';
import { assertArchiveProjection } from './archiveProjection.js';
import { agentPost, allowedPost, anchors, array, authorBinding, openThread, postId, posts, publicText, record, string, tabs } from './deliveryGoogle.js';
import { withDeliveryStore } from './deliveryStore.js';
import { readNativeFile } from './nativeMemoryFiles.js';
import { NativeError, readSession, validateProjectId, workspace } from './store.js';

export const ARCHIVE_AUTHORIZATION_HELP = `bellox archive: authorize the native Workspace journey

  bellox archive requests --project PROJECT [--json]
  bellox archive authorize --project PROJECT --file OWNER_PROJECTION.json [--json]
  bellox archive revoke --project PROJECT [--json]

Use bellox pm list for registered project IDs. requests reads the project's open,
unconsumed human posts. Copy the exact sourceText into your own projection file.
The file has only customerId, sourceText, archive (owner, repository, category,
credentialName), query and optionally question (title, question, constraints,
evidenceRequired). Omit question for read-only reuse. See docs/UWA.md.

authorize resolves the source, original PM and workspace itself, checks the
existing Google selection/credential, and pins the private repository and Q&A
identities. It saves local authorization only: no provider turn, Workspace post,
GitHub mutation, credential provisioning or account change. It never consumes or
edits a delivery receipt. It holds the watch lock while binding the source.
Already consumed or ambiguous text is refused; add a fresh Workspace request.
revoke removes this project's local authorizations, retaining delivery receipts.
The ordinary watcher is unchanged when no exact authorization exists.`;

const projection = archiveApproval.pick({ customerId: true, archive: true, query: true, question: true })
  .extend({ sourceText: z.string().min(1).max(32000) }).strict();
const usage = (): never => { throw new NativeError('usage', 'Use bellox archive requests|authorize|revoke --help.'); };
export async function handleArchiveAuthorization(args: readonly string[], io: {
  home?: string; google?: Gwscli; fetch?: typeof globalThis.fetch;
  print?: (text: string) => void; error?: (text: string) => void;
} = {}): Promise<number> {
  const print = io.print ?? console.log;
  try {
    let parsed;
    try { parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
      project: { type: 'string' }, file: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } }); } catch { return usage(); }
    const { values, positionals, tokens } = parsed;
    const options = tokens.filter(token => token.kind === 'option').map(token => token.name);
    if (new Set(options).size !== options.length || positionals.length !== 1
      || !['requests', 'authorize', 'revoke'].includes(positionals[0]!)) return usage();
    if (values.help) { print(values.json ? JSON.stringify({ help: ARCHIVE_AUTHORIZATION_HELP }) : ARCHIVE_AUTHORIZATION_HELP); return 0; }
    const action = positionals[0]!;
    if (!values.project || (action === 'authorize' ? !values.file : values.file !== undefined)) return usage();
    validateProjectId(values.project);
    const projectId = values.project, home = io.home ?? belloxHome();
    let requested: z.infer<typeof projection> | undefined;
    if (action === 'authorize') {
      try { requested = projection.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readNativeFile(values.file!, 128 * 1024)))); }
      catch { throw new NativeError('archive-input', 'Use the documented owner projection JSON; internal IDs and receipt fields are not accepted.'); }
      assertArchiveProjection({ query: requested.query, question: requested.question });
    }
    const hub = await readHub(home);
    if (!hub?.filled) return archiveFailure('archive-setup-required');
    const result = await withDeliveryStore(home, async store => {
      if (action === 'revoke') {
        await writeArchiveApprovals(home, projectId, []);
        return { projectId, revoked: true };
      }
      const google = io.google ?? createGwscli({ account: hub.account });
      if (google.account?.toLowerCase() !== hub.account.toLowerCase()) return archiveFailure();
      const state = await store.read(hub.id, hub.account);
      async function context() {
        const pm = await readSession(home, projectId), route = state.routes.find(r => r.projectId === projectId);
        if (!pm || !route?.tabId || pm.path !== route.path || pm.threadId !== route.threadId
          || (pm.provider ?? 'codex') !== (route.provider ?? 'codex') || await workspace(pm.path) !== pm.path) return archiveFailure();
        const currentHub = await readHub(home);
        if (currentHub?.id !== hub!.id || currentHub.account !== hub!.account || !currentHub.filled) return archiveFailure();
        const allowed = await readAllowedAuthors(home, google);
        if (!allowed.ok || allowed.value.hub.id !== hub!.id || allowed.value.hub.account !== hub!.account) return archiveFailure();
        const response = await google.call('docs', 'read_doc', { documentId: hub!.id, commentsIncluded: true });
        if (!response.ok) return archiveFailure('archive-source-unavailable');
        const raw = record(response.value), doc = record(raw.content);
        const comments = doc.comments ?? raw.commentThreads;
        if (!Array.isArray(doc.tabs) || !Array.isArray(comments)) return archiveFailure();
        const pages = [...tabs(doc.tabs)], at = anchors(doc);
        if (pages.filter(page => record(page.tabProperties).tabId === route.tabId).length !== 1) return archiveFailure();
        const projects = pages.filter(page => record(page.tabProperties).title === 'Projects');
        const sources: ArchiveApproval['source'][] = [];
        for (const thread of array(comments)) {
          const anchorId = string(thread.anchorId), tabId = at.get(anchorId);
          const inherited = projects.length === 1 && tabId === record(projects[0]!.tabProperties).tabId
            && state.requests.some(r => r.commentId === thread.commentId && r.targetProjectId === projectId
              && r.threadId === pm.threadId && r.path === pm.path && (r.provider ?? 'codex') === (pm.provider ?? 'codex'));
          if (!openThread(thread) || !tabId || (tabId !== route.tabId && !inherited)) continue;
          for (const post of posts(thread)) {
            if (!allowedPost(post, allowed.value.authors, allowed.value.ownerIdentity, allowed.value.owner) || agentPost(post)) continue;
            const content = string(post.content), commentId = string(thread.commentId), sourcePostId = postId(post);
            if (!commentId || !content.trim() || Buffer.byteLength(content) > 32000 || state.requests.some(r => r.commentId === commentId && r.postId === sourcePostId)) continue;
            sources.push({ commentId, postId: sourcePostId, tabId, anchorId, content, author: authorBinding(post, allowed.value.ownerIdentity) });
          }
        }
        return { pmThreadId: pm.threadId, path: pm.path, provider: pm.provider ?? 'codex', routeTabId: route.tabId, sources };
      }
      const current = await context();
      if (action === 'requests') return { projectId, requests: current.sources.map(source => ({
        sourceText: publicText(source.content) ? source.content : '[private text omitted; use your original Workspace text]',
        sourceUrl: `https://docs.google.com/document/d/${encodeURIComponent(hub.id)}/edit?tab=${encodeURIComponent(source.tabId)}&disco=${encodeURIComponent(source.commentId)}`,
      })) };
      const matches = current.sources.filter(source => source.content === requested!.sourceText);
      if (matches.length !== 1) return archiveFailure('archive-source-not-unique');
      const selection = await archiveGoogleSelection(home, hub.account);
      const connection = { account: hub.account, credentialFolderId: selection.folder.id, archive: requested!.archive };
      const identity = await createNativeArchive(home, connection, { google, fetch: io.fetch }).identity();
      const latest = await context();
      const source = latest.sources.find(candidate => JSON.stringify(candidate) === JSON.stringify(matches[0]));
      if (!source || current.pmThreadId !== latest.pmThreadId || current.provider !== latest.provider || current.path !== latest.path || current.routeTabId !== latest.routeTabId) return archiveFailure();
      await archiveGoogleSelection(home, hub.account, connection.credentialFolderId);
      const approval = archiveApproval.parse({ id: randomUUID(), customerId: requested!.customerId,
        hubId: hub.id, projectId, ...connection, identity, source,
        pmThreadId: latest.pmThreadId, provider: latest.provider, path: latest.path, routeTabId: latest.routeTabId,
        query: requested!.query, ...(requested!.question ? { question: requested!.question } : {}),
      });
      const existing = await readArchiveApprovals(home, projectId);
      for (const prior of [...existing, ...state.requests.flatMap(r => r.archive ? [r.archive.approval] : [])]) {
        if ((sameArchive(prior, approval) && prior.customerId !== approval.customerId)
          || (prior.projectId === projectId && !sameProjectScope(prior, approval))) return archiveFailure();
      }
      const prior = existing.find(a => a.source.commentId === source.commentId && a.source.postId === source.postId);
      if (prior) {
        if (JSON.stringify({ ...approval, id: prior.id }) !== JSON.stringify(prior)) return archiveFailure();
        return { projectId, authorized: true, approvalId: prior.id, reused: true };
      }
      await writeArchiveApprovals(home, projectId, [...existing, approval]);
      return { projectId, authorized: true, approvalId: approval.id, reused: false };
    });
    print(JSON.stringify(result)); return 0;
  } catch (error) {
    const code = error instanceof NativeError ? error.code : 'archive-authorization-failed';
    const message = code === 'usage' ? 'Use bellox archive requests|authorize|revoke --help.'
      : code === 'archive-source-not-unique' ? 'No unique unconsumed source text matches this project. Use archive requests, or add a fresh Workspace request. No receipt was edited.'
        : code === 'archive-private-output' ? 'Remove private material, mentions and notification references from the approved archive fields. Nothing was published.'
        : 'Archive authorization could not be confirmed. Check the existing project, Google selection, credential and private Q&A repository. No archive content or delivery receipt was written.';
    (args.includes('--json') ? print : io.error ?? console.error)(args.includes('--json') ? JSON.stringify({ code, error: message }) : message);
    return code === 'usage' ? 2 : 1;
  }
}
