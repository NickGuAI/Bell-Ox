# Onboarding: from install to your first reply

The path of a new user, from installing OxBell to the first reply that a comment in a Google Doc brings back. Each step links the document that owns it and gives its state. Back to the [README](../README.md).

This guide covers [OxBell v0.0.1](https://github.com/NickGuAI/OxBell/releases/tag/v0.0.1). Setup uses the bundled OldBlue and HH Hub template. The [installation guide](../README.md#install) covers GitHub, npm when published, and source builds.

The install command continues directly into setup in the same terminal.
Follow the prompts to select an engine, install it if needed and sign in.
Setup then connects Google, creates the Hub and OldBlue, and schedules the
comment checks and memory jobs. Run `oxbell setup` again to resume.

After core setup, choose whether to configure a private GitHub archive (UWA).
The guide asks for the repository, Q&A category and named credential, then
asks separately which memory labels may be uploaded. You can skip UWA and
continue with local memory and Drive backup. No benchmark data is imported.

With redirected input or `--json`, setup does not ask these terminal questions.
Automated callers supply their engine and archive configuration separately.

```text
 Before setup              oxbell setup                      After setup
 ────────────              ────────────                      ───────────
 1 Node.js and OxBell      4 run it                          9  each minute: comments read, authors checked
 2 Select and sign in     5 Google sign-in                  10 Projects comment: OldBlue answers or creates a Project
 3 cron (Linux, macOS)     6 OxBell folder and Hub in Drive  11 your comment on the Project's tab
                           7 OldBlue's session               12 the manager answers, or scoped tasks
                           8 Hub check, memory jobs, Cowork  13 one reply in the same thread
                           Optional UWA configuration       14 memory kept up daily; backed up
```

No OxBell account, server, daemon or second terminal takes part in this path.

**Implemented** describes what the CLI does. [CI.md](CI.md) identifies the steps covered by automated checks and the limits of that evidence.

| # | Step | Owner | State |
| --- | --- | --- | --- |
| 1 | Install Node.js 24 and OxBell | [Install](../README.md#install) | [v0.0.1 on GitHub](https://github.com/NickGuAI/OxBell/releases/tag/v0.0.1) |
| 2 | Follow the prompts to select Codex or Claude Code, install it if needed and sign in. A saved engine is reused. With both installed, `--provider claude` selects Claude Code | [OxBell package README](../packages/oxbell/README.md) | Implemented: OxBell starts the installed tool with your sign-in and edits no profile. Workers started from comments use their manager's engine |
| 3 | On Linux or macOS, have cron running for your user | [The Hub check](HUB-WATCH.md#schedule) | Implemented: Windows is not supported; there, setup stops at the Hub check (step 8) |
| 4 | Run `oxbell setup`, or bare `oxbell`. It does steps 5 to 8. Options: `--account EMAIL`, `--provider codex\|claude`, `--credentials FILE`, `--json` | [Setup](COMMANDS.md#setup) | Implemented: running it again reuses everything it made, keeps a saved OldBlue untouched and refreshes only its own crontab block |
| 5 | Google: setup installs Google's Workspace CLI if it is missing and runs its browser sign-in in this terminal, or reuses your sign-in | [GOOGLE.md](GOOGLE.md#how-you-sign-in) | Implemented: a saved account is never switched; another signed-in account stops setup |
| 6 | Drive: the OxBell folder, and your Hub in it using the [shared Hub template](../hub/README.md) | [The copy step](../hub/README.md#the-copy-step) | Implemented: existing finished Hubs keep their layout. Missing or trashed saved resources stop setup. An unfinished copy resumes only when its content still matches the template; edited or unknown content is preserved and stops setup. New Hubs get one agent-marked README setup comment; its signed-in Google write response binds the owner's user ID in a private receipt |
| 7 | OldBlue: one persistent session with its own memory. Without `--provider`, a new OldBlue uses Codex when `codex` is on your PATH, otherwise Claude Code (`claude`) | [Native setup](../packages/oxbell/README.md#first-run) | Implemented: an existing OldBlue keeps its engine. Interactive setup offers engine installation before step 5. Non-interactive setup reports missing prerequisites. Setup's output names OldBlue's engine. Its Codex thread is named `OldBlue`; whether the Codex desktop app shows it is not verified |
| 8 | The Hub check: one crontab block that runs `oxbell hub watch --once` every minute. A second block runs the memory jobs: `oxbell memory observe` daily and `oxbell memory reflect` weekly. Setup also writes a Cowork plugin file, `cowork/oxbell.plugin.zip` in the OxBell home, and prints where it is | [The Hub check](HUB-WATCH.md), [the memory schedule](MEMORY.md#the-schedule), [desktop apps](../packages/oxbell/README.md#desktop-apps) | Implemented. If a schedule cannot be installed, setup still prints the Hub link, reports the error and exits 1; fix cron, then run `oxbell setup` again (or `oxbell hub watch` for the Hub check alone). Cowork: you add the file in Cowork and approve it; no documented interface lets OxBell do that for you |
| 9 | Each minute, OxBell checks open comments and their authenticated authors | [Who wrote a comment](GOOGLE.md#who-wrote-a-comment) | The owner stays enabled. Guests need chips on one owner-bearing grant line plus verified Google profile identity. The watcher never expands access. |
| 10 | You comment on the Projects tab. OldBlue answers, or creates the Project with its manager and a child tab under Projects, then replies with the tab's link | [Create a Project and its PM](PROJECT-MANAGERS.md) | Implemented: legacy Hubs keep their existing tab placement. A Project ID registered on this machine with `setup --independent` attaches that manager and its folder; otherwise the manager works in a new private folder in the OxBell home. A comment cannot choose a folder |
| 11 | You comment on the Project's tab, or reply in the Projects thread that created it | [Give work](../hub/README.md) | Implemented |
| 12 | The PM answers directly or plans distinct tasks, engine choices, dependencies and review | [Hub comment replies](HUB-WATCH.md) | Workers retain existing read-only capabilities. Independent review follows risk; concrete corrections resume the original worker until verified or genuinely blocked. Task locks isolate work; PMs remain available during execution. No fixed worker or revision count. Existing resource and uncertainty guards remain. |
| 13 | The accepted answer is posted once, in the same thread, marked as an agent's reply | [The Hub check](HUB-WATCH.md#replies-and-recovery) | Implemented: a request that fails gets one notice when safe. Inspect an unconfirmed reply in the original thread before requesting another attempt. Unknown actions are never replayed; recovery holds apply to the affected thread or Project, while unrelated work continues. Ordinary notes tabs are ignored; see [recovery](HUB-WATCH.md#recovery-holds) |
| 14 | OldBlue and each manager keep what they learned. Every day the observer files session evidence. Each weekly pass runs one agent to clean every seat, then lists repeated rules in OldBlue’s `commanders/oldblue/agentcontext/memory/RULE_CANDIDATES.md`, section `待批阅`. Hub Global Rules candidates need your approval on the Hub; until then seat copies stay. The Hub check copies their memory to Drive; `oxbell backup now` does it at once | [MEMORY.md](MEMORY.md), [BACKUP.md](BACKUP.md) | Implemented: each turn starts with that role's memory; the two jobs need Python 3.9 or later and OldBlue's engine, Codex or Claude Code, and have not yet run on a real machine; each Hub check pass uploads the queued backups |
| Older Hub | Run `oxbell access bind-owner [--json]` explicitly to bind its owner | [Who wrote a comment](GOOGLE.md#who-wrote-a-comment) | Implemented: reuses a saved binding and preserves the README list. Rerunning setup does not retrofit it. An uncertain write stops without retry; keep the private receipt and inspect the README |
| Optional | A manager from the terminal: `oxbell setup --independent --project ID --path ABSOLUTE_PATH`, then `oxbell pm send --project ID < message.txt`. `oxbell pm list` and `oxbell oldblue status` show the saved roles | [Project managers from the terminal](../packages/oxbell/README.md#project-managers-from-the-terminal) | Implemented: no Google account, Hub or schedule. The manager gets a Hub tab when a Projects comment names its project ID |
| Optional | A worker on another machine: `oxbell worker start --via ssh --target ID` | [Workers](../packages/oxbell/README.md#workers) | Implemented: both machines opt in through a private `native/remote.json`; OpenSSH uses your existing keys and known hosts |
| Optional | A result that is an HTML page becomes a preview in your Vercel account: `oxbell artifact publish` (New (m)) | [ARTIFACTS.md](ARTIFACTS.md) | Built (m), in `main`. Not yet run against a real Vercel account |
