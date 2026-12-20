/**
 * The rest of the first run of bare `bellox setup`, once the account is ready
 * (docs/ONBOARDING.md, steps 6 to 8): the BellOx folder in Google Drive, the
 * Hub copied into it and OldBlue, then the handover text of hub/HANDOVER.md
 * with the real links. Each step runs only when the step before it is done,
 * and running setup again keeps what is done.
 *
 * Setup uses the Google account BellOx already uses, or, in a terminal, the
 * account gwscli is signed in as once the user says yes. It never picks an
 * account by itself, never switches the saved one and never starts a sign-in,
 * which could ask Google for more access. OldBlue runs in the BellOx daemon,
 * which setup starts only when the user says yes in a terminal. OldBlue is
 * ready only when this machine's daemon runs its session: a session ID alone,
 * from another machine or of a stopped session, is not enough. Setup turns on
 * no comment watcher and installs no schedule. Its handover gives the links
 * whenever the Hub is ready, and the watcher step and the first request only
 * once OldBlue is ready. Whatever is missing becomes a next step.
 */
import { ensureBelloxHub, HUB_STATE_LABELS } from '@/commands/hub';
import { checkIfDaemonRunningAndCleanupStaleState, ensureDaemonAssistant, listDaemonSessions } from '@/daemon/controlClient';
import type { DefaultAssistantReceipt } from '@/daemon/defaultAssistant';
import { ensureDaemonRunning } from '@/daemon/ensureDaemonRunning';
import { createGwscli, signedInProfile } from '@/google/gwscli';
import { HUB_TITLE } from '@/google/hub';
import { ensureManagedFolder, folderLink, MANAGED_FOLDER_NAME, managedFolderStore, readGoogleSelection } from '@/google/managedFolder';

/** hub/HANDOVER.md between its two rules. Its test keeps them the same: change both together. */
export const HANDOVER = `Your BellOx Hub is ready: {{HUB_LINK}}

It is a Google Doc in the BellOx folder of your Google Drive ({{FOLDER_LINK}}). Everything BellOx makes goes into that folder.

How it works:

1. Each Project gets a page in the Hub, kept by its own project manager (PM).
2. To give work, select some text on the Project's page and add a comment that says what you want.
3. The PM answers in the comment thread, starts the work, and shows it on the page: In Flight while it runs, Review when it waits for you, Completed with a link when it is done.
4. When you are done with a thread, resolve it. Agents never resolve your threads.

The README tab lists who may give work by comment. At first the list holds only you; to add someone, type @ and their name in that list.

Comments get answers only while the comment watcher runs, and you turn it on yourself. With the BellOx daemon and OldBlue running on this machine, run this in a terminal here:

    bellox hub watch --json

It sets up one automation that, every minute, reads the Hub, passes on the comments of the people on the list and posts the answers in their threads. It runs only while the BellOx daemon runs on this machine, so keep the daemon running. Comments you leave before that wait for its first pass.

To start, once the watcher runs, comment on the Projects tab with the first Project you want and the folder on this machine for its work, as the absolute path of a folder that exists, for example "Start a Project for the spring newsletter in /path/to/newsletter". If the path is missing, or the folder does not exist, I ask you for it before I create anything. Then I create the Project and its PM, and add its page to the Hub.`;

/** Where the handover's second part starts: the watcher step, then the request to start a Project. */
const WATCHER_STEP = '\n\nComments get answers only while the comment watcher runs';

/** Ends the handover's first part while OldBlue does not run on this machine. */
export const LATER = 'Once OldBlue runs on this machine, setup also gives you the comment watcher step and how to start your first Project.';

/**
 * The handover text with the Hub's link and the BellOx Drive folder's link
 * filled in. Only while OldBlue runs on this machine does it go on to the
 * watcher step and the request to start a Project.
 */
export function handover(links: { hub: string; folder: string }, oldBlueReady: boolean): string {
  const text = oldBlueReady ? HANDOVER : `${HANDOVER.slice(0, HANDOVER.indexOf(WATCHER_STEP))}\n\n${LATER}`;
  return text.replace('{{HUB_LINK}}', () => links.hub).replace('{{FOLDER_LINK}}', () => links.folder);
}

