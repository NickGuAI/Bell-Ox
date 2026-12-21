# BellOx commands

Every command of the HappyHerd command line tool that BellOx is built from, and the commands BellOx adds. Each row gives what the command does, one usage line, and its state in BellOx. Back to the [roadmap](../ROADMAP.md).

## The target `bellox` command

```text
bellox                         bare: runs setup
├─ setup                       Google sign-in, Drive folder, Hub, OldBlue, Hub check · --independent · integrations
├─ auth        login · logout · status
├─ machine     list · pair · pair cancel|check|confirm · auth login|approve|status|logout
├─ project     list · create · rename
├─ session     create · send · inspect · set-settings · set-project · archive
│  └─ side-chat   create · list · status · stop · close · reopen        ← HappyHerd runtime sessions
├─ oldblue     status · show · ensure                                    status, show: native; ensure was `session ensure-assistant`
├─ pm          send · list · show · create · remove                      (new) send, list, show: native
├─ worker      start · result · accept                                   (new) native: via codex, claude, happyherd or ssh
├─ hub         show · ensure · watch                                     (new) watch: the one-minute crontab check
├─ cowork      serve                                                     (new) local connector that Claude Cowork starts
├─ access      list · sync · bind-owner                                  (new)
├─ memory      list · show · observe · reflect                           (new)
├─ drive       show · ensure
├─ backup      store · now · status · list · restore · archive         (new)
├─ archive     search · ask · answer · accept · show · public · enable · preauthorize · requests · authorize · revoke
├─ artifact    publish · list · comments · reply · resolve               (new) HTML previews on Vercel, with comments
├─ claude · codex · agy · grok · dsh · acp · resume                      start or resume an agent session
├─ connect · accounts                                                    coding-agent accounts
├─ credentials list · run · add (new) · remove (new)                     encrypted secrets; run injects them into a child environment
├─ automation  list · create · update · pause · resume · run-now · delete · history · stop-run · abandon-run
├─ daemon · doctor · sandbox · integration · tracker
```

**The default path** is native: `setup`, `hub`, `oldblue status|show`, `pm send|list|show`, `worker`, `cowork serve`, `access`, `drive`, `memory` and `backup` run Codex or Claude Code sessions directly, with Google's Workspace CLI, and need no BellOx account, server or daemon ([onboarding](ONBOARDING.md)). It is implemented and untested: its tests are written and have not run.

**HappyHerd runtime commands** from the import stay callable but are not part of setup: `auth`, `machine`, `project`, `session`, `oldblue ensure`, `pm create|remove`, `automation`, `daemon` and the tracked agent sessions (`claude`, `codex`, `agy`, `grok`, `dsh`, `acp`, `resume`). They need a HappyHerd sync server that you run yourself; BellOx neither ships nor starts one.

## Count

```mermaid
pie showData
    title 133 command rows in this file
    "As is" : 55
    "Adapted" : 22
    "New in BellOx" : 43
    "Not in BellOx" : 13
```

