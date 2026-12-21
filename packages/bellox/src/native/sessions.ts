import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { NativeError, readSession, validateProjectId, withSessionLock, workspace, writeSession, type NativeSession } from './store.js';
import { registerCodexDesktop, type DesktopRegistrar } from './desktop.js';
import { COWORK_DESKTOP_SUPPORT } from './cowork.js';

export type TurnRunner = (input: { cwd: string; prompt: string; threadId?: string }) => Promise<{ threadId: string; text: string }>;

const nativeTurn: TurnRunner = async (input) => {
  const { runCodexTurn } = await import('./codex.js');
  return runCodexTurn(input);
};

function rolePrompt(projectId?: string): string {
  return projectId === undefined
    ? 'You are OldBlue, the BellOx coordinator. Help the user clarify goals and coordinate project managers. You are not a project PM. Keep continuity in this native conversation. Act only within the user\'s authorized scope. This turn only initializes your role: do not call tools or change files. Reply briefly that you are ready.'
    : `You are the BellOx project manager for project ${JSON.stringify(projectId)}. Own this project's work and maintain continuity in this native conversation. You are not OldBlue or the PM of any other project. Your workspace is the current directory. Act only within the user's authorized scope. This turn only initializes your role: do not call tools or change files. Reply briefly that you are ready.`;
}

function checkResult(result: { threadId: string; text: string }, expectedId?: string): void {
  if (typeof result.threadId !== 'string' || !result.threadId.trim() || /[\r\n\0]/.test(result.threadId)
    || typeof result.text !== 'string') throw new NativeError('invalid-response', 'Codex did not return a valid native thread.');
  if (expectedId !== undefined && expectedId !== result.threadId) {
    throw new NativeError('thread-mismatch', 'Codex returned a different thread. The saved PM has not been replaced.');
  }
}

async function create(home: string, path: string, run: TurnRunner, projectId?: string, oldblueThreadId?: string): Promise<NativeSession> {
  const result = await run({ cwd: path, prompt: rolePrompt(projectId) });
  checkResult(result);
  if (result.threadId === oldblueThreadId) throw new NativeError('thread-mismatch', 'OldBlue and the PM must have distinct native threads.');
  const at = new Date().toISOString();
  const session: NativeSession = { schemaVersion: 1, role: projectId === undefined ? 'oldblue' : 'pm',
    projectId: projectId ?? null, path, threadId: result.threadId, createdAt: at, updatedAt: at };
  try { await writeSession(home, session); }
  catch {
    throw new NativeError('record-write-failed', `Created native thread ${result.threadId}, but could not save its record. Recover this thread before retrying setup.`);
  }
  return session;
}

async function ensureOldBlue(home: string, run: TurnRunner, desktop?: DesktopRegistrar) {
  return withSessionLock(home, undefined, async () => {
    const saved = await readSession(home);
    if (saved) {
      if (await workspace(saved.path) !== saved.path) throw new NativeError('workspace-mismatch', 'The OldBlue workspace now resolves to a different directory.');
      return { session: saved, created: false, desktop: await desktop?.(saved) };
    }
    const path = join(home, 'native', 'oldblue-workspace');
    await mkdir(path, { recursive: true, mode: 0o700 });
    const session = await create(home, await workspace(path), run);
    return { session, created: true, desktop: await desktop?.(session) };
  });
}

export async function setupIndependent(input: { home: string; projectId?: string; path?: string }, run: TurnRunner = nativeTurn,
  // Preserve custom runner callers: they must supply their own metadata adapter,
  // never accidentally connect a synthetic thread to a real provider profile.
  desktop: DesktopRegistrar | undefined = run === nativeTurn ? registerCodexDesktop : undefined) {
  if (input.projectId === undefined) {
    if (input.path !== undefined) throw new NativeError('usage', '--path requires --project.');
    return { oldblue: await ensureOldBlue(input.home, run, desktop), pm: null, cowork: COWORK_DESKTOP_SUPPORT };
  }
  validateProjectId(input.projectId);
  if (!input.path) throw new NativeError('usage', '--project requires --path ABSOLUTE_PATH.');
  const path = await workspace(input.path);
  const projectId = input.projectId;
  return withSessionLock(input.home, projectId, async () => {
    const saved = await readSession(input.home, projectId);
    if (saved && saved.path !== path) throw new NativeError('workspace-mismatch', 'This project already has a PM in a different workspace. Use its saved workspace.');
    const oldblue = await ensureOldBlue(input.home, run, desktop);
    const pm = saved ?? await create(input.home, path, run, projectId, oldblue.session.threadId);
    if (pm.threadId === oldblue.session.threadId) throw new NativeError('thread-mismatch', 'OldBlue and the PM must have distinct native threads.');
    return { oldblue, pm: { session: pm, created: !saved, desktop: await desktop?.(pm) }, cowork: COWORK_DESKTOP_SUPPORT };
  });
}

export async function sendIndependent(input: { home: string; projectId: string; prompt: string }, run: TurnRunner = nativeTurn) {
  validateProjectId(input.projectId);
  if (!input.prompt.trim()) throw new NativeError('usage', 'Read an empty message from stdin. Pipe a non-empty message to bellox pm send.');
  return withSessionLock(input.home, input.projectId, async () => {
    const pm = await readSession(input.home, input.projectId);
    if (!pm) throw new NativeError('setup-required', 'No independent PM for this project. Run bellox setup --independent --project ID --path ABSOLUTE_PATH first.');
    if (await workspace(pm.path) !== pm.path) throw new NativeError('workspace-mismatch', 'The saved PM workspace now resolves to a different directory.');
    const result = await run({ cwd: pm.path, prompt: input.prompt, threadId: pm.threadId });
    checkResult(result, pm.threadId);
    await writeSession(input.home, { ...pm, updatedAt: new Date().toISOString() });
    return { projectId: input.projectId, threadId: pm.threadId, text: result.text };
  });
}