/** The local BellOx daemon, which runs OldBlue. Tests replace it. */
export interface FirstRunDaemon {
  running(): Promise<boolean>;
  /** Starts the daemon in the background. */
  start(): Promise<void>;
  /** Starts OldBlue, or reuses it; never a fresh one. */
  ensureOldBlue(): Promise<DefaultAssistantReceipt>;
  /** The IDs of the sessions this daemon runs now. */
  sessions(): Promise<string[]>;
}

export interface FirstRunOptions {
  homeDir: string;
  /** Receives the whole report in one call, after the last step. */
  output: (text: string) => void;
  /** True when a person can answer questions in this terminal. */
  interactive: boolean;
  /** Asks one question; Ctrl+C or the end of input gives undefined. */
  ask: (question: string) => Promise<string | undefined>;
  daemon?: FirstRunDaemon;
}

const LOCAL_DAEMON: FirstRunDaemon = {
  running: () => checkIfDaemonRunningAndCleanupStaleState(),
  start: () => ensureDaemonRunning(),
  ensureOldBlue: () => ensureDaemonAssistant(false),
  sessions: async () => (await listDaemonSessions()).map((session) => session.happySessionId),
};

const PROFILE_TIMEOUT_MS = 60_000;
const NO_DAEMON = /no daemon running|daemon is not running/i;
const START_DAEMON = 'Start the BellOx daemon: bellox daemon start.';
const SIGN_IN_STEP = 'Sign in to Google for the commands BellOx runs: bellox setup google-workspace. It installs gwscli when it is missing and asks before it opens your browser.';

type Report = { lines: string[]; steps: string[] };

/** Enter takes the default; Ctrl+C or the end of input is always no. */
function agreed(answer: string | undefined, byDefault: boolean): boolean {
  if (answer === undefined) return false;
  const word = answer.trim().toLowerCase();
  return word === '' ? byDefault : word === 'y' || word === 'yes';
}

/** The Google account BellOx uses: the saved one, or the signed-in one that the user accepts here. */
async function googleAccount(options: FirstRunOptions, report: Report): Promise<{ account: string; saved: boolean } | undefined> {
  const selection = await readGoogleSelection(options.homeDir);
  if (selection.ok) return { account: selection.value.account, saved: true };
  if (selection.error.kind === 'failed') {
    report.lines.push(`Google account: ${selection.error.message}`);
    report.steps.push(selection.error.hint);
    return undefined;
  }
  const profile = await signedInProfile({ timeoutMs: PROFILE_TIMEOUT_MS });
  if (!profile.ok) {
    const { kind, message, hint } = profile.error;
    const missing = kind === 'not-installed' ? 'gwscli, Google\'s Workspace CLI, is not installed'
      : kind === 'not-signed-in' ? 'gwscli holds no Google sign-in for the commands BellOx runs' : message;
    report.lines.push(`Google account: ${missing}`);
    report.steps.push(['not-installed', 'not-signed-in', 'no-access'].includes(kind) ? SIGN_IN_STEP : hint);
    return undefined;
  }
  const email = profile.value.emailAddress;
  const question = `Use the Google account ${email} for BellOx? BellOx keeps its Drive folder and Hub there. (y/N) `;
  if (options.interactive && agreed(await options.ask(question), false)) return { account: email, saved: false };
  report.lines.push(`Google account: not chosen yet (gwscli is signed in as ${email})`);
  report.steps.push(`Choose the Google account BellOx uses: bellox drive ensure --account EMAIL. gwscli must be signed in as that account; it is signed in as ${email} now.`);
  return undefined;
}

