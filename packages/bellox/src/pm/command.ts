import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { MessageContentSchema } from '@happyherd/wire';
import { belloxHome } from '../artifacts/record.js';
import { parseCommanderIdentity } from '../agentContext/commanderContext';
import { ensureProjectManagerRole, projectManagerName } from '../agentContext/projectManager';
import { readRoleMemory } from '../memory/roles.js';
import type { Gwscli } from '../google/gwscli.js';
import { readHub, type SavedHub } from '../google/hub.js';
import { archiveProjectManagerTab, createProjectManagerTab, type ProjectManagerHub } from './hub.js';
import { projectManagerPath, readProjectManager, readProjectManagers, withProjectManagerLock, writeProjectManager, type ProjectManagerRecord } from './records.js';
import { archiveProjectManagerSession, assertProjectManagerProvider, createProjectManagerSession, inspectProjectManagerSession, resolveProjectManagerProject, ProjectManagerSessionError, type ProjectManagerSessionDependencies } from './sessions';

export const PM_HELP = `bellox pm - Project managers, their sessions, Hub tabs and memory

Usage:
  bellox pm list --legacy [--json]
  bellox pm create --project PROJECT_ID --path ABSOLUTE_PATH [--provider codex] [--json]
  bellox pm show <pm-id> --legacy [--json]
  bellox pm remove <pm-id> [--json]

The PM ID is its Project ID. Create reuses an active PM with the same settings.
PM providers: codex (default) and claude; both load the PM role and memory.
The Project, Hub, running daemon and account-control sign-in must already exist. The workspace
must be an existing directory. Create starts a persistent local session with
the Project's memory role; it sends no task. Give it work with session send or
a comment on its Hub tab.
List and show require --legacy for these integration PMs; plain list/show use native PMs.
List reads active local records. Show also reads memory and the latest task
among the session's 100 most recent messages when the daemon is available.
Remove stops and archives the session and its workers, disables its Hub tab's
routing, and keeps the tab's discussion, PM record and all memory. If create or
remove is interrupted, run remove again before creating a replacement. Existing
role instructions and memory are preserved. The role name must be <Project name> PM
and its workspace must match. Update those retained fields before recreating
a PM after a Project rename or workspace change.`;

export interface ProjectManagerCommandIO {
  home?: string;
  print?: (text: string) => void;
  error?: (text: string) => void;
  /** The shared Hub owner's SavedHub contract; this command never reads its file. */
  readHub?: (home: string) => Promise<SavedHub | undefined>;
  gwscli?: Gwscli;
  sessions?: ProjectManagerSessionDependencies;
}

class CommandError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
const usage = () => new CommandError('usage', 'Invalid pm arguments. Run: bellox pm --legacy --help');

function parse(args: readonly string[]) {
  try {
    const parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
      project: { type: 'string' }, path: { type: 'string' }, provider: { type: 'string' },
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    const names = parsed.tokens.filter(token => token.kind === 'option').map(token => token.name);
    if (new Set(names).size !== names.length) throw usage();
    return parsed;
  } catch { throw usage(); }
}

function lastTask(messages: Awaited<ReturnType<typeof inspectProjectManagerSession>>['messages']) {
  for (const message of [...messages].sort((a, b) => b.seq - a.seq)) {
    const parsed = MessageContentSchema.safeParse(message.content);
    if (!parsed.success || parsed.data.meta?.providerContinuationHandoff) continue;
    const value = parsed.data;
    const text = value.role === 'user' ? value.meta?.displayText ?? value.content.text
      : value.role === 'session' && value.content.role === 'user' && !value.content.subagent
        && value.content.ev.t === 'text' && !value.content.ev.thinking ? value.content.ev.text : undefined;
    if (text?.trim()) return { seq: message.seq, createdAt: message.createdAt, text };
  }
  return null;
}

async function ensureMatchingRole(home: string, projectId: string, projectName: string, workspace: string): Promise<void> {
  const role = await ensureProjectManagerRole(home, { projectId, projectName, workspace });
  const identity = parseCommanderIdentity(await readFile(role.roleFile, 'utf8'));
  if (identity.workspace !== workspace) {
    throw new CommandError('workspace-mismatch', `The preserved role at ${role.roleFile} names a different workspace. Use that workspace or update its workspace field, then remove the incomplete PM record and create again. Its memory has not changed.`);
  }
  const name = projectManagerName(projectName);
  if (identity.name !== name) {
    throw new CommandError('name-mismatch', `The preserved role at ${role.roleFile} must be named "${name}". Update its name field, then remove the incomplete PM record and create again. Its instructions and memory have not changed.`);
  }
}

