import { resourceGuardFailure } from '@/daemon/resourceGuard';
import { posix, win32 } from 'node:path';

import {
  HappyHerdControlClient as HappyHerdControlClient,
  type DecryptedMachine,
  type DecryptedProject,
} from 'happyherd-control-agent/control';
import {
  HappyHerdCommanderListResponseSchema,
  HAPPYHERD_MACHINE_SESSION_PROTOCOL_VERSION,
  HAPPYHERD_MACHINE_SESSION_PROVIDERS,
  type HappyHerdCommanderSummary,
  type HappyHerdMachineSessionProvider,
  type HappyHerdMachineSessionSettings,
} from '@happyherd/wire';
import {
  authLogin as linkMachineControlAccount,
  authApprove as approveMachineControlAccount,
  authLogout as unlinkMachineControlAccount,
  authStatus as machineControlAccountStatus,
} from 'happyherd-control-agent/auth';

import {
  AgentCapabilityCatalogSchema,
  MachineCapacitySchema,
  MachineMetadataSchema,
  type AgentCapabilityCatalog,
  type MachineMetadata,
} from '@/api/types';
import { resolveEffectiveSessionSettings } from '@/capabilities/sessionLaunchSettings';
import { configuration } from '@/configuration';
import {
  getLocalHappyHerdAgentCredentialPath,
  readLocalHappyHerdAgentCredentials,
  type LocalHappyHerdAgentCredentials,
} from '@/resume/localHappyHerdAgentAuth';
import {
  handleSideChatCommand,
  sideChatHelp,
  type SideChatLifecycleReceipt,
  type SideChatLifecycleRequest,
} from './sideChat';
import { createDaemonDevicePairing, cancelDaemonDevicePairing, ensureDaemonAssistant, manageDaemonSideChat, spawnLocalDaemonSession } from '@/daemon/controlClient';
import { handleLocalSessionInspectCommand, handleLocalSessionSendCommand, type LocalSessionCommandDependencies } from './localSession';
import { handleSessionSettingsCommand } from './sessionSettings';
import { handleSessionArchiveCommand } from './sessionArchive';
import { handleTerminalPairingCommand, terminalPairingHelp } from '@/terminalPairing/command';

const DAEMON_PROVIDERS = HAPPYHERD_MACHINE_SESSION_PROVIDERS;
type Provider = HappyHerdMachineSessionProvider;

type Output = (value: string) => void;

export type MachineControlClient = Pick<
  HappyHerdControlClient,
  | 'listMachines'
  | 'listProjects'
  | 'createProject'
  | 'renameProject'
  | 'resolveProject'
  | 'resolveMachine'
  | 'resolveSession'
  | 'setSessionProject'
  | 'callMachineRpc'
  | 'killSession'
  | 'deactivateSession'
  | 'spawnSessionOnMachineConfirmed'
  | 'updateSessionMetadata'
>;

export type MachineCommandDependencies = {
  createClient?: () => Promise<MachineControlClient>;
  accountAuth?: {
    login: (config: AccountControlConfig) => Promise<void>;
    approve?: (config: AccountControlConfig, publicKey: string) => Promise<void>;
    logout: (config: AccountControlConfig) => Promise<void>;
    status: (config: AccountControlConfig) => Promise<void>;
  };
  output?: Output;
  setExitCode?: (code: number) => void;
  manageLocalSideChat?: (request: SideChatLifecycleRequest) => Promise<SideChatLifecycleReceipt>;
  ensureLocalAssistant?: typeof ensureDaemonAssistant;
  createLocalSession?: typeof spawnLocalDaemonSession;
  localSession?: LocalSessionCommandDependencies;
  createDevicePairing?: typeof createDaemonDevicePairing;
  cancelDevicePairing?: typeof cancelDaemonDevicePairing;
};

type AccountControlConfig = {
  serverUrl: string;
  homeDir: string;
  credentialPath: string;
};

export type MachineKind = 'happyherd-cli-daemon' | 'rig' | 'unknown';

type ParsedFlags = Record<string, string | true>;

type SessionCreateOptions = {
  machineSelector: string;
  local?: boolean;
  directory: string;
  provider: Provider;
  model?: string;
  effort?: string;
  permission?: string;
  commanderId?: string;
  projectId?: string;
  isSuperSession: boolean;
  createDirectory: boolean;
  overrideResourceGuard?: boolean;
  json: boolean;
};

export type EffectiveSessionSettings = HappyHerdMachineSessionSettings;

function machineHelp(): string {
  return `bellox machine - Discover account machines and manage machine control access

Usage:
  bellox project list [--json]
  bellox project create --name NAME [--json]
  bellox project rename PROJECT_ID --name NAME [--json]
  bellox machine list [--json]
  bellox machine pair [--json]
  bellox machine pair cancel [--json]
  bellox machine auth <login|approve|status|logout>
  ${terminalPairingHelp}

Selectors accepted by "bellox session create" are an exact machine ID or an
exact, unambiguous hostname from this account catalog. Session creation is
supported only for machines running the native HappyHerd CLI daemon; receipts mark
other account-machine kinds explicitly.

Machine lists include online state and capacity: CPU busy percent, load averages
(1/5/15 minutes), memory used/total bytes, running sessions, and sampledAt (UTC).
Readings are taken when this command runs, requesting online native daemons in
parallel. Each request takes at most eight seconds including connection time.
JSON capacity is null for offline machines, older daemons or a failed/unanswered
request. Unavailable host metrics are null; text uses '-' for unavailable values.`;
}