/** The BellOx Drive folder, then the Hub in it. Returns their links once both are ready. */
async function driveAndHub(options: FirstRunOptions, report: Report): Promise<{ hub: string; folder: string } | undefined> {
  const chosen = await googleAccount(options, report);
  if (!chosen) return undefined;
  report.lines.push(`Google account: ${chosen.account}`);

  const ensured = await ensureManagedFolder(createGwscli({ account: chosen.account }), managedFolderStore(options.homeDir));
  if (!ensured.ok) {
    report.lines.push(`${MANAGED_FOLDER_NAME} Drive folder: ${ensured.error.message}`,
      ...('matches' in ensured ? ensured.matches.map((match) => `  ${folderLink(match.id)}`) : []));
    report.steps.push(ensured.error.hint);
    return undefined;
  }
  const { folder, created, replaced } = ensured.value;
  const state = created ? 'created now' : chosen.saved && !replaced ? 'kept' : 'found in your My Drive';
  report.lines.push(`${MANAGED_FOLDER_NAME} Drive folder: ${folderLink(folder.id)} (${state}${replaced ? `; it replaces ${replaced}, which is gone` : ''})`);

  const hub = await ensureBelloxHub(options.homeDir);
  if (!('link' in hub)) {
    report.lines.push(`${HUB_TITLE}: ${hub.error}`);
    report.steps.push(hub.hint);
    return undefined;
  }
  report.lines.push(`${HUB_TITLE}: ${hub.link} (${HUB_STATE_LABELS[hub.state]}${hub.replaced ? `; it replaces ${hub.replaced}, which was deleted` : ''})`);
  return { hub: hub.link, folder: folderLink(folder.id) };
}

/** Starts OldBlue, or reuses it, through the daemon. True only when this machine's daemon runs it. */
async function oldBlue(options: FirstRunOptions, report: Report): Promise<boolean> {
  const daemon = options.daemon ?? LOCAL_DAEMON;
  let receipt: DefaultAssistantReceipt;
  let runningHere: string[];
  try {
    let running = await daemon.running();
    const question = 'Start the BellOx daemon, which runs OldBlue? It keeps running in the background until bellox daemon stop. (Y/n) ';
    if (!running && options.interactive && agreed(await options.ask(question), true)) {
      await daemon.start();
      running = true;
    }
    if (!running) {
      report.lines.push('OldBlue: not started; the BellOx daemon, which runs it, is not running');
      report.steps.push(START_DAEMON);
      return false;
    }
    receipt = await daemon.ensureOldBlue();
    runningHere = receipt.sessionId ? await daemon.sessions() : [];
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    report.lines.push(`OldBlue: not started: ${reason}`);
    report.steps.push(NO_DAEMON.test(reason) ? START_DAEMON : 'Check the BellOx daemon: bellox daemon status.');
    return false;
  }
  if (receipt.status === 'waiting-for-provider' || !receipt.sessionId) {
    report.lines.push('OldBlue: waiting for a coding agent on this machine');
    report.steps.push('Install a coding agent, such as Codex or Claude Code, and sign in to it.');
    return false;
  }
  // A session ID alone, from another machine or of a stopped session, does not deliver comments here.
  if (!runningHere.includes(receipt.sessionId)) {
    report.lines.push(`OldBlue: session ${receipt.sessionId} does not run on this machine`);
    report.steps.push('OldBlue must run on this machine before it takes work by comment here. Check it: bellox oldblue ensure --json.');
    return false;
  }
  report.lines.push(`OldBlue: ${receipt.status}, running on this machine (session ${receipt.sessionId})`);
  return true;
}

/**
 * Runs the steps that follow the account and prints one report: a line for
 * each step, then the next steps while some remain, then the handover once
 * the Hub is ready, whole only while OldBlue runs on this machine. Returns the
 * exit status: 0 done, 2 the user must act.
 */
export async function runFirstRun(options: FirstRunOptions): Promise<0 | 2> {
  const report: Report = { lines: [], steps: [] };
  const links = await driveAndHub(options, report);
  const ready = links ? await oldBlue(options, report) : false;
  if (!links) report.lines.push('OldBlue: starts once the Hub is ready');

  // What remains comes before the handover, which asks for a comment.
  const text = ['', ...report.lines];
  if (report.steps.length > 0) {
    text.push('', 'Next steps:', ...report.steps.map((step) => `- ${step}`),
      '', 'Then run bellox setup again: it keeps what is done and goes on.');
  }
  if (links) text.push('', handover(links, ready));
  options.output(text.join('\n'));
  return report.steps.length > 0 ? 2 : 0;
}
