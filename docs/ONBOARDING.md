# Onboarding: from install to your first reply

The path of a new user, from installing BellOx to the first reply that a comment in a Google Doc brings back. Each step links the document that owns it and gives its state. Back to the [README](../README.md).

**Pre-release candidate: built, unit-tested and packed; target acceptance is in progress.** Public installation awaits a linked release. The complete real-user journey and desktop integration are not yet proved. Task point (k) of the [roadmap](../ROADMAP.md#task-points), the clean-machine run, remains an acceptance requirement.

```text
 Before setup              bellox setup                      After setup
 ────────────              ────────────                      ───────────
 1 Node.js and BellOx      4 run it                          9  each minute: comments read, authors checked
 2 Codex (or Claude Code)  5 Google sign-in                  10 Projects comment: OldBlue answers or creates a Project
 3 cron (Linux, macOS)     6 BellOx folder and Hub in Drive  11 your comment on the Project's tab
                           7 OldBlue's session               12 the manager answers, or one worker
                           8 the Hub check, a Cowork file    13 one reply in the same thread
                                                             14 memory kept; backup on request
```

No BellOx account, server, daemon or second terminal takes part in this path.

**Implemented** describes the current code, not a claim that every step has passed real-account acceptance. Targeted tests have run; [CI.md](CI.md) describes the test coverage and its limits. Use Node.js 24 (recommended); Linux requires Node.js 20.8 or later, and macOS supports Node.js 20 or later.

| # | Step | Owner | State |
| --- | --- | --- | --- |
| 1 | Install Node.js 24 (recommended; Linux minimum 20.8, macOS minimum 20), then, after a linked release, BellOx: `npm install --global bellox --foreground-scripts` | [Status](../README.md#status) | Candidate built and packed; public installation awaits a linked release. The package contains no server and runs no install script |
| 2 | Install Codex and sign in to it. To run OldBlue and the managers in Claude Code instead, install Claude Code too and sign in | [BellOx package README](../packages/bellox/README.md) | Implemented: BellOx starts the installed tool with your sign-in and edits no profile. Workers started from comments use their manager's engine |
| 3 | On Linux or macOS, have cron running for your user | [The Hub check](HUB-WATCH.md#schedule) | Implemented: Windows is not supported; there, setup stops at the Hub check (step 8) |
| 4 | Run `bellox setup`, or bare `bellox`. It does steps 5 to 8. Options: `--account EMAIL`, `--provider codex\|claude`, `--credentials FILE`, `--json` | [Setup](COMMANDS.md#setup) | Implemented: running it again reuses everything it made, keeps a saved OldBlue untouched and refreshes only its own crontab block |
| 5 | Google: setup installs Google's Workspace CLI if it is missing and runs its browser sign-in in this terminal, or reuses your sign-in | [GOOGLE.md](GOOGLE.md#how-you-sign-in) | Implemented: a saved account is never switched; another signed-in account stops setup |
| 6 | Drive: the BellOx folder, and your Hub in it with the tabs README, Projects and Global Rules | [The copy step](../hub/README.md#the-copy-step) | Implemented: a saved folder or Hub that is missing, trashed or unfinished stops setup and is never replaced. New Hubs get one agent-marked README setup comment; its signed-in Google write response binds the owner's user ID in a private receipt |
| 7 | OldBlue: one persistent session in Codex, or in Claude Code with `--provider claude`, with its own memory | [Native setup](../packages/bellox/README.md#first-run) | Implemented: an existing OldBlue keeps its engine. Its Codex thread is named `OldBlue`; whether the Codex desktop app shows it is not verified |
| 8 | The Hub check: one crontab block that runs `bellox hub watch --once` every minute. Setup also writes a Cowork plugin file, `cowork/bellox.plugin.zip` in the BellOx home, and prints where it is | [The Hub check](HUB-WATCH.md), [desktop apps](../packages/bellox/README.md#desktop-apps) | Implemented. If the schedule cannot be installed, setup still prints the Hub link, reports the error and exits 1; fix cron, then run `bellox hub watch`. Cowork: you add the file in Cowork and approve it; no documented interface lets BellOx do that for you |
| 9 | Each minute, BellOx reads open comments and checks the README's **Who may trigger agents** list, by default only you | [Who wrote a comment](GOOGLE.md#who-wrote-a-comment) | Implemented: the bound owner matches by Google user ID only while still listed; other collaborators match exact display names, which are not verified identities. The Doc's sharing controls who can comment. Each pass also adds people mentioned with @ on the README tab |
| 10 | You comment on the Projects tab. OldBlue answers, or creates the Project with its manager and its own tab and replies with the tab's link | [Create a Project and its PM](PROJECT-MANAGERS.md) | Implemented: a Project ID registered on this machine with `setup --independent` attaches that manager and its folder; otherwise the manager works in a new private folder in the BellOx home. A comment cannot choose a folder |
| 11 | You comment on the Project's tab, or reply in the Projects thread that created it | [Give work](../hub/template/1-readme.md#give-work) | Implemented |
| 12 | The manager answers, or briefs one read-only worker in its own engine, reviews its result and accepts it explicitly | [Hub comment replies](HUB-WATCH.md) | Implemented: the result returns to the manager in its own engine, Codex or Claude Code. Workers read files; they do not edit them or run commands. A start above the CPU and memory limits is tried again on a later pass. A worker may run up to 30 minutes, separately from the manager's own turns. A result the manager does not accept gets no completion answer or automatic rework; a failure notice is posted when safe |
| 13 | The accepted answer is posted once, in the same thread, marked as an agent's reply | [The Hub check](HUB-WATCH.md#replies-and-recovery) | Implemented: a request that fails gets one notice when safe. Inspect an unconfirmed reply in the original thread before requesting another attempt. Unknown actions are never replayed; recovery holds apply to the affected thread or Project, while unrelated work continues. Ordinary notes tabs are ignored; see [recovery](HUB-WATCH.md#recovery-holds) |
| 14 | OldBlue and each manager keep what they learned. The Hub check copies their memory to Drive; `bellox backup now` does it at once | [MEMORY.md](MEMORY.md), [BACKUP.md](BACKUP.md) | Implemented: each turn starts with that role's memory, and each Hub check pass uploads the queued backups |
| Older Hub | Run `bellox access bind-owner [--json]` explicitly to bind its owner | [Who wrote a comment](GOOGLE.md#who-wrote-a-comment) | Implemented: reuses a saved binding and preserves the README list. Rerunning setup does not retrofit it. An uncertain write stops without retry; keep the private receipt and inspect the README |
| Optional | A manager from the terminal: `bellox setup --independent --project ID --path ABSOLUTE_PATH`, then `bellox pm send --project ID < message.txt`. `bellox pm list` and `bellox oldblue status` show the saved roles | [Project managers from the terminal](../packages/bellox/README.md#project-managers-from-the-terminal) | Implemented: no Google account, Hub or schedule. The manager gets a Hub tab when a Projects comment names its project ID |
| Optional | A worker on another machine: `bellox worker start --via ssh --target ID` | [Workers](../packages/bellox/README.md#workers) | Implemented: both machines opt in through a private `native/remote.json`; OpenSSH uses your existing keys and known hosts |
| Optional | A result that is an HTML page becomes a preview in your Vercel account: `bellox artifact publish` (New (m)) | [ARTIFACTS.md](ARTIFACTS.md) | Built (m), in `main`. Not yet run against a real Vercel account |