function machineAuthHelp(): string {
  return `bellox machine auth - Link account-wide machine control

Usage:
  bellox machine auth login
  bellox machine auth approve PUBLIC_KEY
  bellox machine auth status
  bellox machine auth logout

Login displays a public key. Approve it with machine auth approve PUBLIC_KEY
on a terminal holding this account. The account-control key is stored in the
configured BellOx home and remains separate from normal BellOx CLI auth.`;
}

function sessionHelp(): string {
  return `bellox session - Create a tracked session on an account machine

Usage:
  bellox session ensure-assistant [--fresh] [--json]
  bellox session send SESSION_ID --text-file ABSOLUTE_FILE --message-id ID [--json]
  bellox session inspect SESSION_ID [--limit 1..100] [--json]
  bellox session set-settings <session-id> [--model MODEL] [--effort EFFORT] [--permission MODE] [--json]
  bellox session create --local --path ABSOLUTE_PATH --provider PROVIDER \\
    [--model MODEL] [--effort EFFORT] [--permission MODE] [--commander ID] [--project PROJECT_ID] [--override-resource-guard] [--json]
  bellox session create --machine ID_OR_HOST --path ABSOLUTE_PATH --provider PROVIDER \\
    [--model MODEL] [--effort EFFORT] [--permission MODE] [--commander ID] [--project PROJECT_ID] \\
    [--super-session] [--create-dir] [--override-resource-guard] [--json]
  bellox session set-commander <session-id> <commander-id|none> [--json]
  bellox session set-project <session-id> <project-id|none> [--json]
  bellox session archive <session-id> [--json]
  bellox session side-chat create <parent-session-id> <brief-options> \
    [--model MODEL] [--effort EFFORT] [--permission MODE] [--json]

HappyHerd CLI daemon providers: ${DAEMON_PROVIDERS.join(', ')}

ensure-assistant uses the local daemon's existing machine login and reuses the
account's persistent Assistant session. It does not require machine auth login.
With --fresh, this machine stops and archives its old Assistant, keeping its
history, then starts a new conversation with OldBlue's role. bellox oldblue
ensure does the same.
Run --fresh on the machine that owns the Assistant.

The selected machine must run a native HappyHerd CLI daemon that advertises the
target-confirmed machine-session protocol. Upgrade and restart older daemons.
Rig machines use a separate, idempotent creation contract and are not accepted.
The target path must already exist unless --create-dir explicitly approves
directory creation on the selected machine. The --commander flag is validated
by the target daemon during session creation. Mark the created session as the
persistent Super Session. This option (--super-session) requires --commander.
For reassignment, set-commander resolves the ID on the owning machine's canonical
registry, or none detaches the Commander. Reassignment or detachment takes effect
when the session is next resumed, without altering any live conversation context.

Projects are existing account Projects. List them with "bellox project list";
use an exact Project ID with --project or set-project, or "none" to clear.
Project list, --project, and set-project require account-level machine control
authentication: run "bellox machine auth login". Local creation without
--project continues to use only the local daemon login.

set-settings requires account-level machine control authentication; run
"bellox machine auth login". Use exact setting codes advertised by the
session's owning machine. A running turn keeps
its current settings; supported selections apply to the next message, otherwise
on resume. Grok permission changes are confirmed through the owning daemon.

archive works like Archive in the app: the session's side chats close first,
then a running session is stopped by its own session host, and a session that
is not running is marked archived through the server. The conversation and the
record stay, and "bellox resume" can continue it later. archive also
requires account-level machine control authentication.`;
}

