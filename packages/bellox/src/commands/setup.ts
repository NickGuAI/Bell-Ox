/**
 * Connects the tools that agents use on this machine: Google Workspace through
 * gwscli, GitHub through gh and TickTick through the ticktick CLI. Each tool keeps
 * its own sign-in. HappyHerd installs a missing tool, starts the tool's sign-in
 * in a terminal, reads the tool's own check and copies the tool's usage skill
 * into each agent's skills folder. It also keeps the task tracker pick and the
 * place of each account Project's tasks in the account settings, so every
 * machine reads the same values. A tool's output can carry a token, so it is
 * never printed or kept.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import spawn from 'cross-spawn';
import tweetnacl from 'tweetnacl';
import { z } from 'zod';
import { decodeBase64, encodeBase64 } from '@/api/encryption';
import { configuration } from '@/configuration';
import { BELLOX_COMMANDS, createGwscli, findGwscli, gwscliCommand, signedInProfile } from '@/google/gwscli';
import { ensureHub, HUB_TITLE, hubStore, type EnsuredHub } from '@/google/hub';
import { readGoogleSelection } from '@/google/managedFolder';
import { projectPath } from '@/projectPath';
import { readLocalHappyHerdAgentCredentials } from '@/resume/localHappyHerdAgentAuth';
import { createDefaultClient } from './machine';

type State = 'ready' | 'not-signed-in' | 'not-installed';
type Tracker = 'ticktick' | 'github';
type Check = { state: State; detail?: string };
type GoogleOptions = { credentials?: string };
type Ask = (question: string) => Promise<string | undefined>;
type Result = { integration: Integration; check: Check; skillInstalled?: boolean; skillError?: string };
type Project = { id: string; name: string };
type Places = Record<string, { name: string; place?: string }>;
type AccountSettings = Record<string, unknown>;
/** The Hub step: the Hub, or why there is none yet. */
type HubReport = EnsuredHub | { state: 'needs-drive-folder' } | { state: 'failed'; step: string };

export type SetupDependencies = {
    /** The account's Projects; by default through the account-control link. */
    listProjects?: () => Promise<Project[]>;
    /** Terminal questions and whether a terminal is attached; by default the process's own. */
    ask?: Ask;
    interactive?: boolean;
};

interface Integration {
    name: string;
    title: string;
    tool: string;
    install: { command: string; args: string[]; manual: string };
    signInNote?: string;
    check(): Promise<Check>;
    /** Asks first, then runs the tool's own sign-in; false when the User skipped it. */
    signIn(context: { google: GoogleOptions; ask: Ask }): Promise<boolean>;
}

const TRACKERS: readonly Tracker[] = ['ticktick', 'github'];
const STATE_LABELS: Record<State, string> = { ready: 'ready', 'not-signed-in': 'not signed in', 'not-installed': 'not installed' };
const CHECK_TIMEOUT_MS = 60_000;
const NETWORK_TIMEOUT_MS = 15_000;
const TRACKER_STEP = 'Choose the task tracker: `bellox setup --tracker ticktick` or `bellox setup --tracker github`.';
const PLACES: Record<Tracker, { label: string; example: string; valid: (place: string) => boolean }> = {
    ticktick: { label: 'TickTick list', example: 'LIST', valid: (place) => place.length > 0 },
    github: { label: 'GitHub repository', example: 'OWNER/REPO', valid: (place) => /^[\w.-]+\/[\w.-]+$/.test(place) },
};
const placesSchema = z.record(z.string(), z.object({ name: z.string(), place: z.string().optional() }));
const settingsResponseSchema = z.object({ settings: z.string().nullable(), settingsVersion: z.number() });
const settingsUpdateSchema = z.union([
    z.object({ success: z.literal(true) }),
    z.object({ success: z.literal(false), error: z.string(), currentVersion: z.number().optional(), currentSettings: z.string().nullable().optional() }),
]);
const NOT_LINKED = 'Account-level machine control is not linked. Run `bellox machine auth login` and approve the one-time link in the HappyHerd app.';

/**
 * Runs a tool. `capture` keeps stdout in memory for classification only;
 * `terminal` hands the terminal to the tool; `stderr` sends the tool's output
 * to stderr.
 */
