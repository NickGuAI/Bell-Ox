/** Generic product guidance. Existing user files are never replaced. */
export const SHARED_ENTRY_MARKDOWN = `# BellOx shared knowledge

Read [BellOx operations and CLI](bellox-cli.md) before operating sessions,
the daemon, authentication, or credentials. Use the installed command's help
for exact options and the selected machine's provider capabilities.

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
artifacts. First CLI use seeds missing generic guidance only; seeding does not
create agent personalities, sign in, start a daemon, or create a provider session.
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

First CLI use seeds missing guidance. Existing user-owned guidance is preserved
on later runs; installation and version probes do not seed it.

## Safe command discovery

The public executable is bellox. These commands show usage without signing in,
starting the daemon, or starting a provider session:

~~~sh
bellox --help
bellox session --help
bellox session create --help
bellox session inspect --help
bellox session send --help
bellox session set-project --help
bellox session set-settings --help
bellox project --help
bellox drive --help
bellox hub --help
bellox access --help
bellox setup --help
bellox integration --help
bellox tracker --help
bellox session side-chat --help
bellox resume --help
bellox machine --help
bellox daemon --help
bellox commander --help
bellox automation --help
bellox server --help
bellox auth --help
bellox connect --help
bellox accounts --help
bellox credentials --help
bellox doctor --help
bellox sandbox --help
bellox notify --help
~~~

Top-level help may invoke claude --help to display native options. Provider
launch routes can start real work; do not use those routes as help probes.
Use the selected machine's advertised provider, model, effort and permission
values rather than inventing settings.

## Authentication and existing service defaults

This runtime import retains the upstream service endpoints and authenticated
sync behavior. An isolated BellOx home is not an offline account or a change
to the data policy. Ordinary sign-in, account-control approval and provider
sign-in are distinct. The current account flows still use the HappyHerd app.

bellox auth manages ordinary sign-in. bellox machine auth manages the separate
account-control link used by Project and remote-machine operations. Provider
sign-in belongs to the selected provider's supported tools. Never print tokens
or copy them between unrelated accounts or installations.

## Sessions and daemon

Use bellox session create with an existing absolute workspace and the intended
provider. Creation returns a session ID but does not send the task. Use
bellox session send with a text file and stable message ID; retry an uncertain
send with that same ID and inspect the receipt. A queue receipt is not proof
that the task completed. Read replies with bellox session inspect.

bellox resume keeps the existing session identity and provider continuation.
bellox session archive closes child sessions, stops the session and preserves
its history. Account-wide actions require the account-control link.

bellox daemon start starts the background daemon; bellox daemon stop stops it
while provider sessions remain independent. bellox daemon status reports its
state. The daemon uses the same BellOx home as its parent CLI.

## Local sync server and diagnostics

bellox server starts the local API/sync server. It defaults to loopback port
3005 and stores data under server-data in the BellOx home. Starting the server
does not sign in or create provider sessions. Read server --help before changing
endpoints or using reset, which deletes local server data.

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

The imported setup command retains its GitHub and tracker behavior. Google
Workspace goes through gwscli: bellox setup google-workspace installs it and
starts its one sign-in for the commands BellOx runs. bellox integration list
shows Google Workspace only; check NAME also takes github and ticktick. Setup
is not yet the complete BellOx Hub and role onboarding workflow. Use command help
and report missing sign-in or account-control steps.

Automations, context and session tools operate within this installation.
Their existence is not permission to run jobs, contact services, or change a
project. Use explicit task authority and verify results through their owners.
`;
