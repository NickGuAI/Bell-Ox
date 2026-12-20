import { createDefaultClient, handleSessionCommand, type MachineCommandDependencies } from '../commands/machine';
import { projectManagerName } from '../agentContext/projectManager';
import { LocalSessionInspectReceiptSchema, type LocalSessionInspectReceipt } from '../daemon/localSessionClient';

export type ProjectManagerSessionOptions = {
  projectId: string;
  path: string;
  provider?: string;
  roleId?: string;
  /** The Project name used to prepare the role before the provider is started. */
  expectedProjectName?: string;
};

export type ProjectManagerSession = {
  sessionId: string;
  projectName: string;
};

export type ProjectManagerSessionDependencies = Omit<MachineCommandDependencies, 'output' | 'setExitCode'>;

// Only these launch paths consume the prepared role and memory instructions:
// runCodex -> developerInstructions; runClaude -> appendSystemPrompt.
// Gemini rejects Commander mode; the generic ACP providers only carry metadata.
export const PROJECT_MANAGER_PROVIDERS = ['codex', 'claude'] as const;

export function assertProjectManagerProvider(provider: string): void {
  if (!(PROJECT_MANAGER_PROVIDERS as readonly string[]).includes(provider)) {
    throw Object.assign(new Error(`PM provider ${JSON.stringify(provider)} cannot load the PM role and memory. Use --provider codex or --provider claude.`),
      { code: 'unsupported-provider' });
  }
}

/** Resolve the account's real Project before writing a role or launching an agent. */
export async function resolveProjectManagerProject(
  projectId: string,
  dependencies: Pick<ProjectManagerSessionDependencies, 'createClient'> = {},
): Promise<{ id: string; name: string }> {
  const client = await (dependencies.createClient ?? createDefaultClient)();
  const project = await client.resolveProject(projectId);
  if (project.id !== projectId) throw new Error('The account returned a different Project. Use its exact Project ID.');
  projectManagerName(project.name);
  return { id: project.id, name: project.name };
}

/** A partial create can leave a real session; callers must retain its identity. */
export class ProjectManagerSessionError extends Error {
  constructor(
    message: string,
    readonly receipt: Record<string, unknown>,
    readonly sessionId?: string,
  ) {
    super(message);
    this.name = 'ProjectManagerSessionError';
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

async function sessionCommand(
  args: string[],
  dependencies: ProjectManagerSessionDependencies,
): Promise<Record<string, unknown>> {
  const outputs: string[] = [];
  let exitCode = 0;
  await handleSessionCommand([...args, '--json'], {
    ...dependencies,
    output: (line) => outputs.push(line),
    setExitCode: (code) => { exitCode = code; },
  });
  const receipt = outputs.length === 1 ? record(JSON.parse(outputs[0])) : null;
  if (!receipt) throw new Error('The session command did not return one JSON receipt.');
  if (exitCode !== 0 || receipt.success === false) {
    const project = record(receipt.project);
    const reason = typeof project?.error === 'string' ? project.error
      : typeof receipt.message === 'string' ? receipt.message
        : 'The session command did not complete.';
    throw new ProjectManagerSessionError(
      reason,
      receipt,
      typeof receipt.sessionId === 'string' ? receipt.sessionId : undefined,
    );
  }
  return receipt;
}

/** Reuse the local daemon's provider launch and the account's Project binding. */
export async function createProjectManagerSession(
  options: ProjectManagerSessionOptions,
  dependencies: ProjectManagerSessionDependencies = {},
): Promise<ProjectManagerSession> {
  assertProjectManagerProvider(options.provider ?? 'codex');
  const receipt = await sessionCommand([
    'create', '--local', '--project', options.projectId,
    '--path', options.path, '--provider', options.provider ?? 'codex',
    '--commander', options.roleId ?? options.projectId, '--super-session',
  ], dependencies);
  const project = record(receipt.project);
  if (receipt.type !== 'session-created' || typeof receipt.sessionId !== 'string'
    || !receipt.sessionId || project?.id !== options.projectId || typeof project.name !== 'string') {
    throw new ProjectManagerSessionError(
      'The created session did not confirm the requested Project.', receipt,
      typeof receipt.sessionId === 'string' ? receipt.sessionId : undefined,
    );
  }
  if (options.expectedProjectName !== undefined && project.name !== options.expectedProjectName) {
    throw new ProjectManagerSessionError(
      'The Project name changed during PM creation. Remove the incomplete PM, then create it with the current Project name.',
      receipt, receipt.sessionId,
    );
  }
  if (record(receipt.commander)?.name !== projectManagerName(project.name)) {
    throw new ProjectManagerSessionError(
      'The session did not confirm the canonical Project PM name. Remove the incomplete PM and check its preserved role file.',
      receipt, receipt.sessionId,
    );
  }
  return { sessionId: receipt.sessionId, projectName: project.name };
}

/** Read the same session and messages that the public inspect command exposes. */
export async function inspectProjectManagerSession(
  sessionId: string,
  dependencies: ProjectManagerSessionDependencies = {},
): Promise<LocalSessionInspectReceipt> {
  const receipt = LocalSessionInspectReceiptSchema.parse(
    await sessionCommand(['inspect', sessionId, '--limit', '100'], dependencies),
  );
  if (receipt.session.id !== sessionId) throw new Error('The daemon returned another project manager session.');
  return receipt;
}

/** Close workers and stop/archive through the existing session lifecycle owner. */
export async function archiveProjectManagerSession(
  sessionId: string,
  dependencies: ProjectManagerSessionDependencies = {},
): Promise<void> {
  const receipt = await sessionCommand(['archive', sessionId], dependencies);
  if (receipt.type !== 'session-archived' || receipt.sessionId !== sessionId
    || receipt.lifecycleState !== 'archived' || receipt.active !== false) {
    throw new ProjectManagerSessionError(
      'The session did not confirm that it stopped and was archived.', receipt, sessionId,
    );
  }
  // Server deactivation changes the account record but does not establish
  // that an unreachable session host actually stopped its provider process.
  if (receipt.archivedThrough === 'server') {
    const inspected = await inspectProjectManagerSession(sessionId, dependencies);
    if (inspected.session.providerRunning) {
      throw new ProjectManagerSessionError(
        'The session was archived on the server, but its provider is still running. Stop it before completing PM removal.',
        receipt, sessionId,
      );
    }
  }
}
