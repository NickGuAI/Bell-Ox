/** Generic product guidance. Existing user files are never replaced. */
export const SHARED_ENTRY_MARKDOWN = `# BellOx shared knowledge

Read [BellOx operations and CLI](bellox-cli.md) before setup, working with
the coordinator or project managers, or using integrations. Use the installed command's
help for exact options and the selected machine's provider capabilities.

This directory is the shared context entry point for the configured BellOx
home. Follow user authority and the applicable project instructions. These
shared guides contain no personal agent definition and do not authorize
changes to another installation, account, or project.
`;

export function globalAgentsMarkdown(): string {
  return `# BellOx shared instructions

Read the [shared knowledge entry](agentcontext/README.md), then the relevant
[BellOx operations and CLI guidance](agentcontext/bellox-cli.md). These paths
are relative to this file in the configured BellOx home.

Preserve user authority and applicable project guidance. Use supported CLI
commands for runtime state. Do not copy credentials into prompts, logs, or
artifacts. Explicit guide and imported runtime commands seed missing generic
guidance only; seeding does not create agent personalities, sign in, start a
daemon, or create a provider session.
Installation and version probes do not create the BellOx home.
`;
}

export const SHARED_CLI_MARKDOWN = `# BellOx operations and CLI

Return to the [shared entry point](README.md). This guide accompanies the
installed command and does not require a source checkout.

## Home and configuration

BellOx uses BELLOX_HOME_DIR when set, otherwise ~/.bellox. It never selects an
existing HappyHerd or historical home automatically. HAPPYHERD_HOME_DIR and
HAPPY_HOME_DIR do not select the BellOx home. Do not copy another product's
credentials or runtime files into it.

Paths below are relative to the BellOx home:

- AGENTS.md: user-owned global instructions.
- agentcontext/README.md: shared entry point.
- agentcontext/bellox-cli.md: this operations guide.
- settings.json: local settings.
- logs/: diagnostic logs.

Explicit guide and imported runtime commands seed missing guidance. Existing
user-owned guidance is preserved on later runs; native setup, installation,
top-level help and version probes do not seed it.

## Safe command discovery

The public executable is bellox. These commands show usage without signing in,
starting the daemon, or starting a provider session:

~~~sh
bellox --help
bellox setup --help
bellox oldblue --help
bellox pm --help
bellox worker --help
bellox drive --help
bellox hub --help
bellox access --help
bellox memory --help
bellox backup --help
bellox archive --help
bellox credentials --help
bellox integration --help
bellox tracker --help
~~~

Top-level help prints BellOx's native command guide without invoking a provider.
Provider launch routes can start real work; do not use those routes as help probes.
Use the selected machine's advertised provider, model, effort and permission
values rather than inventing settings.

## Default setup and native roles

~~~text
bellox setup -> Google sign-in -> Drive folder + Hub -> coordinator -> cron Hub check
Projects comment -> coordinator -> Project tab + PM -> answer or worker -> PM review -> reply
~~~

Bare bellox runs bellox setup. On Linux or macOS with cron, setup installs
Google's Workspace CLI if needed, completes or reuses its sign-in, creates or
reuses the BellOx Drive folder and Hub, prepares the coordinator, and installs a
once-per-minute Hub check. No BellOx account, server or daemon is required.
BellOx neither ships nor starts a sync server; bellox server is retired.

Install and sign in to Codex or Claude Code first. A new coordinator uses Codex
when it is on PATH, otherwise Claude Code; --provider codex|claude chooses, and
with neither installed setup stops before Google. Saved sessions keep their
engine. New PMs inherit the coordinator's engine unless explicitly selected.
Google and the provider keep their own sign-in; setup never switches a saved
Google account or engine.

Comment on the Hub's Projects tab to create or reuse a Project and its PM.
To use an existing absolute workspace, register the native PM first:

~~~sh
bellox setup --independent --project PROJECT_ID --path ABSOLUTE_PATH
bellox oldblue status --json
bellox pm list --json
bellox pm show PROJECT_ID --json
bellox pm send --project PROJECT_ID --json < message.txt
~~~

--independent prepares native sessions only: no Google, Hub or schedule. After
normal setup, a Projects comment naming the exact Project ID attaches that PM
and workspace to the Hub. bellox oldblue status and bellox oldblue show read the
saved native coordinator record; pm list/show read native PM records. Saved
does not mean currently running. pm send reads stdin and resumes that PM's
saved session. A busy session must finish before another turn.

bellox hub watch installs the cron check; --once runs one pass. It checks the
allowed authors, routes comments and worker results to the roles, and posts
one reply in the original thread. The PM reviews and accepts worker results.
Native roles and direct workers are read-only. Follow
the watched turn's JSON contract; do not use legacy reply envelopes or post a
second reply yourself. Uncertain turns or replies are never replayed automatically.

bellox worker start/result/accept runs a task, returns its result to the same
PM and records explicit acceptance. Direct routes are --via codex or claude;
--via happyherd uses a separately installed HappyHerd, and --via ssh requires
an opted-in remote target. Use the same task ID and route throughout.

## Optional HappyHerd runtime and explicit roles

Imported session, machine, account and automation commands are separate from
native setup. They require an already configured HappyHerd service runtime.
Ordinary sign-in, account-control approval and provider sign-in are distinct.
Do not use legacy roles or service setup to repair a native PM or coordinator.

bellox oldblue ensure manages the runtime's coordinator, not the native one.
Its --fresh option stops and archives that runtime conversation before creating
a replacement; use it only with authority for that change on the owning machine.
bellox pm create and pm remove likewise operate on runtime PMs. Use
bellox pm list --legacy and bellox pm show PROJECT_ID --legacy to inspect those
records. Without --legacy, list/show inspect native PMs. Runtime removal keeps
memory and discussion and does not remove a native PM.

bellox auth manages ordinary sign-in. bellox machine auth manages the separate
account-control link used by Project and remote-machine operations. Provider
sign-in belongs to the selected provider's supported tools. Never print tokens
or copy them between unrelated accounts or installations.

Use bellox session create with an existing absolute workspace and the intended
provider. Creation returns a session ID but does not send the task. Use
bellox session send with a text file and stable message ID; retry an uncertain
send with that same ID and inspect the receipt. A queue receipt is not proof
that the task completed. Read replies with bellox session inspect.

bellox resume keeps the existing session identity and provider continuation.
bellox session archive closes child sessions, stops the session and preserves
its history. Account-wide actions require the account-control link.

Inspect these optional commands through their own help before using them:

~~~sh
bellox session --help
bellox session send --help
bellox machine --help
bellox commander --help
bellox automation --help
bellox auth --help
bellox doctor --help
~~~

bellox doctor inspects local configuration, authentication presence, processes
and logs. doctor clean terminates matching BellOx processes and can interrupt
work; run it only with authority for that lifecycle change. Do not treat a
restart, cleanup or reset as a read-only diagnostic.

## BellOx Drive folder

~~~sh
bellox drive show --json
bellox drive ensure --account EMAIL --json
bellox drive ensure --json
~~~

BellOx keeps its files in one folder named BellOx at the top of My Drive; the
user does not choose it. google/drive-folder.json in the BellOx home holds its
ID and name with the Google account BellOx uses. show reads them, with the
Drive link, without a network call; unset values are null. ensure checks the
saved folder by ID, or finds the one folder named BellOx that the account owns,
or creates it when there is none, and saves it. When two or more match, it
lists them, changes nothing and exits non-zero; the user keeps one. ensure
--account EMAIL chooses the account and saves it on success; later runs use the
saved account. Without a given or saved account, ensure runs nothing.

Google access goes through gwscli, Google's Workspace CLI, signed in as one
account; BellOx stores no Google token. Each run first checks that gwscli is
signed in as that account and stops when it is not. Without gwscli or its
sign-in, ensure exits non-zero and names the step: bellox setup
google-workspace. This record stays on this machine; ensure never moves
documents.

## Integrations

Explicit bellox setup google-workspace, github or ticktick connects the selected
tool; --all selects all integrations. Google Workspace goes through gwscli.
bellox integration list shows Google Workspace only; check NAME also takes
github and ticktick. --credentials FILE supplies Google's OAuth client during
native setup or explicit Google setup. Tracker and Project-place settings are
separate account-control operations, not requirements for native onboarding.
Use command help and report missing access without changing another account.

Automations, context and session tools operate within this installation.
Their existence is not permission to run jobs, contact services, or change a
project. Use explicit task authority and verify results through their owners.
`;