/** Router handler: usage exits 2, operational errors 1, one JSON receipt per call. */
export async function handleProjectManagerCommand(args: readonly string[], io: ProjectManagerCommandIO = {}): Promise<number> {
  const print = io.print ?? console.log;
  const error = io.error ?? console.error;
  const json = args.includes('--json');
  try {
    const { values, positionals } = parse(args);
    const [action, id] = positionals;
    const actions = ['list', 'create', 'show', 'remove'];
    if (!action || action === 'help' || values.help) {
      if (positionals.length > 2 || (action && action !== 'help' && !actions.includes(action))) throw usage();
      print(json ? JSON.stringify({ help: PM_HELP }) : PM_HELP);
      return 0;
    }
    if (!actions.includes(action) || positionals.length !== (action === 'show' || action === 'remove' ? 2 : 1)) throw usage();
    if (action !== 'create' && (values.project !== undefined || values.path !== undefined || values.provider !== undefined)) throw usage();
    const home = io.home ?? belloxHome();
    const receipt = (data: unknown, text: string) => print(json ? JSON.stringify(data) : text);
    if (action === 'list') {
      const projectManagers = await readProjectManagers(home);
      receipt({ schemaVersion: 1, type: 'pm-list', projectManagers }, [
        'ID\tPM\tPROJECT\tSESSION\tHUB TAB',
        ...projectManagers.map(pm => `${pm.id}\t${projectManagerName(pm.projectName)}\t${pm.projectName}\t${pm.sessionId}\t${pm.hubTabUrl}`),
      ].join('\n'));
      return 0;
    }
    if (action === 'show') {
      const pm = await readProjectManager(home, id);
      if (!pm) throw new CommandError('not-found', `No project manager ${id}. Run: bellox pm list --legacy`);
      const memory = await readRoleMemory(home, pm.memoryRoleId).catch((cause: unknown) => {
        if ((cause as { code?: string }).code === 'not-found') return null;
        throw cause;
      });
      let session: unknown = null;
      let task: ReturnType<typeof lastTask> = null;
      if (pm.sessionId) {
        try {
          const inspected = await inspectProjectManagerSession(pm.sessionId, io.sessions);
          session = inspected.session;
          task = lastTask(inspected.messages);
        } catch (cause) {
          session = { id: pm.sessionId, available: false, error: cause instanceof Error ? cause.message : 'Session unavailable.' };
        }
      }
      receipt({ schemaVersion: 1, type: 'pm-show', projectManager: pm, session, memory, lastTask: task, lastTaskWindow: 100 },
        `${projectManagerName(pm.projectName)} (${pm.id}; ${pm.status})\nSession: ${pm.sessionId ?? 'not created'}\nHub tab: ${pm.hubTabUrl ?? 'not created'}\nMemory: ${memory ? `${memory.working.path}\n${memory.longTerm.path}` : 'not created'}\nLast task (latest 100 messages): ${task?.text ?? 'unavailable or none in this window'}`);
      return 0;
    }
    const pmId = action === 'create' ? values.project : id;
    if (!pmId) throw usage();
    projectManagerPath(home, pmId);
    if (action === 'remove') {
      await withProjectManagerLock(home, pmId, async () => {
        const saved = await readProjectManager(home, pmId);
        if (!saved) throw new CommandError('not-found', `No project manager ${pmId}. Run: bellox pm list --legacy`);
        let pm: ProjectManagerRecord = saved;
        if (pm.status !== 'removed') {
          pm = { ...pm, status: 'removing', updatedAt: new Date().toISOString() };
          await writeProjectManager(home, pm);
          if (pm.sessionId) await archiveProjectManagerSession(pm.sessionId, io.sessions);
          if (pm.sessionId && pm.hubTabId && pm.hubDocumentId && pm.hubAccount) {
            await archiveProjectManagerTab({ hub: { documentId: pm.hubDocumentId, account: pm.hubAccount },
              projectId: pm.projectId, projectName: pm.projectName, sessionId: pm.sessionId, tabId: pm.hubTabId }, { gwscli: io.gwscli });
          }
          pm = { ...pm, status: 'removed', updatedAt: new Date().toISOString() };
          await writeProjectManager(home, pm);
        }
        receipt({ schemaVersion: 1, type: 'pm-removed', projectManager: pm, memoryKept: true }, `Removed ${projectManagerName(pm.projectName)} (${pm.id}). Its session is archived; its memory and Hub discussion are kept.`);
      });
      return 0;
    }
    const provider = values.provider ?? 'codex';
    assertProjectManagerProvider(provider);
    if (!values.path || !isAbsolute(values.path) || /[\r\n\0]/.test(values.path)) throw usage();
    const path = resolve(values.path);
    if (!(await stat(path)).isDirectory()) throw new CommandError('invalid-path', 'The PM workspace must be an existing directory.');
    await withProjectManagerLock(home, pmId, async () => {
      const saved = await readProjectManager(home, pmId);
      if (saved?.status === 'active') {
        if (saved.path !== path || saved.provider !== provider) throw new CommandError('exists', 'This Project already has a PM with different settings. Remove it before creating a replacement.');
        const project = await resolveProjectManagerProject(pmId, io.sessions);
        if (project.name !== saved.projectName) throw new CommandError('name-mismatch', 'This Project was renamed. Remove its PM and update the retained role name before creating a replacement.');
        await ensureMatchingRole(home, pmId, project.name, path);
        receipt({ schemaVersion: 1, type: 'pm-created', projectManager: saved, created: false }, `Reused ${projectManagerName(saved.projectName)} (${saved.id}): ${saved.hubTabUrl}`);
        return;
      }
      if (saved && saved.status !== 'removed') throw new CommandError('incomplete', `PM ${pmId} has an incomplete operation. Run bellox pm remove ${pmId} before creating a replacement.`);
      const savedHub = await (io.readHub ?? readHub)(home);
      if (!savedHub?.filled) throw new CommandError('setup-required', 'No completed Hub is selected. Run bellox hub ensure first.');
      const hub: ProjectManagerHub = { documentId: savedHub.id, account: savedHub.account };
      const project = await resolveProjectManagerProject(pmId, io.sessions);
      const at = new Date().toISOString();
      let pm: ProjectManagerRecord = { schemaVersion: 1, id: pmId, projectId: pmId, projectName: project.name,
        path, provider, memoryRoleId: pmId, status: 'creating', sessionId: null,
        hubAccount: hub.account, hubDocumentId: hub.documentId, hubTabId: null, hubTabUrl: null,
        createdAt: at, updatedAt: at };
      await writeProjectManager(home, pm);
      await ensureMatchingRole(home, pmId, project.name, path);
      try {
        const created = await createProjectManagerSession({ projectId: pmId, path, provider, roleId: pmId, expectedProjectName: project.name }, io.sessions);
        pm = { ...pm, sessionId: created.sessionId,
          hubTabId: `t.pm_${randomUUID().replace(/-/g, '')}`, updatedAt: new Date().toISOString() };
        await writeProjectManager(home, pm);
        const tab = await createProjectManagerTab({ hub, projectId: pmId, projectName: pm.projectName,
          sessionId: created.sessionId, tabId: pm.hubTabId! }, { gwscli: io.gwscli });
        pm = { ...pm, status: 'active', sessionId: created.sessionId, hubAccount: hub.account,
          hubDocumentId: hub.documentId, hubTabId: tab.tabId, hubTabUrl: tab.tabUrl, updatedAt: new Date().toISOString() };
        await writeProjectManager(home, pm);
      } catch (cause) {
        const sessionId = cause instanceof ProjectManagerSessionError ? cause.sessionId ?? pm.sessionId : pm.sessionId;
        if (sessionId) {
          try {
            await writeProjectManager(home, { ...pm, status: 'creating', sessionId, updatedAt: new Date().toISOString() });
          } catch {
            throw new CommandError('record-write-failed', `Could not save PM ${pmId} after creating session ${sessionId}. Stop and archive it with bellox session archive ${sessionId}. Keep Hub tab ${pm.hubTabId ?? '(not created)'} in document ${pm.hubDocumentId}. Fix the PM record storage before running pm remove or create.`);
          }
        }
        throw new CommandError('incomplete', `${cause instanceof Error ? cause.message : 'PM creation failed.'} Saved PM ${pmId}; run bellox pm remove ${pmId} before creating a replacement.`);
      }
      receipt({ schemaVersion: 1, type: 'pm-created', projectManager: pm, created: true }, `Created ${projectManagerName(pm.projectName)} (${pm.id}): session ${pm.sessionId}\n${pm.hubTabUrl}`);
    });
    return 0;
  } catch (cause) {
    const details = cause as { code?: string; kind?: string; message?: unknown; hint?: unknown } | null;
    const code = cause instanceof CommandError ? cause.code
      : details?.kind === 'damaged-record' ? details.kind : details?.code ?? 'failed';
    const message = cause instanceof Error ? cause.message
      : details?.kind === 'damaged-record' && typeof details.message === 'string' ? details.message
        : 'The project manager operation failed.';
    const hint = typeof details?.hint === 'string' ? details.hint : undefined;
    (json ? print : error)(json ? JSON.stringify({ error: message, code, ...(hint ? { hint } : {}) })
      : [message, hint].filter(Boolean).join('\n'));
    return code === 'usage' ? 2 : 1;
  }
}
