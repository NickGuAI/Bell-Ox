# Onboarding: from install to your first reply

The path of a new user, from installing BellOx to the first reply that a comment in a Google Doc brings back. Each step links the document that owns it and gives its state. Back to the [README](../README.md).

**You cannot follow this path yet: there is no release (step 1), and no step has been tested.** The tests are written and have not run. Task point (k) of the [roadmap](../ROADMAP.md#task-points), the clean-machine run, has to pass the whole path before a release.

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

**Implemented, untested** means the code exists and its tests are written but have not run; they wait until the whole scope is implemented. **Not built** names the [task point](../ROADMAP.md#task-points) that builds it.

| # | Step | Owner | State |
| --- | --- | --- | --- |
| 1 | Install Node.js 20 or later, then BellOx: `npm install --global bellox --foreground-scripts` | [Status](../README.md#status) | Not built (k): there is no release. The package contains no server; its install only unpacks the bundled tools |
| 2 | Install Codex and sign in to it. To run OldBlue and the managers in Claude Code instead, install Claude Code too and sign in | [BellOx package README](../packages/bellox/README.md) | Implemented, untested: BellOx starts the installed tool with your sign-in and edits no profile. Workers started from comments use their manager's engine |
| 3 | On Linux or macOS, have cron running for your user | [The Hub check](HUB-WATCH.md#schedule) | Implemented, untested: Windows is not supported; there, setup stops at the Hub check (step 8) |
| 4 | Run `bellox setup`, or bare `bellox`. It does steps 5 to 8. Options: `--account EMAIL`, `--provider codex\|claude`, `--credentials FILE`, `--json` | [Setup](COMMANDS.md#setup-and-integrations) | Implemented, untested: running it again reuses everything it made, keeps a saved OldBlue untouched and refreshes only its own crontab block |
| 5 | Google: setup installs Google's Workspace CLI if it is missing and runs its browser sign-in in this terminal, or reuses your sign-in | [GOOGLE.md](GOOGLE.md#how-you-sign-in) | Implemented, untested: a saved account is never switched; another signed-in account stops setup |
| 6 | Drive: the BellOx folder, and your Hub in it with the tabs README, Projects and Global Rules | [The copy step](../hub/README.md#the-copy-step) | Implemented, untested: a saved folder or Hub that is missing, trashed or unfinished stops setup and is never replaced |
| 7 | OldBlue: one persistent session in Codex, or in Claude Code with `--provider claude`, with its own memory | [OldBlue](../roles/oldblue.md) | Implemented, untested: an existing OldBlue keeps its engine. Its Codex thread is named `OldBlue`; whether the Codex desktop app shows it is not verified |
| 8 | The Hub check: one crontab block that runs `bellox hub watch --once` every minute. Setup also writes a Cowork plugin file, `cowork/bellox.plugin.zip` in the BellOx home, and prints where it is | [The Hub check](HUB-WATCH.md), [desktop apps](../packages/bellox/README.md#desktop-apps) | Implemented, untested. If the schedule cannot be installed, setup still prints the Hub link, reports the error and exits 1; fix cron, then run `bellox hub watch`. Cowork: you add the file in Cowork and approve it; no documented interface lets BellOx do that for you |
| 9 | Each minute, BellOx reads the open comments and passes on only those by names in the README's **Who may trigger agents** list, by default only you | [Who may trigger agents](../hub/template/1-readme.md#who-may-trigger-agents) | Implemented, untested: display names are not verified identities; the Doc's sharing controls who can comment. Each pass also adds people mentioned with @ on the README tab |
| 10 | You comment on the Projects tab. OldBlue answers, or creates the Project with its manager and its own tab and replies with the tab's link | [Create a Project and its PM](../roles/oldblue.md#create-a-project-and-its-pm) | Implemented, untested: a Project ID registered on this machine with `setup --independent` attaches that manager and its folder; otherwise the manager works in a new private folder in the BellOx home. A comment cannot choose a folder |
| 11 | You comment on the Project's tab, or reply in the Projects thread that created it | [Give work](../hub/template/1-readme.md#give-work) | Implemented, untested |
| 12 | The manager answers, or briefs one read-only worker in its own engine, reviews its result and accepts it explicitly | [One job, from comment to accepted result](../roles/project-manager.md#one-job-from-comment-to-accepted-result) | Implemented, untested: the result returns to the manager in its own engine, Codex or Claude Code. Workers read files; they do not edit them or run commands. A start above the CPU and memory limits is tried again on a later pass. A worker may run up to 30 minutes, separately from the manager's own turns. A result the manager does not accept gets no reply and no automatic rework |
| 13 | The accepted answer is posted once, in the same thread, marked as an agent's reply | [The Hub check](HUB-WATCH.md#replies-and-recovery) | Implemented, untested: a request that fails gets one notice in its thread, and a new reply there asks for another attempt; an action whose outcome is unknown is never repeated |
| 14 | OldBlue and each manager keep what they learned. The Hub check copies their memory to Drive; `bellox backup now` does it at once | [MEMORY.md](MEMORY.md), [BACKUP.md](BACKUP.md) | Implemented, untested: each turn starts with that role's memory, and each Hub check pass uploads the queued backups |
| Optional | A manager from the terminal: `bellox setup --independent --project ID --path ABSOLUTE_PATH`, then `bellox pm send --project ID < message.txt`. `bellox pm list` and `bellox oldblue status` show the saved roles | [Project managers from the terminal](../packages/bellox/README.md#project-managers-from-the-terminal) | Implemented, untested: no Google account, Hub or schedule. The manager gets a Hub tab when a Projects comment names its project ID |
| Optional | A worker on another machine: `bellox worker start --via ssh --target ID` | [Workers](../packages/bellox/README.md#workers) | Implemented, untested: both machines opt in through a private `native/remote.json`; OpenSSH uses your existing keys and known hosts |
| Optional | A result that is an HTML page becomes a preview in your Vercel account: `bellox artifact publish` (New (m)) | [ARTIFACTS.md](ARTIFACTS.md) | Built (m), in `main`. Not yet run against a real Vercel account |