| Group | As is | Adapted | New | Not in BellOx |
| --- | ---: | ---: | ---: | ---: |
| [Start an agent session](#start-an-agent-session) | 6 | 1 | | 1 |
| [Sign-in and accounts](#sign-in-and-accounts) | 6 | 3 | | 2 |
| [Credentials](#credentials) | | 2 | 2 | |
| [Machines and pairing](#machines-and-pairing) | 4 | 2 | 1 | |
| [Projects and sessions](#projects-and-sessions) | 8 | 2 | | 1 |
| [Workers: side chats](#workers-side-chats) | 8 | 1 | | |
| [Workers: native routes](#workers-native-routes) | | | 3 | |
| [OldBlue, project managers and the Hub](#oldblue-project-managers-and-the-hub) | | 2 | 14 | 1 |
| [Memory, Drive and backup](#memory-drive-and-backup) | | 2 | 10 | |
| [UWA agent archive](#uwa-agent-archive) | | | 11 | |
| [HTML artifacts (Vercel)](#html-artifacts-vercel) | | | 5 | |
| [Setup and integrations](#setup-and-integrations) | 1 | 4 | | |
| [Service, schedules and server](#service-schedules-and-server) | 12 | 2 | | 1 |
| [Safety and diagnostics](#safety-and-diagnostics) | 4 | 1 | | 1 |
| [Not shown in the help](#not-shown-in-the-help) | 6 | | | 6 |
| **Total: 133** | **55** | **22** | **43** | **13** |

## How to read this

- **As is**: carried over unchanged. The BellOx usage is the same line with `bellox` in place of `happyherd`.
- **Adapted**: carried over with the change named in the row.
- **New**: does not exist in HappyHerd. Its usage line is a proposal; the task point that builds it settles the final form and updates this file.
- **Not in BellOx**: stays in HappyHerd only.
- Letters in brackets, such as (c), are the [task points](../ROADMAP.md#task-points) that make the change.

Source: HappyHerd at commit [`dc23a56`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206).

- **73 `happyherd` rows, before the last table.** These retain their source names for comparison with the source help: `happyherd --help`, then each command's own help. The help text is in [`src/index.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/index.ts) and [`src/commands/`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/commands) of the command line package.
- **12 `happyherd` rows in [Not shown in the help](#not-shown-in-the-help).** These come from the same source.
- **48 `bellox` rows.** These include new commands and the settled BellOx spellings of adapted commands. Additional argument forms are described in their sections.

Builds of HappyHerd made before this commit can lack some of these commands.

## Start an agent session

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `happyherd` | Start a Claude Code session that HappyHerd tracks; passes Claude's own options. `happyherd claude` is the same. | `happyherd [options]` | Adapted: `bellox claude`, without mobile control. Bare `bellox` runs native setup. |
| `happyherd codex` | Start a tracked Codex session. | `happyherd codex` | As is. The daemon uses it for Codex workers. |
| `happyherd gemini` | Start Gemini through ACP. Deprecated. | `happyherd gemini` | Not in BellOx: use `agy`. |
| `happyherd agy` | Start an Antigravity CLI session. | `happyherd agy` | As is. |
| `happyherd grok` | Start GrokBuild through ACP. | `happyherd grok` | As is. |
| `happyherd dsh` | Start dsh through ACP. | `happyherd dsh` | As is. |
| `happyherd acp` | Start any ACP-compatible agent. | `happyherd acp -- opencode --acp` | As is. |
| `happyherd resume` | Resume a session by its ID, in its saved folder. | `happyherd resume <happyherd-session-id>` | As is. |

## Sign-in and accounts

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `happyherd auth login` | Sign this machine in to the account and register it. | `happyherd auth login [--force]` | Adapted (c): finishes in the terminal, with no approval in the app or web page. |
| `happyherd auth logout` | Remove the sign-in and machine data. | `happyherd auth logout` | As is. |
| `happyherd auth status` | Show sign-in, machine and daemon state. | `happyherd auth status` | As is. |
| `happyherd connect claude` | Sign in to Claude as a named local account, or register Claude tokens with the server. | `happyherd connect claude --acct <nickname>` | Adapted (d): only the `--acct` form. No provider tokens go to the server. |
| `happyherd connect codex` | Same, for Codex. | `happyherd connect codex --acct <nickname>` | Adapted (d): as for `connect claude`. |
| `happyherd connect gemini` | Register Gemini tokens with the server and update local Gemini credentials. | `happyherd connect gemini` | Not in BellOx: Gemini is deprecated, and no tokens go to the server (d). |
| `happyherd connect grok` | Sign in to Grok as a named local account. | `happyherd connect grok --acct <nickname>` | As is. |
| `happyherd connect status` | Show provider tokens registered with the server. | `happyherd connect status` | Not in BellOx: BellOx registers none (d). |
| `happyherd accounts list` | List named coding-agent accounts. | `happyherd accounts list [claude\|codex\|grok] [--json]` | As is. |
| `happyherd accounts use` | Choose the named account a coding agent uses. | `happyherd accounts use [<provider>] <nickname>` | As is. |
| `happyherd accounts remove` | Remove a named account. | `happyherd accounts remove [<provider>] <nickname>` | As is. |

## Credentials

Task point [(n)](../ROADMAP.md#n-credentials). The CLI reads the account and managed folder saved by `bellox drive ensure --account EMAIL` and uses that folder ID for the encrypted Sheet. Missing selection returns `setup-required` with setup instructions; a damaged record returns `failed` and is preserved. Both stop before any Google call or value input; help remains available. [Credentials](CREDENTIALS.md) covers key storage, usage and limits. Direct Sheet reads expose names and ciphertext; an agent with access as the same OS user can still read the local key or use a value through a command.

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `bellox credentials list` | List names only. | `bellox credentials list [--json]` | Adapted (n): encrypted Google Sheet store. |
| `bellox credentials run` | Put selected values in a child's environment, inherit its streams and return its exit status. | `bellox credentials run [--json] --env VAR=<name> -- <command> [args...]` | Adapted (n): repeated `--env` mappings; JSON status follows child output. |
| `bellox credentials add` | Save a value from stdin or a hidden prompt under a name. | `bellox credentials add <name> [--json]` | New (n). No value argument. |
| `bellox credentials remove` | Remove an active entry. | `bellox credentials remove <name> [--json]` | New (n). Does not revoke the credential at its provider. |

## Machines and pairing

These terminal commands use the same account and server on both machines:

```sh
bellox machine auth login
bellox machine auth approve PUBLIC_KEY
bellox machine pair
bellox machine pair check CODE --json
bellox machine pair confirm CODE --machine ID --host HOST --request-id ID --json
```

Run approval and check/confirm on an existing account terminal. Use the exact
machine ID and host returned by check; reuse the request ID only to recover the
same receipt after a lost response. Pairing identifies an already enrolled
machine and does not transfer credentials. These commands are HappyHerd runtime
commands and need a HappyHerd sync server that you run.

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `happyherd machine list` | List the account's machines, whether each is online, and its CPU and memory use. | `happyherd machine list [--json]` | As is. (j) reads the same numbers. |
| `happyherd machine pair` | Show a two-minute code that identifies this running machine. The app confirms it. | `happyherd machine pair [--json]` | Adapted (c): confirmed with `bellox machine pair confirm`, not in the app. |
| `happyherd machine pair cancel` | Cancel the code. | `happyherd machine pair cancel [--json]` | As is. |
| `happyherd machine auth login` | Link account-wide machine control; approved by QR code in the app. | `happyherd machine auth login` | Adapted (c): approved from a terminal that is already signed in. |
| `happyherd machine auth status` | Show the account-control link. | `happyherd machine auth status` | As is. |
| `happyherd machine auth logout` | Remove the account-control link. | `happyherd machine auth logout` | As is. |
| `bellox machine pair confirm` | On a machine with account control, confirm the exact identity shown by check. | `bellox machine pair confirm CODE --machine ID --host HOST --request-id ID [--json]` | New (c), registered. |

## Projects and sessions

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `happyherd project list` | List the account's Projects. | `happyherd project list [--json]` | As is. |
| `happyherd project create` | Create a Project. | `happyherd project create --name NAME [--json]` | As is. |
| `happyherd project rename` | Rename a Project; its sessions stay. | `happyherd project rename PROJECT_ID --name NAME [--json]` | As is. |
| `bellox session create` | Create a tracked session on this or another machine after resource admission. | `bellox session create --local --path ABSOLUTE_PATH --provider PROVIDER [--project PROJECT_ID] [--override-resource-guard] [--json]` | Adapted (j): the daemon checks CPU and memory before launch; the override applies only to this request. Role routing changes (f) are separate. |
| `happyherd session send` | Send a message from a file; the message ID makes a retry safe. | `happyherd session send SESSION_ID --text-file ABSOLUTE_FILE --message-id ID [--json]` | As is. |
| `happyherd session inspect` | Show a session's recent messages. | `happyherd session inspect SESSION_ID [--limit 1..100] [--json]` | As is. |
| `happyherd session set-settings` | Change a session's model, effort or permission mode. | `happyherd session set-settings SESSION_ID [--model MODEL] [--effort EFFORT] [--permission MODE] [--json]` | As is. |
| `happyherd session set-commander` | Attach a Commander to a session, or detach it. | `happyherd session set-commander <session-id> <commander-id\|none> [--json]` | Not in BellOx: Commanders stay in HappyHerd. |
| `happyherd session set-project` | Put a session in a Project, or take it out. | `happyherd session set-project <session-id> <project-id\|none> [--json]` | As is. |
| `happyherd session archive` | Close its side chats, stop it and archive it; the history stays. | `happyherd session archive <session-id> [--json]` | As is. |
| `happyherd session ensure-assistant` | Reuse or start the account's long-lived Assistant session. | `happyherd session ensure-assistant [--fresh] [--json]` | Adapted (f): runs as `bellox oldblue ensure`. The Assistant is OldBlue, with the generic role in `commanders/oldblue` and no Commander; `bellox session ensure-assistant` does the same. This OldBlue runs in the HappyHerd runtime; native `bellox setup` makes its own. |

Resource refusal exits 1 and prints the reason and measured CPU/RAM against
their limits. `--json` returns `type: "session-refused"`, `success: false`,
`code: "RESOURCE_LIMIT_EXCEEDED"`, `retryable: true` and the full measurements.
Wait before retrying or choose another machine; an agent must not add
`--override-resource-guard` automatically. Defaults are 85% CPU and 90% memory;
set `resourceGuard` in the BellOx home's `settings.json` to change them.
`bellox machine list [--json]` reports capacity from the same sampler. Running
sessions and existing-session resumes are unchanged. See [Resource guard](RESOURCE-GUARD.md).

## Workers: side chats

A side chat is a child session started from a parent with a six-part brief: outcome, scope, dependencies, write ownership, verification and handoff. In BellOx this is how a project manager, which keeps its context, starts a short-lived worker.

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `happyherd session side-chat create` | Start a child session from a parent, with the brief. `--context fresh` starts it without the parent's history. | `happyherd session side-chat create <parent-session-id> <brief-options> [--context inherit\|fresh] [--provider <provider>] [--json]` | Adapted (j): uses the same daemon admission check and retains a structured resource refusal in a failed receipt. |
| `happyherd session side-chat list` | List a parent's side chats. | `happyherd session side-chat list <parent-session-id> [--json]` | As is. |
| `happyherd session side-chat status` | Show one side chat's state. | `happyherd session side-chat status <child-session-id> [--json]` | As is. |
| `happyherd session side-chat inspect` | Same as `status`. | `happyherd session side-chat inspect <child-session-id> [--json]` | As is. |
| `happyherd session side-chat stop` | Stop the side chat's agent. | `happyherd session side-chat stop <child-session-id> [--json]` | As is. |
| `happyherd session side-chat pause` | Same as `stop`. | `happyherd session side-chat pause <child-session-id> [--json]` | As is. |
| `happyherd session side-chat close` | Stop and archive one side chat, or all of a parent's with `--all`. | `happyherd session side-chat close <child-session-id> [--json]` | As is. |
| `happyherd session side-chat reopen` | Resume the same side chat; it keeps its parent. | `happyherd session side-chat reopen <child-session-id> [--json]` | As is. |
| `happyherd session side-chat resume` | Same as `reopen`. | `happyherd session side-chat resume <child-session-id> [--json]` | As is. |

## Workers: native routes

A native PM's worker runs once from a brief: start, then result to the same
PM, then explicit acceptance. `--via codex` and `--via claude` start a new
read-only session of that tool. Use the same task ID and route for the three
actions and every retry; no route falls back to another. A start, or a
delivery of a result to the PM, is refused with `RESOURCE_LIMIT_EXCEEDED` while
CPU or memory is above the limits in the BellOx home's `settings.json`; retry
later. There is no override. `--via ssh` runs
the fixed internal command `bellox worker remote-run --json` on the other
machine. There, the agent's engine is the `provider` that both machines'
`native/remote.json` name, `codex` or `claude`. The other machine refuses
before anything runs when it did not opt in that agent or names a different
engine, and no engine stands in for the other.
Formats and limits: [the package README](../packages/bellox/README.md#workers)
and `bellox worker --help`.

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `bellox worker start` | Start one worker for a PM from a brief on stdin (up to 64 KiB), in the PM's saved folder. `--via codex` or `--via claude` runs a new read-only Codex or Claude Code session once; `--via happyherd` starts a session in an installed HappyHerd; `--via ssh` runs an existing Codex or Claude Code agent on another machine that opted in. | `bellox worker start --via codex\|claude\|happyherd\|ssh --project PROJECT_ID --task TASK_ID [--provider ENGINE] [--target ID] [--json] < brief.txt` | New (f, j): native, implemented, untested. `--provider` only with `happyherd`; `--target` only with `ssh`, naming an entry of the private `native/remote.json` on both machines. Both entries name the same agent and engine (`provider`: `codex` or `claude`); a target named on one machine only, or with a different engine on each, is refused before it runs. |
| `bellox worker result` | Give the worker's saved result to the same PM and print the PM's answer. | `bellox worker result --via ROUTE --project PROJECT_ID --task TASK_ID [--target ID] [--json]` | New (f): native, implemented, untested. The result goes to the saved PM session in its own engine, Codex or Claude Code; a PM whose saved engine changed is refused. If the PM is busy, retry with the same IDs. |
| `bellox worker accept` | Record your explicit acceptance after the result was delivered. With `--via happyherd` it also archives the worker's HappyHerd session. | `bellox worker accept --via ROUTE --project PROJECT_ID --task TASK_ID [--target ID] [--json]` | New (f): native, implemented, untested. |

## OldBlue, project managers and the Hub

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `happyherd commander list` | List Commander definitions. | `happyherd commander list` | Adapted (h): hidden from the help. The memory reflector reads the roster of role folders through `bellox commander list --json` ([MEMORY.md](MEMORY.md)). |
| `happyherd commander create` | Install a new Commander from a manifest. | `happyherd commander create --manifest <file>` | Not in BellOx: Commander personas stay in HappyHerd. |
| `happyherd commander guide` | Write missing shared guides; keep existing files. | `happyherd commander guide [--json]` | Adapted (f): `bellox setup` writes the OldBlue and project-manager guides. |
| `bellox oldblue status` | Say whether this BellOx home has a saved native OldBlue, without creating one or starting a provider. | `bellox oldblue status [--json]` | New (f): native, implemented, untested. Saved means recorded, not running. |
| `bellox oldblue show` | Show the saved native OldBlue's record, without reading its workspace or conversation. | `bellox oldblue show [--json]` | New (f): native, implemented, untested. |
| `bellox pm send` | Send a message from stdin (up to 1 MiB) to a Project's PM: resume its saved native session and print the answer. | `bellox pm send --project PROJECT_ID [--json] < message.txt` | New (f): native, implemented, untested. The PM keeps its saved engine; `--provider` is refused. A busy session returns `busy`. `--independent` is still accepted. |
| `bellox pm list` | List the saved native project managers of this BellOx home, without starting a provider or reading conversations. | `bellox pm list [--json]` | New (f), registered: native, implemented, untested. |
| `bellox pm create` | Create or reuse a Project's persistent local session and verified Hub tab; providers: codex or claude. | `bellox pm create --project PROJECT_ID --path ABSOLUTE_PATH [--provider codex] [--json]` | New (f), registered. |
| `bellox pm show` | Show one saved native project manager's record, without starting a provider or reading its conversation. | `bellox pm show PROJECT_ID [--json]` | New (f), registered: native, implemented, untested. |
| `bellox pm remove` | Stop and archive the session and workers; disable tab routing, keeping memory and discussion. | `bellox pm remove <pm-id> [--json]` | New (f), registered. |
| `bellox hub show` | Print the link to your Hub. | `bellox hub show [--json]` | New (f), built: reads the record in the BellOx home without a Google call; exit 2 until a finished Hub is recorded. |
| `bellox hub ensure` | Copy the Hub template into the BellOx Drive folder when there is no Hub yet. | `bellox hub ensure [--json]` | New (f), built ([the copy step](../hub/README.md#the-copy-step)): needs the BellOx Drive folder. Native `bellox setup` makes the same Hub itself, and `bellox setup google-workspace` runs this command too. |
| `bellox hub watch` | With `--once`, run one pass: allowed comments on the Projects tab go to OldBlue, comments on a Project's tab go to its PM, and each accepted answer is posted once in the same thread. Each pass also syncs README mentions and uploads queued backups. Without it, install the one-minute crontab block if it is missing. | `bellox hub watch [--once] [--json]` | New (f, g): native, implemented, untested. Linux and macOS cron; no server or daemon. [Routing, state and recovery](HUB-WATCH.md). |
| `bellox access list` | Show who may trigger agents, as listed in the Hub README. Only you by default. | `bellox access list [--json]` | New (g), built: reads the README through gwscli by the comment watcher's rules; `bellox hub watch` checks this list. |
| `bellox access bind-owner` | Bind the saved Hub owner's Google identity through one agent-marked README setup comment. | `bellox access bind-owner [--json]` | New (g): explicit for older Hubs; reuses a saved binding and keeps the active README list authoritative. An uncertain write is retained, never repeated automatically. [Identity and limits](GOOGLE.md#who-wrote-a-comment). |
| `bellox access sync` | Add people mentioned with @ on the Hub's README tab to its list now. A schedule also runs it. | `bellox access sync [--once] [--json]` | New (g), built: only mentions on the README tab count, since agents write the other tabs. It adds each person once, as a mention on a new line, and never removes one. Without `--once` it keeps one schedule every 5 minutes, which runs `sync --once`; that schedule needs the daemon. On the default path, each Hub check pass does the same sync. |
| `bellox cowork serve` | The local connector that the BellOx Cowork plugin starts: it lists the PMs and, when you confirm, sends a message to OldBlue or a PM on this machine. It never creates a session. | `bellox cowork serve` | New (f): native, implemented, untested. Claude Cowork starts it after you add and approve the plugin file that setup prepares; you do not run it yourself. |

A native PM is created by OldBlue from a Hub comment, or by
`bellox setup --independent --project PROJECT_ID --path ABSOLUTE_PATH`.
`bellox pm list` and `pm show` read native records. The separate, optional
HappyHerd runtime uses `pm create`, `pm remove`, `pm list --legacy` and
`pm show PROJECT_ID --legacy`; it requires an existing runtime Project, Hub,
daemon and account-control sign-in. These operations do not change native PMs.
[Project managers](PROJECT-MANAGERS.md) covers both paths and their recovery limits.

## Memory, Drive and backup

The Drive commands manage BellOx's own folder; selecting an arbitrary folder by
ID is not exposed.

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `bellox memory list` | List the memory of OldBlue and of each Project's manager, with the size of each memory file. | `bellox memory list [--json]` | New (h). |
| `bellox memory show` | Show what OldBlue or a project manager remembers: working and long-term memory, with the file paths. | `bellox memory show <oldblue\|project-id> [--json]` | New (h). |
| `bellox memory observe` | For each role with a saved session, record the evidence of that session from the previous day in the role's observations. Only that session's transcripts are read, from a private copy; other sessions are never opened. The daily schedule that `bellox setup` installs runs it with `--days 3`. | `bellox memory observe [DATE \| --since DATE --until DATE \| --days N]` | New (h). Runs HappyHerd's observer script on OldBlue's engine, Codex or Claude Code. `--days N` covers the last N complete days, 1 to 14. |
| `bellox memory reflect` | For every role, fold observations into working and long-term memory, check the result, publish it and audit it. The weekly schedule that `bellox setup` installs runs it. | `bellox memory reflect [--max-concurrency 1..3] [--model MODEL] [--no-timeout]` | New (h). Runs HappyHerd's reflector script on OldBlue's engine, Codex or Claude Code; it always takes every role. `--model` names a model of that engine. |
| `bellox drive show` | Show the recorded Drive folder without calling Google. | `bellox drive show [--json]` | Adapted (e): always the BellOx folder. |
| `bellox drive ensure` | Find or create the managed BellOx folder. | `bellox drive ensure [--account EMAIL] [--json]` | Adapted (e): through gwscli ([GOOGLE.md](GOOGLE.md)). |
| `bellox backup store` | Show or choose the backup destination; Drive remains the default. | `bellox backup store [drive\|github --repository OWNER/REPO --credential NAME] [--json]` | New (step 8): implemented with transfers, checked restore, retry and retention. GitHub must be private and uses a named credential in the existing Google credential store; selection pins its repository ID and default branch. `store drive` resumes Drive. [Selection and limits](BACKUP.md#choose-a-store). |
| `bellox backup now` | Queue memory and allowed local records for the selected store. | `bellox backup now [--json]` | New (i): uploads to Drive or the selected private GitHub repository right away. Failed uploads stay queued: the daemon retries them, and on the default path each Hub check pass uploads the queue. Native sessions queue their role memory for Drive and upload nothing themselves. [Backup guide](BACKUP.md). |
| `bellox backup status` | Show local pending work, last success and last failure with its reason. | `bellox backup status [--json]` | New (i): runs in `bellox`, offline. |
| `bellox backup list` | List candidate snapshot IDs in the selected store without downloading them. | `bellox backup list [--json]` | New (i, step 8): uses the selected store; Drive uses setup’s saved Google account. |
| `bellox backup restore` | Verify every file before restoring; nonempty destinations need explicit overwrite. | `bellox backup restore <snapshot-id> --to FOLDER [--overwrite] [--json]` | New (i, step 8): uses the selected store; Drive uses setup’s saved Google account. [Restore limits](BACKUP.md#restore-on-a-new-machine). |
| `bellox backup archive` | Upload only named files and folders to the BellOx archive area, optionally grouped by Project. | `bellox backup archive <path>... [--project PROJECT_ID] [--json]` | New (i): registered; unchanged work is reused and failed uploads stay in the backup queue for retry. Uses `BellOx/archive` on Drive or `.bellox/archive` on GitHub. [Archive format and receipts](BACKUP.md#archive-finished-work). The top-level `archive` name remains UWA (o). |

## UWA agent archive

The native Workspace journey uses `bellox archive enable|preauthorize|requests|authorize|revoke`
for owner authorization and the existing `bellox hub watch --once --json`
handler with an explicit local approval for the exact project/customer, original
PM and source post. After owner `enable`, explicit `[UWA]` requests wait across
watcher cycles for a local owner grant selected by ticket. Plain tasks remain
ordinary; approval has no timing race with the schedule. A fixed named topic can
also be preauthorized once for new authenticated owner `[UWA:topic]` posts, with
no per-task terminal grant. `archive.json` alone does not enable watched-comment offload.
See [native UWA approval and installed usage](UWA.md#native-workspace-delivery-explicit-owner-approval).
The standalone commands below remain explicit operator operations.

Task point [(o)](../ROADMAP.md#o-uwa-the-agents-private-archive). These commands
are registered in the BellOx router. People continue requesting work and
reviewing results in Workspace; the private Q&A repository is for agents.
Repository scope comes from local configuration, never an operation flag.
Setup and JSON payload examples: [UWA.md](UWA.md#using-the-commands).

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `bellox archive search` | Search the configured private Q&A archive; preserve incomplete results and accepted-answer evidence. | `bellox archive search "plain terms" [--json]` | New (o), registered. |
| `bellox archive ask` | Create a question with constraints and required evidence. | `bellox archive ask --file PATH [--json]` | New (o), registered. |
| `bellox archive answer` | Post an evidence-bearing answer in the configured repository. | `bellox archive answer <discussion> --file PATH [--json]` | New (o), registered. |
| `bellox archive accept` | Mark the answer only with explicit verification, then read back accepted state. | `bellox archive accept <discussion> <comment-id> --file PATH [--json]` | New (o), registered. |
| `bellox archive show` | Read a scoped question, its comments and accepted answer. | `bellox archive show <discussion> [--json]` | New (o), registered. |
| `bellox archive public` | Explicit public-only read with a separate credential and sensitivity guard; never posts. | `bellox archive public "safe terms" [--json]` | New (o), registered. |
| `bellox archive enable` | Enable holding explicit `[UWA]` requests on an existing project, bound to its original PM. No archive/provider permission. | `bellox archive enable --project PROJECT [--json]` | Local hold configuration; no credential lookup or content mutation. |
| `bellox archive preauthorize` | Grant one fixed query and optional fixed curated question for future authenticated owner posts on this project. | `bellox archive preauthorize --project PROJECT --topic NAME --file OWNER_PROJECTION.json [--json]` | Trusted local configuration only; comments select a name, never grant or supply outbound fields. |
| `bellox archive requests` | List the active topic and this project's held/blocked tickets, source links, blocked reasons and write status. | `bellox archive requests --project PROJECT [--json]` | Native owner authorization; read-only. |
| `bellox archive authorize` | Resolve the exact source and original PM, verify existing credentials/private Q&A identities, and save local authorization from owner-approved fields. | `bellox archive authorize --project PROJECT --request TICKET --file OWNER_PROJECTION.json [--json]` | No guessed internal IDs, provider turn, content mutation or receipt editing. |
| `bellox archive revoke` | Revoke both grant kinds, or only the named topic; retain holds and receipts without fallback or rebind. | `bellox archive revoke --project PROJECT [--topic NAME] [--json]` | Local only; no service calls. |

`<discussion>` is a positive discussion number or its GitHub discussion URL.
For the standalone write operations, `--file -` reads JSON from standard input;
`authorize` reads an owner projection file. Help is local; malformed
arguments exit 2. Missing archive settings or an unprovisioned local credential
key produce `setup-required` and exit 1 before service access. With `--json`,
errors are one `{ "error", "code" }` object; successful commands return the
library result. `bellox credentials` uses the selected Google account and
managed folder. UWA requires an already provisioned store; see
[Credentials](CREDENTIALS.md#what-to-type).

## HTML artifacts (Vercel)

Task point [(m)](../ROADMAP.md#m-html-artifacts-with-comments-vercel). An HTML artifact becomes a preview in the user's own Vercel account only when `bellox artifact publish` is run; nothing is uploaded by default. People comment on the rendered page with Vercel's built-in comments, and the agent reads and answers them through BellOx, which runs [`vercel comments`](https://vercel.com/docs/cli/comments). These five forms are settled by (m) and run in `bellox`. Setup, examples and limits: [ARTIFACTS.md](ARTIFACTS.md).

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `bellox artifact publish` | Deploy an `.html` file or a folder as a preview in your own Vercel account and print its link. The only command that uploads. | `bellox artifact publish <path> [--json]` | New (m). |
| `bellox artifact list` | List published artifacts from the local record, with their links and the open threads at the last check. Needs no network. | `bellox artifact list [--json]` | New (m). |
| `bellox artifact comments` | Show an artifact's open comment threads. With `--new`, only comments no earlier `--new` call returned: the call an agent polls. | `bellox artifact comments <artifact> [--new] [--json]` | New (m). |
| `bellox artifact reply` | Add a Markdown reply to a thread, from `--message`, a file, or standard input. | `bellox artifact reply <artifact> <thread> (--message TEXT \| --file PATH) [--json]` | New (m). |
| `bellox artifact resolve` | Resolve a thread, after an optional closing reply. | `bellox artifact resolve <artifact> <thread> [--message TEXT] [--json]` | New (m). |

## Setup and integrations

The public command shapes are:

```text
bellox
bellox setup [--account EMAIL] [--provider codex|claude] [--credentials FILE] [--json]
bellox setup --independent [--provider codex|claude] [--project PROJECT_ID --path ABSOLUTE_PATH] [--json]
bellox setup google-workspace [--credentials FILE]
bellox setup github
bellox setup ticktick
bellox setup --all [--json]
bellox setup --tracker github|ticktick [--json]
bellox setup --project PROJECT_ID --place PLACE [--json]
bellox setup --help
```

```text
bellox setup ─→ Google's Workspace CLI ─→ BellOx Drive folder ─→ Hub ─→ OldBlue ─→ Cowork file ─→ crontab blocks
               installed if missing;      found or created      filled   Codex or   to add and     hub watch, each minute;
               sign-in here or reused                            tabs     Claude     approve        memory jobs, daily and weekly
```

Bare `bellox setup`, like bare `bellox`, is the native setup. It needs no BellOx account,
server, daemon or second terminal, and running it again reuses everything it
made. A saved Google account is never switched: `--account` must match it, and
another signed-in account stops setup. `--credentials FILE` goes only to Google's
CLI, as its OAuth client. `--provider` sets the engine of a new OldBlue.
Without it, a new OldBlue uses Codex when `codex` is on the PATH, otherwise
Claude Code (`claude`); with neither, setup stops before any Google step and
names both `--provider` values. An existing OldBlue keeps its engine, and setup
refuses a different one. The Cowork
plugin file (`cowork/bellox.plugin.zip`) is only written: you add it in Cowork
and approve it yourself.

For a new Hub, setup posts one agent-marked README comment and saves the owner's
Google user ID from the signed-in write response in a private receipt. Older
Hubs need explicit `bellox access bind-owner [--json]`; setup does not retrofit
them. The binding never restores access removed from the README list. An
uncertain write stops without retry; keep its receipt and inspect the README.

`--json` prints one result object. Implemented, untested; see
[onboarding](ONBOARDING.md) for each step's limits.

`--independent` creates or reuses native sessions only: OldBlue and, with
`--project` and `--path`, one PM in that folder. It uses no Google account and
makes no Hub, Hub tab or schedule. A new PM uses OldBlue's engine unless
`--provider` is given.

Explicit integration names and `--all` keep their existing setup flows.
`--tracker` and `--project`/`--place` keep the account's tracker settings without
selecting an integration. `setup --help` shows the native options;
`setup google-workspace --help` shows integration help.

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `happyherd setup` | Check and connect Google Workspace, GitHub and TickTick; choose the task tracker. | `happyherd setup [NAME] [--tracker ticktick\|github] [--json]` | Adapted (c, e, f): bare `bellox setup`, and bare `bellox`, run the native setup above. Explicit integration names, `--all`, tracker and Project-place flags retain integration setup as described above. |
| `happyherd setup google-workspace` | Google sign-in, with options for Google's own setup. | `happyherd setup google-workspace [--credentials FILE] [--gcloud-project ID] [--create-project] [--enable-apis]` | Adapted (e): through gwscli; the user runs its sign-in ([GOOGLE.md](GOOGLE.md)). One sign-in serves the Hub, comments and Drive. |
| `happyherd integration list` | Show each tool as ready, not signed in or not installed. | `happyherd integration list [--json]` | Adapted (e): checks gwscli instead of gog, gh and TickTick, with no task tracker or account link. Checking the coding agents is still to come. |
| `happyherd integration check` | The same, exiting 0 only when ready. | `happyherd integration check [NAME] [--json]` | Adapted (e): as above. By name it also checks `github` and `ticktick`, which `bellox setup` still connects. |
| `happyherd tracker show` | Show the task tracker and where each Project's tasks are kept. | `happyherd tracker show [--project PROJECT] [--json]` | As is: `bellox tracker show` remains available for explicit tracker setup. |

## Service, schedules and server

This table describes the optional imported HappyHerd runtime. These services
are not setup steps for native BellOx. The default Hub schedule uses cron;
`bellox server` is retired and refuses startup.

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `happyherd daemon start` | Start the background service that runs sessions. | `happyherd daemon start` | As is. |
| `happyherd daemon stop` | Stop it; sessions stay alive. | `happyherd daemon stop` | As is. |
| `happyherd daemon status` | Show its state. | `happyherd daemon status` | As is. |
| `happyherd daemon list` | List the sessions it runs. | `happyherd daemon list` | As is. |
| `happyherd automation list` | List this machine's schedules. | `happyherd automation list [--json]` | As is. |
| `happyherd automation create` | Add a schedule: an agent run, a memory upkeep run, or a fixed program. | `happyherd automation create --name NAME --kind scheduled\|memory-maintenance --instruction TEXT --schedule CRON --timezone IANA --workspace PATH --rail claude\|codex` | Adapted (h): `--role oldblue\|PROJECT_ID\|none` names the role the run belongs to, OldBlue or a project manager; `--commander` stays as a hidden alias. |
| `happyherd automation update` | Change a schedule. | `happyherd automation update ID [the same optional flags]` | Adapted (h): as for `create`. |
| `happyherd automation pause` | Pause a schedule. | `happyherd automation pause ID [--json]` | As is. |
| `happyherd automation resume` | Resume it. | `happyherd automation resume ID [--json]` | As is. |
| `happyherd automation run-now` | Run it once now. | `happyherd automation run-now ID [--json]` | As is. |
| `happyherd automation delete` | Delete it. | `happyherd automation delete ID [--json]` | As is. |
| `happyherd automation history` | Show its past runs. | `happyherd automation history ID [--json]` | As is. |
| `happyherd automation stop-run` | Stop a running run. | `happyherd automation stop-run AUTOMATION_ID RUN_ID [--json]` | As is. |
| `happyherd automation abandon-run` | Give up a run that cannot be stopped, with explicit confirmation. | `happyherd automation abandon-run AUTOMATION_ID RUN_ID --session SESSION_ID\|none --confirm ABANDON [--json]` | As is. |
| `happyherd server` | Run the sync server, and the web app when bundled, on this machine. | `happyherd server [--port 3005] [--host 127.0.0.1] [--reset] [--no-persist]` | Not in BellOx: BellOx neither ships nor starts a sync server. |

## Safety and diagnostics

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `happyherd sandbox configure` | Set up operating-system sandboxing, step by step. | `happyherd sandbox configure` | As is. |
| `happyherd sandbox status` | Show the sandbox settings. | `happyherd sandbox status` | As is. |
| `happyherd sandbox disable` | Turn sandboxing off. | `happyherd sandbox disable` | As is. |
| `happyherd doctor` | Check settings, sign-in and processes. | `happyherd doctor` | Adapted (d): also prints the endpoints in use and what leaves the machine. |
| `happyherd doctor clean` | Kill every related process: daemon and sessions. | `happyherd doctor clean` | As is. |
| `happyherd notify` | Send a push notification to the mobile app. | `happyherd notify -p <message> [-t <title>]` | Not in BellOx: there is no app to notify (d). Answers go back to the Docs thread (e, f). |

## Not shown in the help

These exist in the source but are not listed by `--help`.

| Command | What it does | Usage | BellOx |
| --- | --- | --- | --- |
| `happyherd bye` | Print "Bye!". | `happyherd bye` | Not in BellOx. |
| `happyherd logout` | Old form of `auth logout`. | `happyherd logout` | Not in BellOx: use `bellox auth logout`. |
| `happyherd daemon start-sync` | Run the service in the foreground; `daemon start` uses it. | `happyherd daemon start-sync` | As is. |
| `happyherd daemon stop-session` | Stop one session through the service. | `happyherd daemon stop-session <session-id>` | As is. |
| `happyherd daemon logs` | Print the path of the latest service log. | `happyherd daemon logs` | As is. |
| `happyherd daemon install` | Install the service system-wide. macOS only; needs sudo. | `sudo happyherd daemon install` | As is. |
| `happyherd daemon uninstall` | Remove that system service. macOS only; needs sudo. | `sudo happyherd daemon uninstall` | As is. |
| `happyherd session side-chat close-all` | Close all of a parent's side chats; the same as `close <parent-session-id> --all`. | `happyherd session side-chat close-all <parent-session-id> [--json]` | As is. |
| `happyherd gemini model set` | Save the Gemini model. | `happyherd gemini model set <model>` | Not in BellOx: Gemini is deprecated. |
| `happyherd gemini model get` | Show it. | `happyherd gemini model get` | Not in BellOx: as above. |
| `happyherd gemini project set` | Save the Google Cloud project Gemini uses. | `happyherd gemini project set <project-id>` | Not in BellOx: as above. |
| `happyherd gemini project get` | Show it. | `happyherd gemini project get` | Not in BellOx: as above. |

## Open decisions

1. **Bare `bellox` — settled.** It runs native setup, the same as `bellox setup`.
2. **Names of new commands.** `pm`, `hub` and `access` are settled by task points (f) and (g). The task point that builds each one settles it here first. The `memory` group is settled in [MEMORY.md](MEMORY.md), and `backup` (including `store`, `restore` and `archive`) in [BACKUP.md](BACKUP.md). Task point (e) settled `drive`; (f) settled `oldblue`; (m) settled `artifact`; (o) reserves `archive` for UWA. Finished-work uploads use `backup archive`.
3. **Saved credentials without the app — settled.** Values are encrypted locally before reaching the `credentials` Sheet, with a key kept in the BellOx home. This protects Sheet-only access; it does not isolate values from a same-user local agent. See [Credentials](CREDENTIALS.md).