function run(command: string, args: string[], output: 'capture' | 'terminal' | 'stderr'): Promise<{ missing: boolean; code: number | null; stdout: string }> {
    return new Promise((resolve) => {
        const stream = output === 'capture' ? 'pipe' : 2;
        const child = spawn(command, args, { stdio: output === 'terminal' ? 'inherit' : ['ignore', stream, stream] });
        let stdout = '';
        child.stdout?.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
        child.stderr?.resume();
        // A hung check is stopped. Unlike spawn's own timeout, this timer never
        // outlives a tool that is missing.
        const timer = output === 'capture' ? setTimeout(() => child.kill(), CHECK_TIMEOUT_MS).unref() : undefined;
        const done = (missing: boolean, code: number | null) => {
            clearTimeout(timer);
            resolve({ missing, code, stdout });
        };
        child.on('error', (error: NodeJS.ErrnoException) => done(error.code === 'ENOENT', null));
        child.on('close', (code) => done(false, code));
    });
}

/** Asks one question in the terminal; Ctrl+C or end of input gives undefined. */
async function askInTerminal(question: string): Promise<string | undefined> {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const skip = new AbortController();
    prompt.on('SIGINT', () => skip.abort());
    prompt.on('close', () => skip.abort());
    try {
        return (await prompt.question(question, { signal: skip.signal })).trim();
    } catch {
        process.stdout.write('\n');
        return undefined;
    } finally {
        prompt.close();
    }
}

/** Asks before a sign-in starts: Enter or y starts it; n, Ctrl+C or end of input skips it. */
async function confirm(ask: Ask, question: string): Promise<boolean> {
    const answer = (await ask(`${question} (Y/n) `))?.toLowerCase();
    return answer === '' || answer === 'y' || answer === 'yes';
}

const INTEGRATIONS: Integration[] = [
    {
        name: 'google-workspace',
        title: 'Google Workspace',
        tool: 'gwscli',
        install: {
            command: 'npm',
            args: ['install', '--global', '@googleworkspace/gwscli'],
            manual: 'install Node.js 22 or later, then run npm install --global @googleworkspace/gwscli',
        },
        signInNote: 'gwscli signs in with your own OAuth client: if it asks for one, create it as https://developers.google.com/workspace/guides/workspace-cli shows, then run `bellox setup google-workspace --credentials FILE`.',
        async check() {
            // Ready when gwscli names the signed-in account; each BellOx call checks that account again.
            const profile = await signedInProfile({ timeoutMs: CHECK_TIMEOUT_MS });
            if (profile.ok) return { state: 'ready' };
            if (profile.error.kind === 'not-installed') return { state: 'not-installed' };
            const detail = profile.error.kind === 'not-signed-in' ? 'no Google sign-in is stored for the commands BellOx runs' : profile.error.message;
            return { state: 'not-signed-in', detail: `gwscli: ${detail}` };
        },
        async signIn({ google, ask }) {
            if (!(await confirm(ask, 'Start the Google sign-in in your browser?'))) return false;
            // The gwscli that the check found, started as the adapter starts it: no shell on Windows.
            const gwscli = (...args: string[]) => run(...gwscliCommand(findGwscli() ?? 'gwscli', args), 'terminal');
            if (google.credentials) await gwscli('auth', 'setup', `--oauth_client_file=${resolve(google.credentials)}`);
            // One sign-in for every command BellOx runs, so no later call asks again.
            await gwscli('auth', 'login', ...BELLOX_COMMANDS);
            return true;
        },
    },
    {
        name: 'github',
        title: 'GitHub',
        tool: 'gh',
        install: { command: 'brew', args: ['install', 'gh'], manual: 'see https://cli.github.com for your system' },
        async check() {
            // gh checks every github.com account it holds; `--active` would narrow that but needs gh 2.57.
            const result = await run('gh', ['auth', 'status', '--hostname', 'github.com'], 'capture');
            if (result.missing) return { state: 'not-installed' };
            return result.code === 0
                ? { state: 'ready' }
                : { state: 'not-signed-in', detail: 'gh: a github.com account has no working sign-in, or GitHub could not be reached' };
        },
        async signIn({ ask }) {
            if (!(await confirm(ask, 'Start the GitHub sign-in in your browser?'))) return false;
            await run('gh', ['auth', 'login', '--hostname', 'github.com', '--web'], 'terminal');
            return true;
        },
    },
    {
        name: 'ticktick',
        title: 'TickTick',
        tool: 'ticktick',
        install: {
            command: 'npm',
            args: ['install', '--global', '@ticktick/ticktick-cli'],
            manual: 'install Node.js 20 or later, then run npm install --global @ticktick/ticktick-cli',
        },
        async check() {
            // When signed in, `ticktick auth status` also prints part of the access token.
            const result = await run('ticktick', ['auth', 'status'], 'capture');
            if (result.missing) return { state: 'not-installed' };
            const signedIn = result.code === 0 && /signed in/i.test(result.stdout) && !/not signed in/i.test(result.stdout);
            return signedIn ? { state: 'ready' } : { state: 'not-signed-in', detail: 'ticktick: no sign-in is stored' };
        },
        async signIn({ ask }) {
            if (!(await confirm(ask, 'Start the TickTick sign-in in your browser?'))) return false;
            await run('ticktick', ['auth', 'login'], 'terminal');
            return true;
        },
    },
];

