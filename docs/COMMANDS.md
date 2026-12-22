# OxBell commands

This reference covers the commands in OxBell `0.0.1` and the
HappyHerd commands that stay separate. See the
[installation guide](../README.md#install) and [roadmap](../ROADMAP.md).

## The `oxbell` command

```text
oxbell                         bare: runs setup
├─ setup                       Google sign-in, Drive folder, Hub, OldBlue, Hub check · --independent
├─ oldblue     status · show                                             native saved records
├─ pm          send · list · show                                        native PMs
├─ worker      start · result · accept                                   via codex, claude, happyherd or ssh
├─ hub         show · ensure · watch                                     watch: the one-minute crontab check
├─ cowork      serve                                                     local connector that Claude Cowork starts
├─ access      list · sync · bind-owner
├─ memory      list · show · observe · reflect
├─ drive       show · ensure
├─ backup      store · now · status · list · restore · archive
├─ archive     search · ask · answer · accept · show · public · enable · preauthorize · requests · authorize · revoke
├─ artifact    publish · list · comments · reply · resolve               HTML previews on Vercel, with comments
├─ credentials list · run · add · remove                                 encrypted secrets; run injects them into a child environment
└─ commander   list (hidden)                                             the local role roster
```

**Every command is native.** They run Codex or Claude Code sessions directly, with
Google's Workspace CLI, and need no OxBell account, server or daemon
([onboarding](ONBOARDING.md)). The default path is implemented; its acceptance
is in progress.

**HappyHerd's runtime commands were removed** with its daemon and sync server:
sign-in, machines, Projects, tracked sessions and side chats, the daemon,
schedules, the tracked agent sessions, diagnostics and push. They stay in
HappyHerd; see [Stays in HappyHerd](#stays-in-happyherd). The worker route
`--via happyherd` calls a HappyHerd you installed separately.

## Count

```mermaid
pie showData
    title 136 command rows in this file
    "Adapted" : 6
    "New in OxBell" : 43
    "Not in OxBell" : 87
```

| Group | Adapted | New | Not in OxBell |
| --- | ---: | ---: | ---: |
| [Credentials](#credentials) | 2 | 2 |  |
| [Workers: native routes](#workers-native-routes) |  | 3 |  |
| [OldBlue, project managers and the Hub](#oldblue-project-managers-and-the-hub) | 1 | 12 |  |
| [Memory, Drive and backup](#memory-drive-and-backup) | 2 | 10 |  |
| [UWA agent archive](#uwa-agent-archive) |  | 11 |  |
| [HTML artifacts (Vercel)](#html-artifacts-vercel) |  | 5 |  |
| [Setup](#setup) | 1 |  |  |
| [Stays in HappyHerd](#stays-in-happyherd) |  |  | 87 |
| **Total: 136** | **6** | **43** | **87** |

## How to read this

- **Adapted**: carried over from HappyHerd with the change named in the row.
- **New**: does not exist in HappyHerd.
- **Not in OxBell**: stays in HappyHerd only.
- Letters in brackets, such as (f), are the [task points](../ROADMAP.md#task-points) that made the change.

Source: HappyHerd at commit [`dc23a56`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206).
The 85 `happyherd` rows keep their source names for comparison with HappyHerd's
help; the help text is in [`src/index.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/index.ts)
and [`src/commands/`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/commands)
of its command line package. The other 51 rows are `oxbell` commands.

## Credentials

Task point [(n)](../ROADMAP.md#n-credentials). The CLI reads the account and managed folder saved by `oxbell drive ensure --account EMAIL` and uses that folder ID for the encrypted Sheet. Missing selection returns `setup-required` with setup instructions; a damaged record returns `failed` and is preserved. Both stop before any Google call or value input; help remains available. [Credentials](CREDENTIALS.md) covers key storage, usage and limits. Direct Sheet reads expose names and ciphertext; an agent with access as the same OS user can still read the local key or use a value through a command.

| Command | What it does | Usage | OxBell |
| --- | --- | --- | --- |
| `oxbell credentials list` | List names only. | `oxbell credentials list [--json]` | Adapted (n): encrypted Google Sheet store. |
| `oxbell credentials run` | Put selected values in a child's environment, inherit its streams and return its exit status. | `oxbell credentials run [--json] --env VAR=<name> -- <command> [args...]` | Adapted (n): repeated `--env` mappings; JSON status follows child output. |
| `oxbell credentials add` | Save a value from stdin or a hidden prompt under a name. | `oxbell credentials add <name> [--json]` | New (n). No value argument. |
| `oxbell credentials remove` | Remove an active entry. | `oxbell credentials remove <name> [--json]` | New (n). Does not revoke the credential at its provider. |

## Workers: native routes

A native PM's worker starts from a scoped brief: start, then result to the same
PM, then explicit acceptance. `--via codex` and `--via claude` start a new
read-only session of that tool. Use the same task ID and route for the three
actions and every retry; no route falls back to another. A start, or a
delivery of a result to the PM, is refused with `RESOURCE_LIMIT_EXCEEDED` while
CPU or memory is above the limits in the OxBell home's `settings.json`; retry
later. There is no override. `--via ssh` runs
the fixed internal command `oxbell worker remote-run --json` on the other
machine. There, the agent's engine is the `provider` that both machines'
`native/remote.json` name, `codex` or `claude`. The other machine refuses
before anything runs when it did not opt in that agent or names a different
engine, and no engine stands in for the other.
Formats and limits: [the package README](../packages/oxbell/README.md#workers)
and `oxbell worker --help`.

| Command | What it does | Usage | OxBell |
| --- | --- | --- | --- |
| `oxbell worker writes` | Give or revoke a local project grant for native worker file changes. | `oxbell worker writes --project PROJECT_ID --allow` or `--deny` | Disabled by default. Repeat `--write-file FILE` on a Codex or Claude start to select exact workspace-relative paths. OxBell applies proposed edits on macOS or Linux using `/usr/bin/python3`. |
| `oxbell worker revise` | Send a correction to the original native worker. | `oxbell worker revise --via codex\|claude --project PROJECT_ID --task TASK_ID --revision ID [--json] < correction.txt` | Use a distinct revision ID for each correction and the same ID for a retry. File changes retain the original scope. |
| `oxbell worker start` | Start one worker for a PM from a brief on stdin (up to 64 KiB), in the PM's saved folder. `--via codex` or `--via claude` runs a new read-only Codex or Claude Code task session; `--via happyherd` starts a session in an installed HappyHerd; `--via ssh` runs an existing Codex or Claude Code agent on another machine that opted in. | `oxbell worker start --via codex\|claude\|happyherd\|ssh --project PROJECT_ID --task TASK_ID [--provider ENGINE] [--target ID] [--write-file FILE] [--json] < brief.txt` | New (f, j): native, implemented, untested. `--provider` only with `happyherd`; `--target` only with `ssh`, naming an entry of the private `native/remote.json` on both machines. Both entries name the same agent and engine (`provider`: `codex` or `claude`); a target named on one machine only, or with a different engine on each, is refused before it runs. |
| `oxbell worker result` | Give the worker's saved result to the same PM and print the PM's answer. | `oxbell worker result --via ROUTE --project PROJECT_ID --task TASK_ID [--target ID] [--json]` | New (f): native, implemented, untested. The result goes to the saved PM session in its own engine, Codex or Claude Code; a PM whose saved engine changed is refused. If the PM is busy, retry with the same IDs. |
| `oxbell worker accept` | Record your explicit acceptance after the result was delivered. With `--via happyherd` it also archives the worker's HappyHerd session. | `oxbell worker accept --via ROUTE --project PROJECT_ID --task TASK_ID [--target ID] [--json]` | New (f): native, implemented, untested. |

## OldBlue, project managers and the Hub

| Command | What it does | Usage | OxBell |
| --- | --- | --- | --- |
| `happyherd commander list` | List Commander definitions. | `happyherd commander list` | Adapted (h): `oxbell commander list --json`, hidden from the help. It lists the role folders of the OxBell home, read from local files, and reflection uses the same local roster ([MEMORY.md](MEMORY.md)). |
| `oxbell oldblue status` | Say whether this OxBell home has a saved native OldBlue, without creating one or starting a provider. | `oxbell oldblue status [--json]` | New (f): native, implemented, untested. Saved means recorded, not running. |
| `oxbell oldblue show` | Show the saved native OldBlue's record, without reading its workspace or conversation. | `oxbell oldblue show [--json]` | New (f): native, implemented, untested. |
| `oxbell pm send` | Send a message from stdin (up to 1 MiB) to a Project's PM: resume its saved native session and print the answer. | `oxbell pm send --project PROJECT_ID [--json] < message.txt` | New (f): native, implemented, untested. The PM keeps its saved engine; `--provider` is refused. A busy session returns `busy`. `--independent` is still accepted. |
| `oxbell pm list` | List the saved native project managers of this OxBell home, without starting a provider or reading conversations. | `oxbell pm list [--json]` | New (f), registered: native, implemented, untested. |
| `oxbell pm show` | Show one saved native project manager's record, without starting a provider or reading its conversation. | `oxbell pm show PROJECT_ID [--json]` | New (f), registered: native, implemented, untested. |
| `oxbell hub show` | Print the link to your Hub. | `oxbell hub show [--json]` | New (f), built: reads the record in the OxBell home without a Google call; exit 2 until a finished Hub is recorded. |
| `oxbell hub ensure` | Render the bundled [Hub template](../hub/README.md) into a native Doc in the OxBell Drive folder when there is no Hub yet. | `oxbell hub ensure [--json]` | New (f), built ([the copy step](../hub/README.md#the-copy-step)): needs the OxBell Drive folder. Native `oxbell setup` makes the same Hub itself. Existing finished Hubs retain their layout; no private source Doc is needed. |
| `oxbell hub watch` | With `--once`, run one pass: allowed comments on the Projects tab go to OldBlue, comments on a Project's tab go to its PM, and each accepted answer is posted once in the same thread. Each pass also syncs README mentions and uploads queued backups. Without it, install the one-minute crontab block if it is missing. | `oxbell hub watch [--once] [--json]` | New (f, g): native, implemented, untested. Linux and macOS cron; no server or daemon. [Routing, state and recovery](HUB-WATCH.md). |
| `oxbell access list` | Show who may trigger agents, as listed in the Hub README. Only you by default. | `oxbell access list [--json]` | New (g), built: reads the README through gwscli by the comment watcher's rules; `oxbell hub watch` checks this list. |
| `oxbell access bind-owner` | Bind the saved Hub owner's Google identity through one agent-marked README setup comment. | `oxbell access bind-owner [--json]` | New (g): explicit for older Hubs; reuses a saved binding and preserves the current native-chip guest grants. An uncertain write is retained, never repeated automatically. [Identity and limits](GOOGLE.md#who-wrote-a-comment). |
| `oxbell access sync` | Refresh the current authenticated owner and native-chip guest configuration without writing it. | `oxbell access sync [--once] [--json]` | Read-only; no automatic additions, ledger or separate schedule. Guest dispatch additionally requires verified Google profile identity. |
| `oxbell cowork serve` | The local connector that the OxBell Cowork plugin starts: it lists the PMs and, when you confirm, sends a message to OldBlue or a PM on this machine. It never creates a session. | `oxbell cowork serve` | New (f): native, implemented, untested. Claude Cowork starts it after you add and approve the plugin file that setup prepares; you do not run it yourself. |

A native PM is created by OldBlue from a Hub comment, or by
`oxbell setup --independent --project PROJECT_ID --path ABSOLUTE_PATH`.
`oxbell pm list` and `pm show` read native records. [Project managers](PROJECT-MANAGERS.md)
covers the PM and its recovery limits.

## Memory, Drive and backup

The Drive commands manage OxBell's own folder; selecting an arbitrary folder by
ID is not exposed.

| Command | What it does | Usage | OxBell |
| --- | --- | --- | --- |
| `oxbell memory list` | List the memory of OldBlue and of each Project's manager, with the size of each memory file. | `oxbell memory list [--json]` | New (h). |
| `oxbell memory show` | Show what OldBlue or a project manager remembers: working and long-term memory, with the file paths. | `oxbell memory show <oldblue\|project-id> [--json]` | New (h). |
| `oxbell memory archive` | Move detailed knowledge into labelled topic pages; keep local principles and indexes after verified readback and a complete mapping. | `oxbell memory archive [<oldblue\|project-id> \| --scheduled] [--json]` | Opt-in memory flow (o), one agent session; see [UWA](UWA.md#memory-topic-pages-and-labels). |
| `oxbell memory archive inspect` / `clear` | Inspect a held run, then explicitly acknowledge only the reviewed run without replay. | `oxbell memory archive inspect [--json]`; `oxbell memory archive clear --reviewed-run RUN [--json]` | Local recovery; read the journal and remote pages before clearing. |
| `oxbell memory cleanup` | Merge duplicate memory pages, repair labels and indexes, and close retired pages without deleting them. | `oxbell memory cleanup [--scheduled] [--json]` | One agent session after weekly reflect and authorized-seat archive; scheduled use skips without opt-in. |
| `oxbell memory observe` | For each role with a saved session, record the evidence of that session from the previous day in the role's observations. Only that session's transcripts are read, from a private copy; other sessions are never opened. The daily schedule that `oxbell setup` installs runs it with `--days 3`. | `oxbell memory observe [DATE \| --since DATE --until DATE \| --days N]` | New (h). Runs HappyHerd's observer script on OldBlue's engine, Codex or Claude Code. `--days N` covers the last N complete days, 1 to 14. |
| `oxbell memory reflect` | One agent cleans every seat, preserving valuable details and UWA indexes, then writes repeated rules as Hub Global Rules candidates in OldBlue’s `RULE_CANDIDATES.md`. The command checks against its own prior baselines. The weekly schedule runs it. | `oxbell memory reflect [--model MODEL] [--no-timeout]` | New (h). Uses OldBlue's engine, Codex or Claude Code; `OXBELL_MEMORY_HARNESS` overrides it. `--model` names a model of that engine. One run per home; 18,000-second time limit unless `--no-timeout`. Agent, timeout or checker failure exits non-zero with the reason. |
| `oxbell drive show` | Show the recorded Drive folder without calling Google. | `oxbell drive show [--json]` | Adapted (e): always the OxBell folder. |
| `oxbell drive ensure` | Find or create the managed OxBell folder. | `oxbell drive ensure [--account EMAIL] [--json]` | Adapted (e): through gwscli ([GOOGLE.md](GOOGLE.md)). |
| `oxbell backup store` | Show or choose the backup destination; Drive remains the default. | `oxbell backup store [drive\|github --repository OWNER/REPO --credential NAME] [--json]` | New (step 8): implemented with transfers, checked restore, retry and retention. GitHub must be private and uses a named credential in the existing Google credential store; selection pins its repository ID and default branch. `store drive` resumes Drive. [Selection and limits](BACKUP.md#choose-a-store). |
| `oxbell backup now` | Queue memory and allowed local records for the selected store. | `oxbell backup now [--json]` | New (i): uploads to Drive or the selected private GitHub repository right away. Failed uploads stay queued until a later pass uploads them: the next `backup now` or `archive`, or for Drive the next Hub check pass. Native sessions queue their role memory for Drive and upload nothing themselves. [Backup guide](BACKUP.md). |
| `oxbell backup status` | Show local pending work, last success and last failure with its reason. | `oxbell backup status [--json]` | New (i): runs in `oxbell`, offline. |
| `oxbell backup list` | List candidate snapshot IDs in the selected store without downloading them. | `oxbell backup list [--json]` | New (i, step 8): uses the selected store; Drive uses setup’s saved Google account. |
| `oxbell backup restore` | Verify every file before restoring; nonempty destinations need explicit overwrite. | `oxbell backup restore <snapshot-id> --to FOLDER [--overwrite] [--json]` | New (i, step 8): uses the selected store; Drive uses setup’s saved Google account. [Restore limits](BACKUP.md#restore-on-a-new-machine). |
| `oxbell backup archive` | Upload only named files and folders to the OxBell archive area, optionally grouped by Project. | `oxbell backup archive <path>... [--project PROJECT_ID] [--json]` | New (i): registered; unchanged work is reused and failed uploads stay in the backup queue for retry. Uses `OxBell/archive` on Drive or `.oxbell/archive` on GitHub. [Archive format and receipts](BACKUP.md#archive-finished-work). The top-level `archive` name remains UWA (o). |

## UWA agent archive

The native Workspace journey uses `oxbell archive enable|preauthorize|requests|authorize|revoke`
for owner authorization and the existing `oxbell hub watch --once --json`
handler with an explicit local approval for the exact project/customer, original
PM and source post. After owner `enable`, explicit `[UWA]` requests wait across
watcher cycles for a local owner grant selected by ticket. Plain tasks remain
ordinary; approval has no timing race with the schedule. A fixed named topic can
also be preauthorized once for new authenticated owner `[UWA:topic]` posts, with
no per-task terminal grant. `archive.json` alone does not enable watched-comment offload.
See [native UWA approval and installed usage](UWA.md#native-workspace-delivery-explicit-owner-approval).
The standalone commands below remain explicit operator operations.

Task point [(o)](../ROADMAP.md#o-uwa-the-agents-private-archive). These commands
are registered in the OxBell router. People continue requesting work and
reviewing results in Workspace; the private Q&A repository is for agents.
Repository scope comes from local configuration, never an operation flag.
Setup and JSON payload examples: [UWA.md](UWA.md#using-the-commands).

| Command | What it does | Usage | OxBell |
| --- | --- | --- | --- |
| `oxbell archive search` | Narrow by label, then search literal terms in the configured private archive; preserve incomplete results and accepted-answer evidence. | `oxbell archive search [--label pm/PROJECT\|global] "plain terms" [--json]` | New (o), registered. |
| `oxbell archive list` | List pages within one label in the pinned repository/category. | `oxbell archive list --label pm/PROJECT\|global [--json]` | New (o), incomplete results remain explicit. |
| `oxbell archive ask` | Create a question with constraints and required evidence. | `oxbell archive ask --file PATH [--json]` | New (o), registered. |
| `oxbell archive answer` | Post an evidence-bearing answer in the configured repository. | `oxbell archive answer <discussion> --file PATH [--json]` | New (o), registered. |
| `oxbell archive accept` | Mark the answer only with explicit verification, then read back accepted state. | `oxbell archive accept <discussion> <comment-id> --file PATH [--json]` | New (o), registered. |
| `oxbell archive show` | Read a scoped question, its comments and accepted answer. | `oxbell archive show <discussion> [--json]` | New (o), registered. |
| `oxbell archive public` | Explicit public-only read with a separate credential and sensitivity guard; never posts. | `oxbell archive public "safe terms" [--json]` | New (o), registered. |
| `oxbell archive enable` | Enable holding explicit `[UWA]` requests on an existing project, bound to its original PM. No archive/provider permission. | `oxbell archive enable --project PROJECT [--json]` | Local hold configuration; no credential lookup or content mutation. |
| `oxbell archive preauthorize` | Grant one fixed query and optional fixed curated question for future authenticated owner posts on this project. | `oxbell archive preauthorize --project PROJECT --topic NAME --file OWNER_PROJECTION.json [--json]` | Trusted local configuration only; comments select a name, never grant or supply outbound fields. |
| `oxbell archive requests` | List the active topic and this project's held/blocked tickets, source links, blocked reasons and write status. | `oxbell archive requests --project PROJECT [--json]` | Native owner authorization; read-only. |
| `oxbell archive authorize` | Resolve the exact source and original PM, verify existing credentials/private Q&A identities, and save local authorization from owner-approved fields. | `oxbell archive authorize --project PROJECT --request TICKET --file OWNER_PROJECTION.json [--json]` | No guessed internal IDs, provider turn, content mutation or receipt editing. |
| `oxbell archive revoke` | Revoke both grant kinds, or only the named topic; retain holds and receipts without fallback or rebind. | `oxbell archive revoke --project PROJECT [--topic NAME] [--json]` | Local only; no service calls. |

`<discussion>` is a positive discussion number or its GitHub discussion URL.
For the standalone write operations, `--file -` reads JSON from standard input;
`authorize` reads an owner projection file. Help is local; malformed
arguments exit 2. Missing archive settings or an unprovisioned local credential
key produce `setup-required` and exit 1 before service access. With `--json`,
errors are one `{ "error", "code" }` object; successful commands return the
library result. `oxbell credentials` uses the selected Google account and
managed folder. UWA requires an already provisioned store; see
[Credentials](CREDENTIALS.md#what-to-type).

## HTML artifacts (Vercel)

Task point [(m)](../ROADMAP.md#m-html-artifacts-with-comments-vercel). An HTML artifact becomes a preview in the user's own Vercel account only when `oxbell artifact publish` is run; nothing is uploaded by default. People comment on the rendered page with Vercel's built-in comments, and the agent reads and answers them through OxBell, which runs [`vercel comments`](https://vercel.com/docs/cli/comments). These five forms are settled by (m) and run in `oxbell`. Setup, examples and limits: [ARTIFACTS.md](ARTIFACTS.md).

| Command | What it does | Usage | OxBell |
| --- | --- | --- | --- |
| `oxbell artifact publish` | Deploy an `.html` file or a folder as a preview in your own Vercel account and print its link. The only command that uploads. | `oxbell artifact publish <path> [--json]` | New (m). |
| `oxbell artifact list` | List published artifacts from the local record, with their links and the open threads at the last check. Needs no network. | `oxbell artifact list [--json]` | New (m). |
| `oxbell artifact comments` | Show an artifact's open comment threads. With `--new`, only comments no earlier `--new` call returned: the call an agent polls. | `oxbell artifact comments <artifact> [--new] [--json]` | New (m). |
| `oxbell artifact reply` | Add a Markdown reply to a thread, from `--message`, a file, or standard input. | `oxbell artifact reply <artifact> <thread> (--message TEXT \| --file PATH) [--json]` | New (m). |
| `oxbell artifact resolve` | Resolve a thread, after an optional closing reply. | `oxbell artifact resolve <artifact> <thread> [--message TEXT] [--json]` | New (m). |

## Setup

The public command shapes are:

```text
oxbell
oxbell setup [--account EMAIL] [--provider codex|claude] [--credentials FILE] [--json]
oxbell setup --independent [--provider codex|claude] [--project PROJECT_ID --path ABSOLUTE_PATH] [--json]
oxbell setup --help
```

```text
oxbell setup ─→ Google's Workspace CLI ─→ OxBell Drive folder ─→ Hub ─→ OldBlue ─→ Cowork file ─→ crontab blocks
               installed if missing;      found or created      filled   Codex or   to add and     hub watch, each minute;
               sign-in here or reused                            tabs     Claude     approve        memory jobs, daily and weekly
```

Bare `oxbell setup`, like bare `oxbell`, is the native setup. It needs no OxBell account,
server, daemon or second terminal, and running it again reuses everything it
made. A saved Google account is never switched: `--account` must match it, and
another signed-in account stops setup. `--credentials FILE` goes only to Google's
CLI, as its OAuth client. `--provider` sets the engine of a new OldBlue.
Without it, a new OldBlue uses Codex when `codex` is on the PATH, otherwise
Claude Code (`claude`); with neither, setup stops before any Google step and
names both `--provider` values. An existing OldBlue keeps its engine, and setup
refuses a different one. The Cowork
plugin file (`cowork/oxbell.plugin.zip`) is only written: you add it in Cowork
and approve it yourself.

For a new Hub, setup posts one agent-marked README comment and saves the owner's
Google user ID from the signed-in write response in a private receipt. Older
Hubs need explicit `oxbell access bind-owner [--json]`; setup does not retrofit
them. The authenticated owner remains enabled; guest grants never come from names alone. An
uncertain write stops without retry; keep its receipt and inspect the README.

`--json` prints one result object. Implemented, untested; see
[onboarding](ONBOARDING.md) for each step's limits.

`--independent` creates or reuses native sessions only: OldBlue and, with
`--project` and `--path`, one PM in that folder. It uses no Google account and
makes no Hub, Hub tab or schedule. A new PM uses OldBlue's engine unless
`--provider` is given.

`oxbell setup google-workspace`, `github` and `ticktick`, `--all`, `--tracker`
and `--project` with `--place` were removed with the HappyHerd runtime. They exit
2 and name plain `oxbell setup`, which installs Google's Workspace CLI when it
is missing and runs the same sign-in, with `--account` and `--credentials`.

| Command | What it does | Usage | OxBell |
| --- | --- | --- | --- |
| `happyherd setup` | Check and connect Google Workspace, GitHub and TickTick; choose the task tracker. | `happyherd setup [NAME] [--tracker ticktick\|github] [--json]` | Adapted (c, e, f): bare `oxbell setup`, and bare `oxbell`, run the native setup above. The integration names and the tracker flags are not in OxBell; see [Stays in HappyHerd](#stays-in-happyherd). |

## Stays in HappyHerd

These commands came with HappyHerd's runtime and were removed with it. They need
HappyHerd's daemon, its sync server or both, or they served only the runtime.
Use them in HappyHerd. In OxBell their `oxbell` forms exit 2 as unknown
commands; bare `oxbell` runs setup, and `oxbell server` and the retired service
options exit 2 and name `oxbell setup`.

| Command | What it does in HappyHerd | Why it is not in OxBell |
| --- | --- | --- |
| `happyherd` | Start a Claude Code session that HappyHerd tracks; passes Claude's own options. `happyherd claude` is the same. | Removed: a tracked Claude Code session needs HappyHerd's daemon and sync server. Native roles run your own Claude Code. |
| `happyherd codex` | Start a tracked Codex session. | Removed: tracked agent sessions need HappyHerd's daemon and sync server. Native roles run your own Codex or Claude Code. |
| `happyherd gemini` | Start Gemini through ACP. Deprecated. | Removed: Gemini is deprecated. |
| `happyherd agy` | Start an Antigravity CLI session. | Removed: tracked agent sessions need HappyHerd's daemon and sync server. Native roles run your own Codex or Claude Code. |
| `happyherd grok` | Start GrokBuild through ACP. | Removed: tracked agent sessions need HappyHerd's daemon and sync server. Native roles run your own Codex or Claude Code. |
| `happyherd dsh` | Start dsh through ACP. | Removed: tracked agent sessions need HappyHerd's daemon and sync server. Native roles run your own Codex or Claude Code. |
| `happyherd acp` | Start any ACP-compatible agent. | Removed: tracked agent sessions need HappyHerd's daemon and sync server. Native roles run your own Codex or Claude Code. |
| `happyherd resume` | Resume a session by its ID, in its saved folder. | Removed: tracked agent sessions need HappyHerd's daemon and sync server. Native roles run your own Codex or Claude Code. |
| `happyherd auth login` | Sign this machine in to the account and register it. | Removed: signs in to a HappyHerd sync server. |
| `happyherd auth logout` | Remove the sign-in and machine data. | Removed: signs in to a HappyHerd sync server. |
| `happyherd auth status` | Show sign-in, machine and daemon state. | Removed: signs in to a HappyHerd sync server. |
| `happyherd connect claude` | Sign in to Claude as a named local account, or register Claude tokens with the server. | Removed: named accounts of the runtime's agent runners. |
| `happyherd connect codex` | Same, for Codex. | Removed: named accounts of the runtime's agent runners. |
| `happyherd connect gemini` | Register Gemini tokens with the server and update local Gemini credentials. | Removed: Gemini is deprecated. |
| `happyherd connect grok` | Sign in to Grok as a named local account. | Removed: named accounts of the runtime's agent runners. |
| `happyherd connect status` | Show provider tokens registered with the server. | Removed: lists provider tokens on a HappyHerd sync server. |
| `happyherd accounts list` | List named coding-agent accounts. | Removed: named accounts of the runtime's agent runners. |
| `happyherd accounts use` | Choose the named account a coding agent uses. | Removed: named accounts of the runtime's agent runners. |
| `happyherd accounts remove` | Remove a named account. | Removed: named accounts of the runtime's agent runners. |
| `happyherd machine list` | List the account's machines, whether each is online, and its CPU and memory use. | Removed: account machines live on a HappyHerd sync server. |
| `happyherd machine pair` | Show a two-minute code that identifies this running machine. The app confirms it. | Removed: account machines live on a HappyHerd sync server. |
| `happyherd machine pair cancel` | Cancel the code. | Removed: account machines live on a HappyHerd sync server. |
| `happyherd machine auth login` | Link account-wide machine control; approved by QR code in the app. | Removed: account machines live on a HappyHerd sync server. |
| `happyherd machine auth status` | Show the account-control link. | Removed: account machines live on a HappyHerd sync server. |
| `happyherd machine auth logout` | Remove the account-control link. | Removed: account machines live on a HappyHerd sync server. |
| `oxbell machine pair confirm` | On a machine with account control, confirm the exact identity shown by check. | Removed: account machines live on a HappyHerd sync server. |
| `happyherd project list` | List the account's Projects. | Removed: account Projects live on a HappyHerd sync server. Native Projects come from a Projects comment. |
| `happyherd project create` | Create a Project. | Removed: account Projects live on a HappyHerd sync server. Native Projects come from a Projects comment. |
| `happyherd project rename` | Rename a Project; its sessions stay. | Removed: account Projects live on a HappyHerd sync server. Native Projects come from a Projects comment. |
| `oxbell session create` | Create a tracked session on this or another machine after resource admission. | Removed: tracked sessions live on a HappyHerd sync server. |
| `happyherd session send` | Send a message from a file; the message ID makes a retry safe. | Removed: tracked sessions live on a HappyHerd sync server. |
| `happyherd session inspect` | Show a session's recent messages. | Removed: tracked sessions live on a HappyHerd sync server. |
| `happyherd session set-settings` | Change a session's model, effort or permission mode. | Removed: tracked sessions live on a HappyHerd sync server. |
| `happyherd session set-commander` | Attach a Commander to a session, or detach it. | Not in OxBell: Commanders stay in HappyHerd. |
| `happyherd session set-project` | Put a session in a Project, or take it out. | Removed: tracked sessions live on a HappyHerd sync server. |
| `happyherd session archive` | Close its side chats, stop it and archive it; the history stays. | Removed: tracked sessions live on a HappyHerd sync server. |
| `happyherd session ensure-assistant` | Reuse or start the account's long-lived Assistant session. | Removed (it ran as `oxbell oldblue ensure`): native `oxbell setup` makes OldBlue. |
| `happyherd session side-chat create` | Start a child session from a parent, with the brief. `--context fresh` starts it without the parent's history. | Removed: side chats run through the daemon. Native workers: `oxbell worker`. |
| `happyherd session side-chat list` | List a parent's side chats. | Removed: side chats run through the daemon. Native workers: `oxbell worker`. |
| `happyherd session side-chat status` | Show one side chat's state. | Removed: side chats run through the daemon. Native workers: `oxbell worker`. |
| `happyherd session side-chat inspect` | Same as `status`. | Removed: side chats run through the daemon. Native workers: `oxbell worker`. |
| `happyherd session side-chat stop` | Stop the side chat's agent. | Removed: side chats run through the daemon. Native workers: `oxbell worker`. |
| `happyherd session side-chat pause` | Same as `stop`. | Removed: side chats run through the daemon. Native workers: `oxbell worker`. |
| `happyherd session side-chat close` | Stop and archive one side chat, or all of a parent's with `--all`. | Removed: side chats run through the daemon. Native workers: `oxbell worker`. |
| `happyherd session side-chat reopen` | Resume the same side chat; it keeps its parent. | Removed: side chats run through the daemon. Native workers: `oxbell worker`. |
| `happyherd session side-chat resume` | Same as `reopen`. | Removed: side chats run through the daemon. Native workers: `oxbell worker`. |
| `happyherd daemon start` | Start the background service that runs sessions. | Removed: the background service of runtime sessions. |
| `happyherd daemon stop` | Stop it; sessions stay alive. | Removed: the background service of runtime sessions. |
| `happyherd daemon status` | Show its state. | Removed: the background service of runtime sessions. |
| `happyherd daemon list` | List the sessions it runs. | Removed: the background service of runtime sessions. |
| `happyherd automation list` | List this machine's schedules. | Removed: daemon schedules. OxBell schedules its Hub check with cron. |
| `happyherd automation create` | Add a schedule: an agent run, a memory upkeep run, or a fixed program. | Removed: daemon schedules. OxBell schedules its Hub check with cron. |
| `happyherd automation update` | Change a schedule. | Removed: daemon schedules. OxBell schedules its Hub check with cron. |
| `happyherd automation pause` | Pause a schedule. | Removed: daemon schedules. OxBell schedules its Hub check with cron. |
| `happyherd automation resume` | Resume it. | Removed: daemon schedules. OxBell schedules its Hub check with cron. |
| `happyherd automation run-now` | Run it once now. | Removed: daemon schedules. OxBell schedules its Hub check with cron. |
| `happyherd automation delete` | Delete it. | Removed: daemon schedules. OxBell schedules its Hub check with cron. |
| `happyherd automation history` | Show its past runs. | Removed: daemon schedules. OxBell schedules its Hub check with cron. |
| `happyherd automation stop-run` | Stop a running run. | Removed: daemon schedules. OxBell schedules its Hub check with cron. |
| `happyherd automation abandon-run` | Give up a run that cannot be stopped, with explicit confirmation. | Removed: daemon schedules. OxBell schedules its Hub check with cron. |
| `happyherd server` | Run the sync server, and the web app when bundled, on this machine. | Removed: OxBell neither ships nor starts a sync server; `oxbell server` exits 2. |
| `happyherd sandbox configure` | Set up operating-system sandboxing, step by step. | Removed: OS sandboxing of the runtime's agent runners. |
| `happyherd sandbox status` | Show the sandbox settings. | Removed: OS sandboxing of the runtime's agent runners. |
| `happyherd sandbox disable` | Turn sandboxing off. | Removed: OS sandboxing of the runtime's agent runners. |
| `happyherd doctor` | Check settings, sign-in and processes. | Removed: diagnoses and stops daemon processes. |
| `happyherd doctor clean` | Kill every related process: daemon and sessions. | Removed: diagnoses and stops daemon processes. |
| `happyherd notify` | Send a push notification to the mobile app. | Removed: pushes to the HappyHerd app through its server. Answers go back to the Docs thread. |
| `happyherd bye` | Print "Bye!". | Removed. |
| `happyherd logout` | Old form of `auth logout`. | Removed with `auth`. |
| `happyherd daemon start-sync` | Run the service in the foreground; `daemon start` uses it. | Removed: the background service of runtime sessions. |
| `happyherd daemon stop-session` | Stop one session through the service. | Removed: tracked sessions live on a HappyHerd sync server. |
| `happyherd daemon logs` | Print the path of the latest service log. | Removed: the background service of runtime sessions. |
| `happyherd daemon install` | Install the service system-wide. macOS only; needs sudo. | Removed: the background service of runtime sessions. |
| `happyherd daemon uninstall` | Remove that system service. macOS only; needs sudo. | Removed: the background service of runtime sessions. |
| `happyherd session side-chat close-all` | Close all of a parent's side chats; the same as `close <parent-session-id> --all`. | Removed: side chats run through the daemon. Native workers: `oxbell worker`. |
| `happyherd gemini model set` | Save the Gemini model. | Removed: Gemini is deprecated. |
| `happyherd gemini model get` | Show it. | Removed: Gemini is deprecated. |
| `happyherd gemini project set` | Save the Google Cloud project Gemini uses. | Removed: Gemini is deprecated. |
| `happyherd gemini project get` | Show it. | Removed: Gemini is deprecated. |
| `happyherd setup google-workspace` | Google sign-in, with options for Google's own setup. | Removed: plain `oxbell setup` installs gwscli when missing and runs the same sign-in, with `--account` and `--credentials`. |
| `happyherd integration list` | Show each tool as ready, not signed in or not installed. | Removed with the integration setups; plain `oxbell setup` checks the Google sign-in itself. |
| `happyherd integration check` | The same, exiting 0 only when ready. | Removed with the integration setups; plain `oxbell setup` checks the Google sign-in itself. |
| `happyherd tracker show` | Show the task tracker and where each Project's tasks are kept. | Removed: the task tracker settings live on a HappyHerd sync server. |
| `happyherd commander create` | Install a new Commander from a manifest. | Not in OxBell: Commander personas stay in HappyHerd. |
| `happyherd commander guide` | Write missing shared guides; keep existing files. | Removed: native setup seeds no shared guides. |
| `oxbell pm create` | Create or reuse a Project's persistent local session and verified Hub tab; providers: codex or claude. | Removed: runtime PMs need the daemon. Native PMs come from a Projects comment or `setup --independent`. |
| `oxbell pm remove` | Stop and archive the session and workers; disable tab routing, keeping memory and discussion. | Removed: runtime PMs need the daemon. Native PMs come from a Projects comment or `setup --independent`. |

## Open decisions

1. **Bare `oxbell` — settled.** It runs native setup, the same as `oxbell setup`.
2. **Names of new commands.** `pm`, `hub` and `access` are settled by task points (f) and (g). The task point that builds each one settles it here first. The `memory` group is settled in [MEMORY.md](MEMORY.md), and `backup` (including `store`, `restore` and `archive`) in [BACKUP.md](BACKUP.md). Task point (e) settled `drive`; (f) settled `oldblue`; (m) settled `artifact`; (o) reserves `archive` for UWA. Finished-work uploads use `backup archive`.
3. **Saved credentials without the app — settled.** Values are encrypted locally before reaching the `credentials` Sheet, with a key kept in the OxBell home. This protects Sheet-only access; it does not isolate values from a same-user local agent. See [Credentials](CREDENTIALS.md).