function parseFlags(args: string[], allowedValueFlags: Set<string>, allowedBooleanFlags: Set<string>): ParsedFlags {
  const flags: ParsedFlags = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected argument: ${arg}`);
    }
    const name = arg.slice(2);
    if (!name || name.includes('=')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (Object.prototype.hasOwnProperty.call(flags, name)) {
      throw new Error(`Option --${name} may only be specified once`);
    }
    if (allowedBooleanFlags.has(name)) {
      flags[name] = true;
      continue;
    }
    if (!allowedValueFlags.has(name)) {
      throw new Error(`Unknown option: --${name}`);
    }
    const value = args[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`--${name} requires a value`);
    }
    flags[name] = value;
    index += 1;
  }
  return flags;
}

function requiredFlag(flags: ParsedFlags, name: string): string {
  const value = flags[name];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`--${name} is required`);
  }
  return value.trim();
}

function optionalFlag(flags: ParsedFlags, name: string): string | undefined {
  const value = flags[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`--${name} requires a value`);
  }
  return value.trim();
}

export function parseSessionCreateOptions(args: string[]): SessionCreateOptions {
  const flags = parseFlags(
    args,
    new Set(['machine', 'path', 'provider', 'model', 'effort', 'permission', 'commander', 'project']),
    new Set(['super-session', 'create-dir', 'json', 'local', 'override-resource-guard']),
  );
  if (flags.local === true && flags.machine !== undefined) {
    throw new Error('--local and --machine cannot be combined');
  }
  const machineSelector = flags.local === true ? '' : requiredFlag(flags, 'machine');
  const directory = requiredFlag(flags, 'path');
  const providerValue = requiredFlag(flags, 'provider');
  if (!DAEMON_PROVIDERS.includes(providerValue as Provider)) {
    throw new Error(`Unsupported HappyHerd CLI daemon provider "${providerValue}". Expected one of: ${DAEMON_PROVIDERS.join(', ')}`);
  }
  const commanderId = optionalFlag(flags, 'commander');
  const isSuperSession = flags['super-session'] === true;
  if (isSuperSession && !commanderId) {
    throw new Error('--super-session requires --commander');
  }
  return {
    machineSelector,
    ...(flags.local === true ? { local: true } : {}),
    directory,
    provider: providerValue as Provider,
    model: optionalFlag(flags, 'model'),
    effort: optionalFlag(flags, 'effort'),
    permission: optionalFlag(flags, 'permission'),
    commanderId,
    projectId: optionalFlag(flags, 'project'),
    isSuperSession,
    createDirectory: flags['create-dir'] === true,
    ...(flags['override-resource-guard'] === true ? { overrideResourceGuard: true } : {}),
    json: flags.json === true,
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringField(value: unknown, key: string): string | null {
  const candidate = record(value)?.[key];
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : null;
}

export function isRigMachineMetadata(metadata: unknown): boolean {
  const value = record(metadata);
  if (!value) return false;
  const client = record(value.client);
  const availability = record(value.cliAvailability);
  return value.machineKind === 'rig'
    || value.rigOnly === true
    || client?.id === 'rig'
    || availability?.rig === true;
}

export function classifyMachineKind(machine: DecryptedMachine): MachineKind {
  if (isRigMachineMetadata(machine.metadata)) return 'rig';
  return MachineMetadataSchema.safeParse(machine.metadata).success
    ? 'happyherd-cli-daemon'
    : 'unknown';
}

function machineIdentity(machine: DecryptedMachine) {
  return {
    host: stringField(machine.metadata, 'host'),
    platform: stringField(machine.metadata, 'platform'),
    happyCliVersion: stringField(machine.metadata, 'happyCliVersion'),
    homeDir: stringField(machine.metadata, 'homeDir'),
  };
}

function parseMetadata(machine: DecryptedMachine): MachineMetadata {
  if (isRigMachineMetadata(machine.metadata)) {
    throw new Error(`Machine ${machine.id} is a Rig machine; native bellox session create supports HappyHerd CLI daemon machines only`);
  }
  const parsed = MachineMetadataSchema.safeParse(machine.metadata);
  if (!parsed.success) {
    throw new Error(`Machine ${machine.id} does not advertise valid HappyHerd CLI daemon capability metadata`);
  }
  return parsed.data;
}

function summaryMetadata(machine: DecryptedMachine): MachineMetadata | null {
  const parsed = MachineMetadataSchema.safeParse(machine.metadata);
  return parsed.success ? parsed.data : null;
}

function supportsConfirmedMachineSessions(metadata: MachineMetadata | null): boolean {
  return metadata?.machineSessionProtocolVersion === HAPPYHERD_MACHINE_SESSION_PROTOCOL_VERSION;
}

function requireConfirmedMachineSessionTarget(machine: DecryptedMachine): MachineMetadata {
  const metadata = parseMetadata(machine);
  if (!machine.active) {
    throw new Error(`Machine ${machine.id} is offline`);
  }
  if (!supportsConfirmedMachineSessions(metadata)) {
    throw new Error(
      `Machine ${machine.id} does not advertise target-confirmed machine-session protocol version ${HAPPYHERD_MACHINE_SESSION_PROTOCOL_VERSION}; upgrade and restart its HappyHerd CLI daemon`,
    );
  }
  return metadata;
}

function safeCatalogs(metadata: MachineMetadata | null): Record<string, AgentCapabilityCatalog> {
  const catalogs: Record<string, AgentCapabilityCatalog> = {};
  for (const provider of Object.keys(metadata?.agentCapabilities ?? {}).sort()) {
    const parsed = AgentCapabilityCatalogSchema.safeParse(metadata?.agentCapabilities?.[provider]);
    if (parsed.success) catalogs[provider] = parsed.data;
  }
  return catalogs;
}

export function machineListReceipt(machines: DecryptedMachine[]) {
  return {
    schemaVersion: 1,
    type: 'machine-list' as const,
    machines: [...machines].sort((left, right) => left.id.localeCompare(right.id)).map((machine) => {
      const metadata = summaryMetadata(machine);
      const identity = machineIdentity(machine);
      const kind = classifyMachineKind(machine);
      return {
        id: machine.id,
        host: identity.host,
        platform: identity.platform,
        online: machine.active,
        activeAt: machine.activeAt,
        capacity: null as ReturnType<typeof MachineCapacitySchema.parse> | null,
        kind,
        machineSessionProtocolVersion: metadata?.machineSessionProtocolVersion ?? null,
        sessionCreateSupported: kind === 'happyherd-cli-daemon' && supportsConfirmedMachineSessions(metadata),
        happyCliVersion: identity.happyCliVersion,
        homeDir: identity.homeDir,
        availableProviders: kind === 'happyherd-cli-daemon'
          ? DAEMON_PROVIDERS.filter((provider) => metadata?.cliAvailability?.[provider] === true)
          : [],
        providers: kind === 'happyherd-cli-daemon' ? safeCatalogs(metadata) : {},
      };
    }),
  };
}

export function resolveMachineSelector(machines: DecryptedMachine[], selector: string): DecryptedMachine {
  const exactId = machines.find((machine) => machine.id === selector);
  if (exactId) return exactId;

  const exactHostMatches = machines.filter((machine) => machineIdentity(machine).host === selector);
  if (exactHostMatches.length === 1) return exactHostMatches[0];
  if (exactHostMatches.length > 1) {
    throw new Error(`Ambiguous machine hostname "${selector}" matches ${exactHostMatches.length} machines`);
  }
  throw new Error(`No machine found matching "${selector}"`);
}

function isAbsoluteForMachine(directory: string, platform: string): boolean {
  if (directory.includes('\0')) return false;
  return platform.toLowerCase().startsWith('win')
    ? win32.isAbsolute(directory)
    : posix.isAbsolute(directory);
}

export function validateSessionSettings(
  machine: DecryptedMachine,
  options: SessionCreateOptions,
): EffectiveSessionSettings {
  const metadata = requireConfirmedMachineSessionTarget(machine);
  if (!isAbsoluteForMachine(options.directory, metadata.platform)) {
    throw new Error(`--path must be an absolute ${metadata.platform} path`);
  }
  return resolveEffectiveSessionSettings(metadata, machine.id, {
    provider: options.provider,
    model: options.model,
    effort: options.effort,
    permission: options.permission,
  });
}

export async function createDefaultClient(options: {
  homeDir?: string;
  readCredentials?: (homeDir: string) => LocalHappyHerdAgentCredentials | null;
  create?: (credentials: LocalHappyHerdAgentCredentials) => MachineControlClient;
} = {}): Promise<MachineControlClient> {
  const homeDir = options.homeDir ?? configuration.happyHomeDir;
  const credentials = (options.readCredentials ?? readLocalHappyHerdAgentCredentials)(homeDir);
  if (!credentials) {
    throw new Error('Account-level machine control is not linked. Run `bellox machine auth login` and approve its public key on a terminal holding this account.');
  }
  return options.create?.(credentials) ?? new HappyHerdControlClient({
    config: accountControlConfig(homeDir),
    credentials,
  });
}

function accountControlConfig(homeDir: string = configuration.happyHomeDir): AccountControlConfig {
  return {
    serverUrl: configuration.serverUrl.replace(/\/+$/, ''),
    homeDir,
    credentialPath: getLocalHappyHerdAgentCredentialPath(homeDir),
  };
}

function accountAuthFor(dependencies?: MachineCommandDependencies) {
  return dependencies?.accountAuth ?? {
    login: (config: AccountControlConfig) => linkMachineControlAccount(config, { approveCommand: 'bellox machine auth approve' }),
    approve: approveMachineControlAccount,
    logout: unlinkMachineControlAccount,
    status: (config: AccountControlConfig) => machineControlAccountStatus(config, {
      loginCommand: 'bellox machine auth login',
    }),
  };
}

async function handleMachineAuthCommand(
  args: string[],
  dependencies?: MachineCommandDependencies,
): Promise<void> {
  const [action, ...rest] = args;
  if (!action || action === 'help' || action === '--help' || action === '-h') {
    outputFor(dependencies)(machineAuthHelp());
    return;
  }
  if (action === 'approve') {
    if (rest.length !== 1 || rest[0].startsWith('-')) throw new Error('Usage: bellox machine auth approve PUBLIC_KEY');
    const approve = accountAuthFor(dependencies).approve;
    if (!approve) throw new Error('Account approval is unavailable.');
    await approve(accountControlConfig(), rest[0]);
    return;
  }
  if (rest.length > 0) {
    throw new Error(`bellox machine auth ${action} accepts no arguments`);
  }
  const auth = accountAuthFor(dependencies);
  const config = accountControlConfig();
  if (action === 'login') {
    await auth.login(config);
    return;
  }
  if (action === 'status') {
    await auth.status(config);
    return;
  }
  if (action === 'logout') {
    await auth.logout(config);
    return;
  }
  throw new Error(`Unknown machine auth command: ${action}`);
}

function outputFor(dependencies?: MachineCommandDependencies): Output {
  return dependencies?.output ?? console.log;
}

async function clientFor(dependencies?: MachineCommandDependencies): Promise<MachineControlClient> {
  return (dependencies?.createClient ?? createDefaultClient)();
}

async function commanderForMachine(
  client: MachineControlClient,
  machine: DecryptedMachine,
  commanderId: string,
): Promise<HappyHerdCommanderSummary> {
  const response = await controlCall(() => client.callMachineRpc<unknown>(
    machine,
    'happyherd-list-commanders',
    {},
  ));
  const parsed = HappyHerdCommanderListResponseSchema.safeParse(response);
  if (!parsed.success) {
    throw new Error(`Machine ${machine.id} returned invalid Commander registry metadata`);
  }
  const commander = parsed.data.commanders.find((candidate) => candidate.id === commanderId);
  if (!commander) {
    throw new Error(`Commander "${commanderId}" was not found on machine ${machine.id}`);
  }
  return commander;
}

const COMMANDER_METADATA_KEYS = [
  'commanderId',
  'commanderName',
  'commanderPath',
  'commanderWorkspace',
  'commanderAgentContextPath',
  'commanderContextFiles',
] as const;

function withCommanderBinding(
  metadata: unknown,
  commander: HappyHerdCommanderSummary | null,
): Record<string, unknown> {
  const current = record(metadata);
  if (!current) throw new Error('Session metadata is not an object');
  const updated = { ...current };
  for (const key of COMMANDER_METADATA_KEYS) delete updated[key];
  if (commander) {
    Object.assign(updated, {
      commanderId: commander.id,
      commanderName: commander.name,
      commanderPath: commander.commanderPath,
      commanderWorkspace: commander.workspace,
      commanderAgentContextPath: commander.agentContextPath,
    });
  }
  return updated;
}

function commanderReceiptFromSession(
  session: { id: string; metadata: unknown },
  commanderId: string,
) {
  const metadata = record(session.metadata);
  const receipt = {
    id: stringField(metadata, 'commanderId'),
    name: stringField(metadata, 'commanderName'),
    path: stringField(metadata, 'commanderPath'),
    workspace: stringField(metadata, 'commanderWorkspace'),
    agentContextPath: stringField(metadata, 'commanderAgentContextPath'),
  };
  if (receipt.id !== commanderId
    || !receipt.name
    || !receipt.path
    || !receipt.workspace
    || !receipt.agentContextPath) {
    throw new Error(`Session ${session.id} did not persist canonical metadata for Commander ${commanderId}`);
  }
  return receipt as {
    id: string;
    name: string;
    path: string;
    workspace: string;
    agentContextPath: string;
  };
}

function currentCommanderReceipt(session: { id: string; metadata: unknown }) {
  const metadata = record(session.metadata);
  const id = stringField(metadata, 'commanderId');
  if (!id) return null;
  const name = stringField(metadata, 'commanderName');
  const path = stringField(metadata, 'commanderPath');
  const workspace = stringField(metadata, 'commanderWorkspace');
  const agentContextPath = stringField(metadata, 'commanderAgentContextPath');
  return {
    id,
    ...(name ? { name } : {}),
    ...(path ? { path } : {}),
    ...(workspace ? { workspace } : {}),
    ...(agentContextPath ? { agentContextPath } : {}),
  };
}

function commanderLabel(commander: { id: string; name?: string }): string {
  return commander.name ? `${commander.name} (${commander.id})` : commander.id;
}

function projectIdentity(project: DecryptedProject | null) {
  return project ? { id: project.id, name: project.name, kind: project.kind } : null;
}

function actualProjectOutcome(error: unknown): { known: false } | { known: true; projectId: string | null } {
  const value = record(error);
  if (value && Object.prototype.hasOwnProperty.call(value, 'actualProjectId')
    && (value.actualProjectId === null || typeof value.actualProjectId === 'string')) {
    return { known: true, projectId: value.actualProjectId as string | null };
  }
  return { known: false };
}

function projectAssignmentError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function reportPartialCreate(
  base: Record<string, unknown>,
  requestedProject: DecryptedProject,
  error: unknown,
  dependencies?: MachineCommandDependencies,
  json = true,
): void {
  const outcome = actualProjectOutcome(error);
  const receipt = {
    schemaVersion: 1,
    type: 'session-created-partial' as const,
    success: false,
    ...base,
    project: {
      requested: projectIdentity(requestedProject),
      status: outcome.known ? 'not-confirmed' as const : 'unknown' as const,
      ...(outcome.known ? { actualProjectId: outcome.projectId } : {}),
      error: projectAssignmentError(error),
    },
  };
  if (json) outputFor(dependencies)(JSON.stringify(receipt));
  else {
    outputFor(dependencies)(`Created HappyHerd session ${String(base.sessionId)}, but Project assignment was not confirmed.`);
    outputFor(dependencies)(`Requested Project: ${requestedProject.name} (${requestedProject.id})`);
    outputFor(dependencies)(`Actual Project ID: ${outcome.known ? outcome.projectId ?? 'none' : 'unknown'}`);
    outputFor(dependencies)(`Error: ${projectAssignmentError(error)}`);
  }
  (dependencies?.setExitCode ?? ((code) => { process.exitCode = code; }))(1);
}

async function handleSessionSetCommanderCommand(
  args: string[],
  dependencies?: MachineCommandDependencies,
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    outputFor(dependencies)(sessionHelp());
    return;
  }
  const [sessionSelector, requestedCommanderId, ...flagArgs] = args;
  if (!sessionSelector) throw new Error('session-id is required');
  if (!requestedCommanderId) throw new Error('commander-id or none is required');
  const flags = parseFlags(flagArgs, new Set(), new Set(['json']));
  const client = await controlCall(() => clientFor(dependencies));
  const selected = await controlCall(() => client.resolveSession(sessionSelector));
  let commander: HappyHerdCommanderSummary | null = null;
  if (requestedCommanderId !== 'none') {
    const machineId = stringField(selected.metadata, 'machineId');
    if (!machineId) throw new Error(`Session ${selected.id} has no machine binding`);
    const machine = await controlCall(() => client.resolveMachine(machineId));
    if (machine.id !== machineId) {
      throw new Error(`Machine ${machineId} could not be refreshed exactly`);
    }
    commander = await commanderForMachine(client, machine, requestedCommanderId);
  }
  const updated = await controlCall(() => client.updateSessionMetadata(
    selected,
    (metadata) => withCommanderBinding(metadata, commander),
  ));
  const updatedMetadata = record(updated.metadata);
  if (!commander && COMMANDER_METADATA_KEYS.some((key) => updatedMetadata?.[key] !== undefined)) {
    throw new Error(`Session ${selected.id} did not persist the requested Commander binding`);
  }
  const commanderReceipt = commander
    ? commanderReceiptFromSession(updated, commander.id)
    : null;
  const project = updated.projectId
    ? projectIdentity(await controlCall(() => client.resolveProject(updated.projectId!)))
    : null;
  const receipt = {
    schemaVersion: 1,
    type: 'session-commander-updated' as const,
    sessionId: updated.id,
    commander: commanderReceipt,
    project,
    takesEffect: 'next-resume' as const,
  };
  if (flags.json === true) {
    outputFor(dependencies)(JSON.stringify(receipt));
    return;
  }
  outputFor(dependencies)(commanderReceipt
    ? `Session ${updated.id} will use Commander ${commanderReceipt.name} (${commanderReceipt.id}) on its next resume.`
    : `Session ${updated.id} will resume without a Commander.`);
  outputFor(dependencies)('The live conversation keeps its current context until then.');
}

async function handleSessionSetProjectCommand(
  args: string[],
  dependencies?: MachineCommandDependencies,
): Promise<void> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    outputFor(dependencies)(sessionHelp());
    return;
  }
  const [sessionSelector, requestedProjectId, ...flagArgs] = args;
  if (!sessionSelector) throw new Error('session-id is required');
  if (!requestedProjectId) throw new Error('project-id or none is required');
  const flags = parseFlags(flagArgs, new Set(), new Set(['json']));
  const client = await controlCall(() => clientFor(dependencies));
  const requestedProject = requestedProjectId === 'none'
    ? null
    : await controlCall(() => client.resolveProject(requestedProjectId));
  const updated = await controlCall(() => client.setSessionProject(
    sessionSelector,
    requestedProject?.id ?? null,
  ));
  const project = projectIdentity(requestedProject);
  const commander = currentCommanderReceipt(updated);
  const receipt = {
    schemaVersion: 1,
    type: 'session-project-updated' as const,
    sessionId: updated.id,
    project,
    projectId: updated.projectId ?? null,
    commander,
  };
  if (flags.json === true) {
    outputFor(dependencies)(JSON.stringify(receipt));
    return;
  }
  outputFor(dependencies)(project
    ? `Session ${updated.id} is assigned to Project ${project.name} (${project.id}).`
    : `Session ${updated.id} has no Project assignment.`);
  outputFor(dependencies)(commander
    ? `Commander: ${commanderLabel(commander)}`
    : 'Commander: none');
}

async function controlCall<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('happyherd-control-agent auth login')) {
      throw new Error('Account-level machine authentication expired. Run `bellox machine auth login` and approve its public key on a terminal holding this account.');
    }
    if (message.startsWith('Directory creation requires approval:')) {
      throw new Error(`${message}. Rerun with --create-dir to approve it.`);
    }
    throw error;
  }
}

export async function handleMachineCommand(
  args: string[],
  dependencies?: MachineCommandDependencies,
): Promise<void> {
  const [action, ...rest] = args;
  if (!action || action === 'help' || action === '--help' || action === '-h') {
    outputFor(dependencies)(machineHelp());
    return;
  }
  if (action === 'auth') {
    await handleMachineAuthCommand(rest, dependencies);
    return;
  }
  if (action === 'pair') {
    if (rest[0] === 'check' || rest[0] === 'confirm') {
      await handleTerminalPairingCommand(rest, {
        createClient: () => controlCall(() => clientFor(dependencies)),
        output: outputFor(dependencies),
        setExitCode: dependencies?.setExitCode ?? ((code) => { process.exitCode = code; }),
      });
      return;
    }
    if (rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h')) {
      outputFor(dependencies)(`${machineHelp()}\n\nPair displays a two-minute code for this running daemon. Run machine pair check CODE on another terminal signed in to the same account and server.\nThe code identifies the existing machine and does not sign in or grant access.\nRun pair again to replace the code, or pair cancel to cancel it.`);
      return;
    }
    const cancel = rest[0] === 'cancel';
    const flags = parseFlags(cancel ? rest.slice(1) : rest, new Set(), new Set(['json']));
    if (cancel) {
      const receipt = await (dependencies?.cancelDevicePairing ?? cancelDaemonDevicePairing)();
      outputFor(dependencies)(flags.json === true ? JSON.stringify(receipt) : `Device pairing: ${receipt.status}`);
      return;
    }
    const receipt = await (dependencies?.createDevicePairing ?? createDaemonDevicePairing)();
    if (flags.json === true) outputFor(dependencies)(JSON.stringify(receipt));
    else {
      outputFor(dependencies)(`Device pairing code: ${receipt.code.slice(0, 4)}-${receipt.code.slice(4)}`);
      outputFor(dependencies)(`Machine: ${receipt.host} (${receipt.machineId})`);
      outputFor(dependencies)(`Server: ${receipt.serverUrl}`);
      outputFor(dependencies)(`Expires: ${new Date(receipt.expiresAt).toISOString()}`);
      outputFor(dependencies)('On another terminal using the same account and server, run: bellox machine pair check CODE; then confirm the displayed machine identity.');
    }
    return;
  }
  if (action !== 'list') throw new Error(`Unknown machine command: ${action}`);
  if (rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h')) {
    outputFor(dependencies)(machineHelp());
    return;
  }
  const flags = parseFlags(rest, new Set(), new Set(['json']));
  const client = await controlCall(() => clientFor(dependencies));
  const machines = await controlCall(() => client.listMachines());
  const receipt = machineListReceipt(machines);
  await Promise.all(machines.map(async (machine) => {
    if (!machine.active || classifyMachineKind(machine) !== 'happyherd-cli-daemon') return;
    try {
      const response = await client.callMachineRpc(machine, 'machine-capacity', {}, {
        connectTimeoutMs: 4_000,
        responseTimeoutMs: 4_000,
      });
      const capacity = MachineCapacitySchema.safeParse(response);
      if (capacity.success) receipt.machines.find((entry) => entry.id === machine.id)!.capacity = capacity.data;
    } catch {
      // Offline races, older daemons and unanswered requests leave capacity null.
    }
  }));
  if (flags.json === true) {
    outputFor(dependencies)(JSON.stringify(receipt));
    return;
  }
  const lines = receipt.machines.map((machine) => {
    const capacity = machine.capacity;
    const load = capacity
      ? [capacity.loadAverage.oneMinute, capacity.loadAverage.fiveMinutes, capacity.loadAverage.fifteenMinutes]
        .map((value) => value ?? '-').join('/') : '-';
    return `${machine.id}\t${machine.host ?? '-'}\t${machine.online ? 'online' : 'offline'}\t${machine.kind}\t${machine.sessionCreateSupported ? 'yes' : 'no'}\t${machine.availableProviders.join(',') || '-'}\t${capacity?.cpu.busyPercent ?? '-'}\t${load}\t${capacity?.memory.usedBytes ?? '-'}/${capacity?.memory.totalBytes ?? '-'}\t${capacity?.runningSessions ?? '-'}\t${capacity?.sampledAt ?? '-'}`;
  });
  outputFor(dependencies)(['ID\tHOST\tSTATUS\tKIND\tSESSION_CREATE\tPROVIDERS\tCPU%\tLOAD_1/5/15\tMEMORY_USED/TOTAL_BYTES\tSESSIONS\tSAMPLED_AT', ...lines].join('\n'));
}

async function handleSessionCommandUnchecked(
  args: string[],
  dependencies?: MachineCommandDependencies,
): Promise<void> {
  const [action, ...rest] = args;
  if (!action || action === 'help' || action === '--help' || action === '-h') {
    outputFor(dependencies)(sessionHelp());
    return;
  }
  if (action === 'side-chat') {
    if (rest.length === 0 || rest.includes('--help') || rest.includes('-h')) {
      outputFor(dependencies)(sideChatHelp());
      return;
    }
    await handleSideChatCommand(rest, {
      execute: dependencies?.manageLocalSideChat ?? manageDaemonSideChat,
      output: outputFor(dependencies),
      setExitCode: dependencies?.setExitCode,
    });
    return;
  }
  if (action === 'set-commander') {
    await handleSessionSetCommanderCommand(rest, dependencies);
    return;
  }
  if (action === 'set-project') {
    await handleSessionSetProjectCommand(rest, dependencies);
    return;
  }
  if (action === 'set-settings') {
    await handleSessionSettingsCommand(rest, {
      createClient: dependencies?.createClient,
      output: outputFor(dependencies),
    });
    return;
  }
  if (action === 'archive') {
    await handleSessionArchiveCommand(rest, {
      createClient: dependencies?.createClient,
      output: outputFor(dependencies),
    });
    return;
  }
  if (action === 'send' || action === 'inspect') {
    if (rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h')) {
      outputFor(dependencies)(sessionHelp());
      return;
    }
    const handler = action === 'send' ? handleLocalSessionSendCommand : handleLocalSessionInspectCommand;
    await handler(rest, {
      ...dependencies?.localSession,
      output: outputFor(dependencies),
      setExitCode: dependencies?.setExitCode,
    });
    return;
  }
  if (action === 'ensure-assistant') {
    if (rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h')) {
      outputFor(dependencies)(sessionHelp());
      return;
    }
    const flags = parseFlags(rest, new Set(), new Set(['json', 'fresh']));
    const receipt = await (dependencies?.ensureLocalAssistant ?? ensureDaemonAssistant)(flags.fresh === true);
    if (flags.json === true) {
      outputFor(dependencies)(JSON.stringify(receipt));
    } else {
      outputFor(dependencies)(`Assistant: ${receipt.status}${receipt.sessionId ? ` (${receipt.sessionId})` : ''}`);
      if (receipt.retiredSessionId) outputFor(dependencies)(`Archived Assistant: ${receipt.retiredSessionId}`);
    }
    if (receipt.status === 'waiting-for-provider' || !receipt.sessionId) {
      (dependencies?.setExitCode ?? ((code) => { process.exitCode = code; }))(1);
    }
    return;
  }
  if (action !== 'create') throw new Error(`Unknown session command: ${action}`);
  if (rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h')) {
    outputFor(dependencies)(sessionHelp());
    return;
  }
  const options = parseSessionCreateOptions(rest);
  let client: MachineControlClient | null = null;
  let selectedProject: DecryptedProject | null = null;
  if (options.projectId || !options.local) {
    client = await controlCall(() => clientFor(dependencies));
  }
  if (options.projectId) {
    selectedProject = await controlCall(() => client!.resolveProject(options.projectId!));
  }
  if (options.local) {
    const created = await (dependencies?.createLocalSession ?? spawnLocalDaemonSession)({
      directory: options.directory,
      agent: options.provider,
      approvedNewDirectoryCreation: options.createDirectory,
      ...(options.overrideResourceGuard ? { overrideResourceGuard: true } : {}),
      ...(options.model ? { modelMode: options.model } : {}),
      ...(options.effort ? { effortLevel: options.effort } : {}),
      ...(options.permission ? { permissionMode: options.permission } : {}),
      ...(options.commanderId ? { commanderId: options.commanderId } : {}),
      ...(options.isSuperSession ? { isSuperSession: true } : {}),
    });
    if (selectedProject) {
      try {
        const assigned = await controlCall(() => client!.setSessionProject(created.sessionId, selectedProject!.id));
        const commander = options.commanderId
          ? commanderReceiptFromSession(assigned, options.commanderId)
          : currentCommanderReceipt(assigned);
        const project = projectIdentity(selectedProject);
        const receipt = {
          schemaVersion: 1,
          type: 'session-created' as const,
          sessionId: created.sessionId,
          machine: created.machine,
          path: created.path,
          settings: created.settings,
          commander,
          project,
          ...(created.superSession ? { superSession: true } : {}),
        };
        if (options.json) outputFor(dependencies)(JSON.stringify(receipt));
        else {
          outputFor(dependencies)(`Created HappyHerd session ${created.sessionId} on ${created.machine.host} (${created.machine.id})`);
          outputFor(dependencies)(`Project: ${project!.name} (${project!.id})`);
          if (commander) outputFor(dependencies)(`Commander: ${commanderLabel(commander)}`);
        }
        return;
      } catch (error) {
        reportPartialCreate({
          sessionId: created.sessionId,
          machine: created.machine,
          path: created.path,
          settings: created.settings,
          commander: created.commander,
          ...(created.superSession ? { superSession: true } : {}),
        }, selectedProject, error, dependencies, options.json);
        return;
      }
    }
    const receipt = {
      schemaVersion: 1,
      type: 'session-created' as const,
      sessionId: created.sessionId,
      machine: created.machine,
      path: created.path,
      settings: created.settings,
      commander: created.commander,
      project: null,
      ...(created.superSession ? { superSession: true } : {}),
    };
    if (options.json) outputFor(dependencies)(JSON.stringify(receipt));
    else outputFor(dependencies)(`Created HappyHerd session ${created.sessionId} on ${created.machine.host} (${created.machine.id})`);
    return;
  }
  const remoteClient = client!;
  const selected = resolveMachineSelector(
    await controlCall(() => remoteClient.listMachines()),
    options.machineSelector,
  );
  const machine = await controlCall(() => remoteClient.resolveMachine(selected.id));
  if (machine.id !== selected.id) {
    throw new Error(`Machine ${selected.id} could not be refreshed exactly`);
  }
  validateSessionSettings(machine, options);
  const created = await controlCall(() => remoteClient.spawnSessionOnMachineConfirmed(machine, {
    directory: options.directory,
    approvedNewDirectoryCreation: options.createDirectory,
      ...(options.overrideResourceGuard ? { overrideResourceGuard: true } : {}),
    agent: options.provider,
    ...(options.model ? { modelMode: options.model } : {}),
    ...(options.effort ? { effortLevel: options.effort } : {}),
    ...(options.permission ? { permissionMode: options.permission } : {}),
    ...(options.commanderId ? { commanderId: options.commanderId } : {}),
    ...(options.isSuperSession ? { isSuperSession: true } : {}),
  }));
  let receiptSession = created.session;
  if (selectedProject) {
    try {
      receiptSession = await controlCall(() => remoteClient.setSessionProject(created.session.id, selectedProject!.id));
    } catch (error) {
      const commander = options.commanderId
        ? commanderReceiptFromSession(created.session, options.commanderId)
        : currentCommanderReceipt(created.session);
      reportPartialCreate({
        sessionId: created.session.id,
        machine: {
          id: machine.id,
          host: summaryMetadata(machine)?.host ?? null,
          platform: summaryMetadata(machine)?.platform ?? null,
        },
        path: options.directory,
        settings: created.settings,
        commander,
        ...(options.isSuperSession ? { superSession: true } : {}),
      }, selectedProject, error, dependencies, options.json);
      return;
    }
  }
  const commanderReceipt = options.commanderId
    ? commanderReceiptFromSession(receiptSession, options.commanderId)
    : currentCommanderReceipt(receiptSession);
  const project = projectIdentity(selectedProject);
  const metadata = summaryMetadata(machine);
  const receipt = {
    schemaVersion: 1,
    type: 'session-created' as const,
    sessionId: receiptSession.id,
    machine: {
      id: machine.id,
      host: metadata?.host ?? null,
      platform: metadata?.platform ?? null,
    },
    path: options.directory,
    settings: created.settings,
    commander: commanderReceipt,
    project,
    ...(options.isSuperSession ? { superSession: true } : {}),
  };
  if (options.json) {
    outputFor(dependencies)(JSON.stringify(receipt));
    return;
  }
  outputFor(dependencies)(`Created HappyHerd session ${receiptSession.id} on ${metadata?.host ?? machine.id} (${machine.id})`);
  outputFor(dependencies)(`Path: ${options.directory}`);
  outputFor(dependencies)(`Settings: ${JSON.stringify(created.settings)}`);
  if (commanderReceipt) outputFor(dependencies)(`Commander: ${commanderLabel(commanderReceipt)}`);
  if (project) outputFor(dependencies)(`Project: ${project.name} (${project.id})`);
  if (options.isSuperSession) outputFor(dependencies)('Super Session (Pinned)');
}

/** Resource refusals remain actionable for both people and agent callers. */
export async function handleSessionCommand(args: string[], dependencies?: MachineCommandDependencies): Promise<void> {
  try { await handleSessionCommandUnchecked(args, dependencies); }
  catch (error) {
    const resourceGuard = resourceGuardFailure(error);
    if (!resourceGuard) throw error;
    outputFor(dependencies)(args.includes('--json')
      ? JSON.stringify({ schemaVersion: 1, type: 'session-refused', success: false, ...resourceGuard })
      : resourceGuard.message);
    (dependencies?.setExitCode ?? ((code) => { process.exitCode = code; }))(1);
  }
}