function select(name: string | undefined): Integration[] {
    if (name === undefined) return INTEGRATIONS;
    const integration = INTEGRATIONS.find((candidate) => candidate.name === name);
    if (!integration) throw new Error(`Unknown integration: ${name}. Choose google-workspace, github or ticktick.`);
    return [integration];
}

function isTracker(value: unknown): value is Tracker {
    return TRACKERS.includes(value as Tracker);
}

/*
 * The tracker pick and the places are the keys taskTracker and taskPlaces of
 * the account settings that the app syncs through the server (its Features
 * switches live there too). The app seals them with the account secret, which
 * the account-control link holds and the CLI's own sign-in does not, and it
 * keeps keys it does not know when it saves.
 */
function accountLink(): { token: string; secret: Uint8Array } {
    const credentials = readLocalHappyHerdAgentCredentials();
    if (!credentials) throw new Error(NOT_LINKED);
    return credentials;
}

async function accountSettingsRequest(link: { token: string }, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
        response = await fetch(`${configuration.serverUrl.replace(/\/+$/, '')}/v1/account/settings`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
                Authorization: `Bearer ${link.token}`,
                'Content-Type': 'application/json',
                'X-Happy-Client': `cli/${configuration.currentCliVersion}`,
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
        });
    } catch (error) {
        const timedOut = error instanceof Error && error.name === 'TimeoutError';
        throw new Error(timedOut
            ? `The HappyHerd server did not answer within ${NETWORK_TIMEOUT_MS / 1000} seconds.`
            : `The HappyHerd server could not be reached: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) throw new Error(`The HappyHerd server answered ${response.status} for the account settings.`);
    return response.json();
}

function openSettings(sealed: string | null, secret: Uint8Array): AccountSettings {
    if (!sealed) return {};
    const bytes = decodeBase64(sealed);
    const nonceLength = tweetnacl.secretbox.nonceLength;
    const opened = tweetnacl.secretbox.open(bytes.slice(nonceLength), bytes.slice(0, nonceLength), secret);
    if (!opened) throw new Error('The account settings could not be opened with the account-control link. Run `bellox machine auth login` again.');
    const settings: unknown = JSON.parse(new TextDecoder().decode(opened));
    return settings && typeof settings === 'object' ? settings as AccountSettings : {};
}

function sealSettings(settings: AccountSettings, secret: Uint8Array): string {
    const nonce = tweetnacl.randomBytes(tweetnacl.secretbox.nonceLength);
    const box = tweetnacl.secretbox(new TextEncoder().encode(JSON.stringify(settings)), nonce, secret);
    const sealed = new Uint8Array(nonce.length + box.length);
    sealed.set(nonce);
    sealed.set(box, nonce.length);
    return encodeBase64(sealed);
}

async function readAccountSettings(): Promise<AccountSettings> {
    const link = accountLink();
    const current = settingsResponseSchema.parse(await accountSettingsRequest(link));
    return openSettings(current.settings, link.secret);
}

/** Saves onto the latest account settings with the server's version check, keeping every other key. */
async function updateAccountSettings(update: (settings: AccountSettings) => AccountSettings): Promise<void> {
    const link = accountLink();
    let current = settingsResponseSchema.parse(await accountSettingsRequest(link));
    for (let attempt = 0; attempt < 3; attempt++) {
        const settings = update(openSettings(current.settings, link.secret));
        const result = settingsUpdateSchema.parse(await accountSettingsRequest(link, {
            settings: sealSettings(settings, link.secret),
            expectedVersion: current.settingsVersion,
        }));
        if (result.success) return;
        if (result.error !== 'version-mismatch' || result.currentVersion === undefined) {
            throw new Error(`The HappyHerd server did not save the account settings: ${result.error}`);
        }
        current = { settings: result.currentSettings ?? null, settingsVersion: result.currentVersion };
    }
    throw new Error('The account settings kept changing while setup saved them. Run bellox setup again.');
}

function trackerOf(settings: AccountSettings | undefined): Tracker | null {
    return isTracker(settings?.taskTracker) ? settings.taskTracker : null;
}

function placesOf(settings: AccountSettings | undefined, tracker: Tracker): Places {
    const all = settings?.taskPlaces;
    const places = placesSchema.safeParse(all && typeof all === 'object' ? (all as Record<string, unknown>)[tracker] : undefined);
    return places.success ? places.data : {};
}

/** Reads the account settings, or gives the reason they cannot be read. */
async function tryAccountSettings(): Promise<{ settings?: AccountSettings; reason?: string }> {
    try {
        return { settings: await readAccountSettings() };
    } catch (error) {
        return { reason: error instanceof Error ? error.message : String(error) };
    }
}

function linkStep(reason: string | undefined): string {
    return `Link account control so the task tracker and each Project's place are kept with the account, then run \`bellox setup\` again. (${reason})`;
}

async function listAccountProjects(): Promise<Project[]> {
    const client = await createDefaultClient();
    return (await client.listProjects({ timeoutMs: NETWORK_TIMEOUT_MS })).map(({ id, name }) => ({ id, name }));
}

/** Finds a Project by exact ID, or by a name that only one Project has. */
function findProject<T extends { id: string; name: string }>(projects: T[], reference: string): T | undefined {
    const byName = projects.filter((project) => project.name === reference);
    const found = projects.find((project) => project.id === reference) ?? byName[0];
    if (found && found.id !== reference && byName.length > 1) throw new Error(`Several Projects are named ${reference}. Use the Project ID.`);
    return found;
}

/** Skills folders of the agents on this machine. Claude Code comes with HappyHerd. */
function skillFolders(): { provider: string; dir: string }[] {
    const home = homedir();
    const codexHome = process.env.CODEX_HOME || join(home, '.codex');
    const folders = [{ provider: 'claude', dir: join(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'skills') }];
    if (existsSync(codexHome)) folders.push({ provider: 'codex', dir: join(codexHome, 'skills') });
    if (['antigravity', 'antigravity-cli'].some((name) => existsSync(join(home, '.gemini', name)))) {
        folders.push({ provider: 'agy', dir: join(home, '.gemini', 'config', 'skills') });
    }
    return folders;
}

/**
 * Copies the usage skill shipped with this CLI into each folder, skipping an
 * identical copy. A folder that cannot be written does not stop the others;
 * the reason is returned.
 */
async function installSkill(integration: Integration, folders: { dir: string }[]): Promise<string | undefined> {
    const skill = `bellox-${integration.name}`;
    const source = await readFile(join(projectPath(), 'skills', skill, 'SKILL.md'), 'utf8');
    const failures: string[] = [];
    for (const { dir } of folders) {
        const target = join(dir, skill, 'SKILL.md');
        try {
            if (await readFile(target, 'utf8').catch(() => undefined) === source) continue;
            await mkdir(dirname(target), { recursive: true });
            await writeFile(target, source);
        } catch (error) {
            failures.push(error instanceof Error ? error.message : String(error));
        }
    }
    return failures.length > 0 ? failures.join('; ') : undefined;
}

function nextSteps({ integration, check, skillError }: Result, installAttempted: boolean): string[] {
    const steps: string[] = [];
    if (check.state === 'not-installed') {
        steps.push(installAttempted
            ? `Install ${integration.tool} (${integration.install.manual}), then run \`bellox setup ${integration.name}\`.`
            : `Run \`bellox setup ${integration.name}\` to install ${integration.tool} and its usage skill.`);
    } else if (check.state === 'not-signed-in') {
        steps.push([
            `Run \`bellox setup ${integration.name}\` in a terminal on this machine and finish the ${integration.title} sign-in in your browser.`,
            integration.signInNote,
            check.detail && `(${check.detail})`,
        ].filter(Boolean).join(' '));
    }
    if (skillError) {
        steps.push(`Copy the ${integration.tool} usage skill: ${skillError}. Make that folder writable, then run \`bellox setup ${integration.name}\`.`);
    }
    return steps;
}

function placeStep(tracker: Tracker, project: Project): string {
    return `Choose the ${PLACES[tracker].label} for Project ${project.name}'s tasks: \`bellox setup --project ${project.id} --place ${PLACES[tracker].example}\`.`;
}

const HUB_LABELS: Record<EnsuredHub['state'], string> = {
    created: 'copied from the template now',
    completed: 'its tabs filled in now',
    found: 'found in the BellOx Drive folder and recorded',
    kept: 'kept as it is',
};

/**
 * Copies the Hub template into the BellOx Drive folder once that folder is
 * chosen (hub/README.md). The Hub's ID is recorded in the BellOx home, so a
 * second run keeps it and copies nothing.
 */
async function setUpHub(home: string): Promise<HubReport> {
    const selection = await readGoogleSelection(home);
    if (!selection.ok) {
        return selection.error.kind === 'not-set-up'
            ? { state: 'needs-drive-folder' }
            : { state: 'failed', step: `${HUB_TITLE}: ${selection.error.message} ${selection.error.hint}` };
    }
    const result = await ensureHub(createGwscli({ account: selection.value.account }), selection.value.folder.id, hubStore(home));
    return result.ok ? result.value : { state: 'failed', step: `${HUB_TITLE}: ${result.error.message} ${result.error.hint}` };
}

function hubLine(hub: HubReport): string {
    if (hub.state === 'needs-drive-folder') {
        return `${HUB_TITLE}: not copied yet. Setup copies it once the BellOx Drive folder is chosen: run bellox drive ensure --account EMAIL, then bellox setup google-workspace again.`;
    }
    if (hub.state === 'failed') return `${HUB_TITLE}: not ready (see the next steps)`;
    return `${HUB_TITLE}: ${hub.link} (${HUB_LABELS[hub.state]}${hub.replaced ? `; it replaces ${hub.replaced}, which was deleted` : ''})`;
}

/** Prints the result and returns the exit status: 0 ready, 2 the User must act. */
function report(results: Result[], options: {
    json: boolean;
    /** Left out when the report has no task tracker: bellox integration. */
    tracker?: Tracker | null;
    /** false when the account settings could not be read. */
    trackerKnown?: boolean;
    trackerStep?: boolean;
    installAttempted: boolean;
    skillProviders?: string[];
    moreSteps?: string[];
    /** Left out when Google Workspace was not set up in this run. */
    hub?: HubReport;
}): number {
    const steps = results.flatMap((result) => nextSteps(result, options.installAttempted));
    if (options.hub?.state === 'failed') steps.push(options.hub.step);
    if (options.trackerStep && !options.tracker) steps.push(TRACKER_STEP);
    steps.push(...options.moreSteps ?? []);
    const hub = options.hub && ('link' in options.hub
        ? { state: options.hub.state, id: options.hub.id, link: options.hub.link, ...(options.hub.replaced ? { replaced: options.hub.replaced } : {}) }
        : { state: options.hub.state });
    if (options.json) {
        console.log(JSON.stringify({
            status: steps.length ? 'action-required' : 'ready',
            integrations: results.map(({ integration, check, skillInstalled, skillError }) => ({
                name: integration.name,
                title: integration.title,
                tool: integration.tool,
                state: check.state,
                ...(check.detail ? { detail: check.detail } : {}),
                ...(skillInstalled === undefined ? {} : { skillInstalled }),
                ...(skillError ? { skillError } : {}),
            })),
            ...(options.tracker === undefined ? {} : { tracker: options.tracker }),
            ...(hub ? { hub } : {}),
            ...(options.skillProviders ? { skillProviders: options.skillProviders } : {}),
            nextSteps: steps,
        }));
    } else {
        const lines = [
            `${'Integration'.padEnd(18)}${'Tool'.padEnd(10)}State`,
            ...results.map(({ integration, check }) => `${integration.name.padEnd(18)}${integration.tool.padEnd(10)}${STATE_LABELS[check.state]}`),
        ];
        if (options.hub) lines.push('', hubLine(options.hub));
        if (options.tracker !== undefined) {
            lines.push('', `Task tracker: ${options.tracker ?? (options.trackerKnown === false ? 'unknown' : 'not chosen')}`);
        }
        if (options.skillProviders && results.some((result) => result.skillInstalled)) {
            lines.push(`Usage skills installed for: ${options.skillProviders.join(', ')}`);
        }
        if (steps.length) lines.push('', 'Next steps:', ...steps.map((step) => `- ${step}`));
        console.log(lines.join('\n'));
    }
    return steps.length ? 2 : 0;
}

async function reportErrors(json: boolean, action: () => Promise<void>): Promise<void> {
    try {
        await action();
    } catch (error) {
        if (!json) throw error;
        console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        process.exitCode = 1;
    }
}

const INTEGRATION_NAMES = 'Integrations (NAME): google-workspace (gwscli), github (gh), ticktick (ticktick).';

const SETUP_HELP = `bellox setup - Connect Google Workspace, GitHub and TickTick on this machine

Usage:
  bellox setup --all [--tracker ticktick|github] [--json]
  bellox setup [NAME] [--tracker ticktick|github] [--json]
  bellox setup [NAME] --project PROJECT --place PLACE [--tracker ticktick|github] [--json]
  bellox setup google-workspace [--credentials FILE]

${INTEGRATION_NAMES}

Without NAME or --all, setup lists choices without probing any integration.
NAME selects one integration; --all explicitly selects all three. Their checks
may contact Google, GitHub or TickTick. Tracker/place flags alone only change
account settings and do not select integrations.

For selected integrations, setup runs the tool's own check. It installs
a missing tool with Homebrew or npm, or names the install step, and copies the
tool's usage skill into the skills folder of Claude Code, and of Codex and
Antigravity when they are on this machine. In a terminal it then asks before
it starts each tool's own sign-in in your browser; each question says how to
skip it. Google Workspace is ready when gwscli, Google's Workspace CLI, names
the signed-in account. Its one sign-in covers every Drive, Docs, Sheets and
profile command BellOx runs.

Once Google Workspace is ready and the BellOx Drive folder is chosen
(bellox drive ensure --account EMAIL), setup copies the Hub template into that
folder: one Google Doc named "BellOx Hub" with the tabs README, Projects and
Global Rules, where you give work by comment. Its ID is kept in the BellOx
home, so later runs reuse it and never copy the template again. A Hub already
in the folder is recorded and kept as it is.

A run with --all in a terminal ends by asking for the task tracker, then for the
place of each account Project's tasks in it: a TickTick list, or a GitHub
repository as OWNER/REPO. Run setup --all again to change them. --tracker sets the
tracker, and --project with --place sets one Project's place (by Project ID or
name), without a question. Both are kept with the account, so every machine
reads the same values; listing the Projects and reading or saving these needs
the account-control link (bellox machine auth login). A second run skips
integrations that are ready.

--credentials FILE gives gwscli your OAuth client (gwscli auth setup) before
the Google sign-in.

With --json, or without a terminal, setup starts no sign-in and asks nothing.
It prints each integration's state and the next steps for the User.
Agents: always pass --json.
Exit status: 0 ready, 2 the User must act (see the next steps), 1 error.
HappyHerd stores no token: each tool keeps its own sign-in.

Onboarding checklist: https://raw.githubusercontent.com/NickGuAI/HappyHerd/main/docs/onboarding.md
See also: bellox integration --help, bellox tracker --help`;

const INTEGRATION_HELP = `bellox integration - Show the integrations on this machine

Usage:
  bellox integration list [--json]
  bellox integration check [NAME] [--json]

${INTEGRATION_NAMES}

list shows Google Workspace, the integration BellOx needs, as ready, not
signed in or not installed, with the next steps, from gwscli's own check. It
runs neither gh nor ticktick, reads no account settings and always exits 0.
check does the same, or checks NAME, and exits 0 only when it is ready,
otherwise 2; github and ticktick are the tools bellox setup also connects.
Neither changes anything.
Set an integration up with: bellox setup NAME`;

const TRACKER_HELP = `bellox tracker - Show the task tracker chosen for the account

Usage:
  bellox tracker show [--project PROJECT] [--json]

The task tracker holds tasks and their state: ticktick or github. Each account
Project keeps its tasks in one place there: a TickTick list, or a GitHub
repository. Both are kept with the account and read through the account-control
link (bellox machine auth login). show prints the tracker and each Project's
place, or one Project's (by Project ID or name), with null for what is not
chosen. It changes nothing.
Choose or change them by running bellox setup --all in a terminal, or with
bellox setup --tracker ticktick|github and --project PROJECT --place PLACE.
Read and write tasks with the tracker's own tool: ticktick or gh.`;

export async function handleSetupCommand(args: string[], dependencies: SetupDependencies = {}): Promise<void> {
    const json = args.includes('--json');
    await reportErrors(json, async () => {
        const { values, positionals } = parseArgs({
            args,
            allowPositionals: true,
            options: {
                json: { type: 'boolean' },
                help: { type: 'boolean', short: 'h' },
                all: { type: 'boolean' },
                tracker: { type: 'string' },
                project: { type: 'string' },
                place: { type: 'string' },
                credentials: { type: 'string' },
            },
        });
        if (values.help || positionals[0] === 'help') {
            console.log(SETUP_HELP);
            return;
        }
        if (positionals.length > 1) throw new Error('Usage: bellox setup [NAME] [--tracker ticktick|github] [--json]');
        const name = positionals[0];
        if (name && values.all) throw new Error('Choose NAME or --all, not both.');
        const selected = name ? select(name) : values.all ? select(undefined) : [];
        if (values.tracker !== undefined && !isTracker(values.tracker)) {
            throw new Error(`Unknown task tracker: ${values.tracker}. Choose ticktick or github.`);
        }
        const google: GoogleOptions = { credentials: values.credentials };
        if (!selected.some((integration) => integration.name === 'google-workspace') && google.credentials !== undefined) {
            throw new Error('--credentials requires google-workspace or --all.');
        }
        if (selected.length === 0 && values.tracker === undefined && values.project === undefined && values.place === undefined) {
            const nextSteps = ['Choose an integration: bellox setup google-workspace, bellox setup github, or bellox setup ticktick. Use bellox setup --all to select all three.'];
            console.log(json ? JSON.stringify({ status: 'action-required', integrations: [], tracker: null, nextSteps }) : nextSteps.join('\n'));
            process.exitCode = 2;
            return;
        }
        const listProjects = dependencies.listProjects ?? listAccountProjects;

        // A pick or a place given as an option is saved with the account: check
        // the link, the tracker, the place and the Project before anything changes.
        let account: AccountSettings | undefined;
        let accountReason: string | undefined;
        let givenPlace: { tracker: Tracker; project: Project; place: string } | undefined;
        let projects: Project[] | undefined;
        if (values.project !== undefined || values.place !== undefined) {
            if (values.project === undefined || values.place === undefined) throw new Error('--project and --place go together.');
        }
        if (values.tracker !== undefined || values.project !== undefined) account = await readAccountSettings();
        if (values.project !== undefined && values.place !== undefined) {
            const tracker = (values.tracker as Tracker | undefined) ?? trackerOf(account);
            if (!tracker) throw new Error('Choose the task tracker with --tracker ticktick or --tracker github before a place.');
            const place = values.place.trim();
            if (!PLACES[tracker].valid(place)) throw new Error(`A ${PLACES[tracker].label} place looks like ${PLACES[tracker].example}.`);
            projects = await listProjects();
            const project = findProject(projects, values.project);
            if (!project) throw new Error(`No Project ${values.project} in this account. Run bellox project list.`);
            givenPlace = { tracker, project, place };
        }

        const interactive = dependencies.interactive ?? (!json && process.stdin.isTTY === true && process.stdout.isTTY === true);
        const ask = dependencies.ask ?? askInTerminal;
        const say = (line: string) => { if (interactive) console.log(line); };
        const folders = selected.length ? skillFolders() : [];
        const results: Result[] = [];
        for (const integration of selected) {
            const label = `${integration.title} (${integration.tool})`;
            let check = await integration.check();
            if (check.state === 'not-installed') {
                say(`${label}: installing with ${[integration.install.command, ...integration.install.args].join(' ')}`);
                const installed = await run(integration.install.command, integration.install.args, interactive ? 'terminal' : 'stderr');
                if (installed.code === 0) check = await integration.check();
            }
            const skillError = check.state === 'not-installed' ? undefined : await installSkill(integration, folders);
            say(`${label}: ${STATE_LABELS[check.state]}`);
            if (check.state === 'not-signed-in' && interactive && await integration.signIn({ google, ask })) {
                check = await integration.check();
                say(`${label}: ${STATE_LABELS[check.state]}`);
            }
            results.push({ integration, check, skillInstalled: check.state !== 'not-installed' && !skillError, skillError });
        }
        const googleReady = results.some(({ integration, check }) => integration.name === 'google-workspace' && check.state === 'ready');
        const hub = googleReady ? await setUpHub(configuration.happyHomeDir) : undefined;

        if (!account) ({ settings: account, reason: accountReason } = await tryAccountSettings());
        const saved = trackerOf(account);
        let tracker = saved;
        const placeSteps: string[] = [];
        let places: Places | undefined;
        if (account) {
            // In a terminal a full run always offers the pick, so running setup again changes it.
            // Options set the pick and a place without a question.
            const askTracker = interactive && values.all === true && values.tracker === undefined && values.project === undefined;
            let pick = values.tracker as Tracker | undefined;
            if (askTracker) {
                while (!pick) {
                    const answer = (await ask(`Task tracker (ticktick or github, empty ${saved ? `keeps ${saved}` : 'to choose later'}): `))?.toLowerCase();
                    if (!answer) break;
                    if (isTracker(answer)) pick = answer;
                }
            }
            tracker = pick ?? saved;

            // The place of each account Project's tasks in the tracker.
            if (tracker && (!name || givenPlace?.tracker === tracker)) {
                let reason: string | undefined;
                if (!projects) {
                    try {
                        projects = await listProjects();
                    } catch (error) {
                        reason = error instanceof Error ? error.message : String(error);
                    }
                }
                if (projects) {
                    const current = placesOf(account, tracker);
                    const chosen: Places = Object.fromEntries(projects.map((project) => {
                        const place = givenPlace?.tracker === tracker && givenPlace.project.id === project.id ? givenPlace.place : current[project.id]?.place;
                        return [project.id, { name: project.name, ...(place ? { place } : {}) }];
                    }));
                    if (askTracker) {
                        for (const project of projects) {
                            const kept = chosen[project.id].place;
                            for (;;) {
                                const answer = await ask(`${PLACES[tracker].label}${tracker === 'github' ? ' (OWNER/REPO)' : ''} for Project ${project.name} (empty ${kept ? `keeps ${kept}` : 'skips'}): `);
                                if (!answer) break;
                                if (PLACES[tracker].valid(answer)) {
                                    chosen[project.id].place = answer;
                                    break;
                                }
                            }
                        }
                    }
                    if (JSON.stringify(chosen) !== JSON.stringify(current)) places = chosen;
                    if (!name) placeSteps.push(...projects.filter((project) => !chosen[project.id].place).map((project) => placeStep(tracker!, project)));
                } else {
                    placeSteps.push(`List the account's Projects to choose where each keeps its tasks, then run \`bellox setup\` again. (${reason})`);
                }
            }

            if (tracker !== saved || places) {
                const pickToSave = tracker;
                const placesToSave = places;
                await updateAccountSettings((latest) => ({
                    ...latest,
                    taskTracker: pickToSave,
                    ...(placesToSave && pickToSave ? {
                        taskPlaces: { ...(latest.taskPlaces && typeof latest.taskPlaces === 'object' ? latest.taskPlaces : {}), [pickToSave]: placesToSave },
                    } : {}),
                }));
            }
        } else if (!name) {
            placeSteps.push(linkStep(accountReason));
        }

        if (interactive) console.log('');
        process.exitCode = report(results, {
            json,
            tracker,
            trackerKnown: account !== undefined,
            trackerStep: !name && account !== undefined,
            installAttempted: true,
            skillProviders: folders.map((folder) => folder.provider),
            moreSteps: placeSteps,
            hub,
        });
    });
}

export async function handleIntegrationCommand(args: string[]): Promise<void> {
    const json = args.includes('--json');
    await reportErrors(json, async () => {
        const { values, positionals } = parseArgs({
            args,
            allowPositionals: true,
            options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
        });
        const [action, name, ...extra] = positionals;
        if (values.help || action === undefined || action === 'help') {
            console.log(INTEGRATION_HELP);
            return;
        }
        if (action !== 'list' && action !== 'check') throw new Error(`Unknown integration command: ${action}`);
        if (extra.length > 0 || (action === 'list' && name !== undefined)) {
            throw new Error(`Usage: bellox integration ${action === 'list' ? 'list' : 'check [NAME]'} [--json]`);
        }
        // BellOx needs Google Workspace only. GitHub and TickTick are checked by name, for the
        // usage skills that setup still installs; neither they nor the task tracker are listed.
        const selected = select(name ?? 'google-workspace');
        const checks = await Promise.all(selected.map((integration) => integration.check()));
        const status = report(selected.map((integration, index) => ({ integration, check: checks[index] })), { json, installAttempted: false });
        process.exitCode = action === 'check' ? status : 0;
    });
}

export async function handleTrackerCommand(args: string[]): Promise<void> {
    const json = args.includes('--json');
    await reportErrors(json, async () => {
        const { values, positionals } = parseArgs({
            args,
            allowPositionals: true,
            options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, project: { type: 'string' } },
        });
        if (values.help || positionals[0] === undefined || positionals[0] === 'help') {
            console.log(TRACKER_HELP);
            return;
        }
        if (positionals[0] !== 'show' || positionals.length > 1) throw new Error('Usage: bellox tracker show [--project PROJECT] [--json]');
        const account = await readAccountSettings();
        const tracker = trackerOf(account);
        const projects = Object.entries(tracker ? placesOf(account, tracker) : {})
            .map(([id, entry]) => ({ id, name: entry.name, place: entry.place ?? null }))
            .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
        const line = (project: { name: string; place: string | null }) => `${project.name}: ${project.place ?? 'not chosen'}`;
        if (values.project !== undefined) {
            const project = findProject(projects, values.project) ?? null;
            console.log(json ? JSON.stringify({ tracker, project }) : project ? line(project) : `No place is chosen for Project ${values.project}.`);
            return;
        }
        if (json) {
            console.log(JSON.stringify({ tracker, projects }));
            return;
        }
        console.log(tracker ? [tracker, ...projects.map(line)].join('\n') : `No task tracker is chosen. ${TRACKER_STEP}`);
    });
}
