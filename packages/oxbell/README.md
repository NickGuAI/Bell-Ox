# OxBell

```text
oxbell               → the same as oxbell setup
oxbell setup         → Google sign-in, OxBell Drive folder, your Hub, OldBlue, a one-minute Hub check
oxbell hub watch     → install that check if it is missing, or run one pass now with --once
oxbell pm send       → send a message on stdin to a project manager's saved session
oxbell worker        → start a worker for a PM, give its result to that PM, accept it
oxbell cowork serve  → the local connector that Claude Cowork starts once you approve it
oxbell --help        → every command
```

OxBell is the open-source edition of OldBlue and HH Hub. It runs OldBlue, one
project manager (PM) per Project and short-lived workers as sessions of the
Codex or Claude Code command line tool on your machine. You give them work in comments on a Google Doc, your Hub. OxBell needs
no OxBell account, server, daemon, private source Doc or HappyHerd runtime.

OxBell [v0.0.1](https://github.com/NickGuAI/OxBell/releases/tag/v0.0.1) ships the shared Hub template. You can also copy the blank Hub from the [earlier preview's release notes](https://github.com/NickGuAI/OxBell/releases/tag/v0.0.0-next.2).

Use Node.js 24 (recommended). Linux requires Node.js 20.8 or later; macOS
supports Node.js 20 or later. You need cron for the Hub check. Interactive setup
guides engine installation and sign-in. Windows is not supported. Setup uses
Codex when it is installed, otherwise Claude Code; `--provider claude` picks
Claude Code for OldBlue and the PMs even when Codex is installed. PMs choose worker engines from installed native capabilities; existing access limits stay unchanged.

## First run

Install v0.0.1 from GitHub Releases. If you have already installed this version, go straight to setup.

```sh
npm install --global --foreground-scripts https://github.com/NickGuAI/OxBell/releases/download/v0.0.1/oxbell-0.0.1.tgz && oxbell setup
```

```text
oxbell setup
 ├─ Coding engine            select an engine, install if needed and complete sign-in
 ├─ Google's Workspace CLI   installed if missing; its browser sign-in runs here, or yours is reused
 ├─ Google Drive             the OxBell folder and your Hub, using the bundled template
 ├─ OldBlue                  one persistent session: Codex; Claude Code if Codex is missing or with --provider claude
 ├─ Cowork                   a plugin file, cowork/oxbell.plugin.zip, for you to add and approve
 ├─ crontab                  one-minute Hub checks, daily observation and weekly memory maintenance
 └─ Private GitHub archive   configure with consent, choose whether to upload memory, or skip
```

Setup prints your Hub's link. Comment on its Projects tab to give OldBlue work.
The [Hub template](../../hub/README.md) owns the page layout. New Project pages
are children of Projects; existing Hubs keep their layout. Each managed Project gets one verified private PM Doc linked from its page. Progress stays on the Project page. The PM reads its private Doc for short action notices. [Native worker file changes](../../docs/HUB-WATCH.md#authorizing-file-changes) require a local project grant and exact file paths.

For a new Hub, setup posts one `OxBell-agent:` comment on README and binds your
Google user ID from the signed-in write response in a private receipt. For an
older Hub, run `oxbell access bind-owner [--json]` explicitly; rerunning setup
does not retrofit it. A saved binding is reused. An uncertain write stops
without retry: keep the receipt and inspect the README before recovery.

- Running setup again reuses everything it made. It never switches the saved Google account.
- `--account EMAIL` pins the Google account.
- `--credentials FILE` gives Google's CLI an OAuth client file, if it asks for one.
- `--provider codex|claude` sets the engine of a new OldBlue. Without it, a new OldBlue uses Codex when `codex` is on your PATH, otherwise Claude Code (`claude`); with neither, setup stops before any Google step. An existing OldBlue keeps its engine, and setup refuses another one.
- `--json` prints one JSON result.

The package has no install script. Run `oxbell setup` to create your workspace.

## Hub comments

```text
comment on Projects      → OldBlue → an answer, or a new Project with its PM and its own tab
comment on a Project tab → its PM  → an answer, or scoped tasks → review ↔ correction → PM acceptance
                                     → one reply in the same thread
```

- The authenticated Hub owner remains enabled; guests need native chips on a unique owner-bearing grant line and verified Google profile identity. Labels and pasted emails grant no authority. See [author rules](https://github.com/NickGuAI/OxBell/blob/main/docs/HUB-WATCH.md#who-triggers-work).
- Each pass checks the list, the thread and the route again before every step.
- Each pass refreshes access without editing it, and uploads queued memory backups.
- An action with an unknown outcome is kept for you to inspect and is never repeated automatically. For an unconfirmed reply, inspect the original thread before requesting a new attempt.
- Recovery holds apply to the affected thread or Project; unrelated work continues. Ordinary notes and unassigned tabs are ignored. Restore missing routes from trusted local backups; do not recreate an old PM.
- Native locks recover only when OxBell can prove the previous owner is gone. Never delete a live or uncertain lock or clear pending records to force a retry. Linux uses an abstract UNIX socket guard; macOS uses a fixed local TCP guard.
- `oxbell hub watch --once` runs one pass now. `oxbell hub watch` installs the schedule if it is missing.
- To stop the schedule, delete its block, from `# oxbell-native-watch:` to the matching `:end` line, with `crontab -e`.
- The memory jobs have their own block, from `# oxbell-native-memory:` to its `:end` line; delete it the same way to stop them, and setup leaves them off after that. They read only OldBlue's and each PM's own saved sessions. [MEMORY.md](https://github.com/NickGuAI/OxBell/blob/main/docs/MEMORY.md#the-schedule) gives the times, logs and how to turn them on again.

[HUB-WATCH.md](https://github.com/NickGuAI/OxBell/blob/main/docs/HUB-WATCH.md)
covers routing, the state files and recovery.

## Project managers from the terminal

```sh
oxbell setup --independent --project example --path /absolute/workspace
oxbell pm send --project example --json < message.txt
```

- `--independent` creates or reuses OldBlue and, with `--project`, that Project's PM in the given folder. It uses no Google account and makes no Hub or schedule. This PM gets a Hub tab when a Projects comment names its project ID.
- A new PM uses OldBlue's engine unless you pass `--provider`.
- `pm send` reads up to 1 MiB from stdin and resumes the PM's saved session.
- A command on a session that is busy returns `busy`. Retry after the running command finishes.
- `oxbell pm list`, `oxbell pm show example`, `oxbell oldblue status` and `oxbell oldblue show` read the saved records only. They start no provider and read no conversation.
- Records stay under `OXBELL_HOME_DIR`, by default `~/.oxbell`. OxBell never reads or changes `~/.happyherd`.

## Workers

```text
         ┌→ --via codex | --via claude     a new Codex or Claude Code session: read-only task ─┐
PM start ┼→ --via happyherd --provider X   a session in your installed HappyHerd                  ├→ result → same PM → accept
         └→ --via ssh --target ID          an opted-in agent on another machine ──────────────────┘
```

```sh
oxbell worker start  --via codex --project example --task task-001 --json < brief.txt
oxbell worker result --via codex --project example --task task-001 --json
oxbell worker accept --via codex --project example --task task-001 --json
```

- `start` reads a brief of up to 64 KiB from stdin. The worker uses the PM's saved folder.
- A start is refused while CPU or memory is above the limits in the OxBell home's `settings.json`.
- `result` gives the worker's saved result to the same PM, in that PM's own engine, and prints the PM's answer. If the PM is busy, retry.
- `accept` is your explicit approval, given after `result`. The Hub workflow can resume the original native worker with concrete corrections before acceptance; it does not create a replacement task or rerun accepted work. Disjoint tasks may run in parallel, and substantive work uses independent review.
- Use the same task ID and route for all three commands and for every retry. No route falls back to another.

| Route | What runs | Notes |
| --- | --- | --- |
| `--via codex` | A new Codex session, read-only task | Takes no `--provider`. The JSON `sessionId` is the Codex thread ID. |
| `--via claude` | A new Claude Code session, read-only task | Takes no `--provider`. A task cannot switch to another route. |
| `--via happyherd --provider ENGINE` | A session of your installed HappyHerd | `--provider` on `start` only. `accept` archives that session. The session must be allowed to write its result under the OxBell home. Archiving needs HappyHerd's account control. |
| `--via ssh --target ID` | One run of an existing Codex or Claude Code agent on another machine that opted in | Both machines name each other in a private `native/remote.json`, with the same agent and engine (`provider`: `codex` or `claude`). The other machine refuses before anything runs when its entry is missing or names a different engine; no engine stands in for the other. OpenSSH uses your existing keys and known hosts. A comment or brief cannot choose a machine or an engine. |

`oxbell worker --help` shows the `native/remote.json` format.

## Desktop apps

- **Codex.** OxBell names the Codex threads `OldBlue` and `PM: <project>` through Codex's app server. Setup's JSON result shows whether Codex's default history listed OldBlue's thread. Whether the Codex desktop app shows these threads is not verified.
- **Claude Cowork.** No documented way exists to add or approve a Cowork plugin unattended. Setup writes the plugin file, `cowork/oxbell.plugin.zip` in the OxBell home, and prints its location. Add that file in Cowork and approve it yourself. Cowork then starts `oxbell cowork serve`, which lists the PMs and sends a message to OldBlue or a PM on this machine only when you confirm it. It never creates a session.
- **Claude Code** is the separate engine that `--provider claude` selects; it is not Cowork.

## HappyHerd

OxBell carries no HappyHerd runtime: no sync server, daemon, tracked sessions,
sign-in, machines or schedules. `oxbell worker --via happyherd` runs a HappyHerd
that you installed separately, and nothing else uses it.
[PROVENANCE.md](https://github.com/NickGuAI/OxBell/blob/main/docs/PROVENANCE.md)
says what was imported from HappyHerd, what was removed and how to verify it.
