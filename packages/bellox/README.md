# BellOx

```text
bellox               → the same as bellox setup
bellox setup         → Google sign-in, BellOx Drive folder, your Hub, OldBlue, a one-minute Hub check
bellox hub watch     → install that check if it is missing, or run one pass now with --once
bellox pm send       → send a message on stdin to a project manager's saved session
bellox worker        → start a worker for a PM, give its result to that PM, accept it
bellox cowork serve  → the local connector that Claude Cowork starts once you approve it
bellox --help        → every command
```

BellOx is the open-source edition of OldBlue and HH Hub. It runs OldBlue, one
project manager (PM) per Project and short-lived workers as sessions of the
Codex or Claude Code command line tool on your machine. You give them work in comments on a Google Doc, your Hub. BellOx needs
no BellOx account, server, daemon, private source Doc or HappyHerd runtime.

[Developer preview v0.0.0-next.1](https://github.com/NickGuAI/Bell-Ox/releases/tag/v0.0.0-next.1) is available on GitHub. This guide describes source candidate `0.0.0-next.2`, which is not yet published. Changes made after the preview are available from a [source build](https://github.com/NickGuAI/Bell-Ox#install).

Use Node.js 24 (recommended). Linux requires Node.js 20.8 or later; macOS
supports Node.js 20 or later. You need cron for the Hub check, and Codex or
Claude Code installed and signed in. Windows is not supported. Setup uses
Codex when it is installed, otherwise Claude Code; `--provider claude` picks
Claude Code for OldBlue and the PMs even when Codex is installed. Workers
started from Hub comments use their PM's engine.

## First run

For the published preview, install the release asset. If you already installed a source build, skip the install line.

```sh
npm install --global --foreground-scripts https://github.com/NickGuAI/Bell-Ox/releases/download/v0.0.0-next.1/bellox-0.0.0-next.1.tgz
bellox setup
```

```text
bellox setup
 ├─ Google's Workspace CLI   installed if missing; its browser sign-in runs here, or yours is reused
 ├─ Google Drive             the BellOx folder and your Hub, using the bundled template
 ├─ OldBlue                  one persistent session: Codex; Claude Code if Codex is missing or with --provider claude
 ├─ Cowork                   a plugin file, cowork/bellox.plugin.zip, for you to add and approve
 └─ crontab                  one block that runs bellox hub watch --once every minute,
                             and one for the memory jobs: observe daily, reflect weekly
```

Setup prints your Hub's link. Comment on its Projects tab to give OldBlue work.
The [Hub template](../../hub/README.md) owns the page layout. New Project pages
are children of Projects; existing Hubs keep their layout. The PM Doc field
is retained in the page template; setup does not create a separate PM Doc.

For a new Hub, setup posts one `BellOx-agent:` comment on README and binds your
Google user ID from the signed-in write response in a private receipt. For an
older Hub, run `bellox access bind-owner [--json]` explicitly; rerunning setup
does not retrofit it. A saved binding is reused. An uncertain write stops
without retry: keep the receipt and inspect the README before recovery.

- Running setup again reuses everything it made. It never switches the saved Google account.
- `--account EMAIL` pins the Google account.
- `--credentials FILE` gives Google's CLI an OAuth client file, if it asks for one.
- `--provider codex|claude` sets the engine of a new OldBlue. Without it, a new OldBlue uses Codex when `codex` is on your PATH, otherwise Claude Code (`claude`); with neither, setup stops before any Google step. An existing OldBlue keeps its engine, and setup refuses another one.
- `--json` prints one JSON result.

The package contains no server and runs no install script, so the install
prepares nothing. `--foreground-scripts` keeps any install output in your
terminal. See [npm's foreground-scripts setting](https://docs.npmjs.com/cli/v11/using-npm/config/#foreground-scripts).

## Hub comments

```text
comment on Projects      → OldBlue → an answer, or a new Project with its PM and its own tab
comment on a Project tab → its PM  → an answer, or one read-only worker → PM review → accept
                                     → one reply in the same thread
```

- The README's **Who may trigger agents** list controls access; by default that is only you. Your bound Google user ID matches while you remain listed, even if the comment's display name differs. Other collaborators match exact display names, including case, after trimming surrounding spaces; those names are not verified identities. A different Google user ID cannot impersonate the bound owner's name. Agents' replies, including the setup comment, never trigger work.
- Each pass checks the list, the thread and the route again before every step.
- Each pass also adds people mentioned with @ on the README tab to the list, and uploads memory backups that are waiting in the queue.
- An action with an unknown outcome is kept for you to inspect and is never repeated automatically. For an unconfirmed reply, inspect the original thread before requesting a new attempt.
- Recovery holds apply to the affected thread or Project; unrelated work continues. Ordinary notes and unassigned tabs are ignored. Restore missing routes from trusted local backups; do not recreate an old PM.
- Native locks recover only when BellOx can prove the previous owner is gone. Never delete a live or uncertain lock or clear pending records to force a retry. Linux uses an abstract UNIX socket guard; macOS uses a fixed local TCP guard.
- `bellox hub watch --once` runs one pass now. `bellox hub watch` installs the schedule if it is missing.
- To stop the schedule, delete its block, from `# bellox-native-watch:` to the matching `:end` line, with `crontab -e`.
- The memory jobs have their own block, from `# bellox-native-memory:` to its `:end` line; delete it the same way to stop them, and setup leaves them off after that. They read only OldBlue's and each PM's own saved sessions. [MEMORY.md](https://github.com/NickGuAI/Bell-Ox/blob/main/docs/MEMORY.md#the-schedule) gives the times, logs and how to turn them on again.

[HUB-WATCH.md](https://github.com/NickGuAI/Bell-Ox/blob/main/docs/HUB-WATCH.md)
covers routing, the state files and recovery.

## Project managers from the terminal

```sh
bellox setup --independent --project example --path /absolute/workspace
bellox pm send --project example --json < message.txt
```

- `--independent` creates or reuses OldBlue and, with `--project`, that Project's PM in the given folder. It uses no Google account and makes no Hub or schedule. This PM gets a Hub tab when a Projects comment names its project ID.
- A new PM uses OldBlue's engine unless you pass `--provider`.
- `pm send` reads up to 1 MiB from stdin and resumes the PM's saved session.
- A command on a session that is busy returns `busy`. Retry after the running command finishes.
- `bellox pm list`, `bellox pm show example`, `bellox oldblue status` and `bellox oldblue show` read the saved records only. They start no provider and read no conversation.
- Records stay under `BELLOX_HOME_DIR`, by default `~/.bellox`. BellOx never reads or changes `~/.happyherd`.

## Workers

```text
         ┌→ --via codex | --via claude     a new Codex or Claude Code session: read-only, one run ─┐
PM start ┼→ --via happyherd --provider X   a session in your installed HappyHerd                  ├→ result → same PM → accept
         └→ --via ssh --target ID          an opted-in agent on another machine ──────────────────┘
```

```sh
bellox worker start  --via codex --project example --task task-001 --json < brief.txt
bellox worker result --via codex --project example --task task-001 --json
bellox worker accept --via codex --project example --task task-001 --json
```

- `start` reads a brief of up to 64 KiB from stdin. The worker uses the PM's saved folder.
- A start is refused while CPU or memory is above the limits in the BellOx home's `settings.json`.
- `result` gives the worker's saved result to the same PM, in that PM's own engine, and prints the PM's answer. If the PM is busy, retry.
- `accept` is your explicit approval, given after `result`.
- Use the same task ID and route for all three commands and for every retry. No route falls back to another.

| Route | What runs | Notes |
| --- | --- | --- |
| `--via codex` | A new Codex session, read-only, for one run | Takes no `--provider`. The JSON `sessionId` is the Codex thread ID. |
| `--via claude` | A new Claude Code session, read-only, for one run | Takes no `--provider`. A task cannot switch to another route. |
| `--via happyherd --provider ENGINE` | A session of your installed HappyHerd | `--provider` on `start` only. `accept` archives that session. The session must be allowed to write its result under the BellOx home. Archiving needs HappyHerd's account control. |
| `--via ssh --target ID` | One run of an existing Codex or Claude Code agent on another machine that opted in | Both machines name each other in a private `native/remote.json`, with the same agent and engine (`provider`: `codex` or `claude`). The other machine refuses before anything runs when its entry is missing or names a different engine; no engine stands in for the other. OpenSSH uses your existing keys and known hosts. A comment or brief cannot choose a machine or an engine. |

`bellox worker --help` shows the `native/remote.json` format.

## Desktop apps

- **Codex.** BellOx names the Codex threads `OldBlue` and `PM: <project>` through Codex's app server. Setup's JSON result shows whether Codex's default history listed OldBlue's thread. Whether the Codex desktop app shows these threads is not verified.
- **Claude Cowork.** No documented way exists to add or approve a Cowork plugin unattended. Setup writes the plugin file, `cowork/bellox.plugin.zip` in the BellOx home, and prints its location. Add that file in Cowork and approve it yourself. Cowork then starts `bellox cowork serve`, which lists the PMs and sends a message to OldBlue or a PM on this machine only when you confirm it. It never creates a session.
- **Claude Code** is the separate engine that `--provider claude` selects; it is not Cowork.

## HappyHerd

BellOx carries no HappyHerd runtime: no sync server, daemon, tracked sessions,
sign-in, machines or schedules. `bellox worker --via happyherd` runs a HappyHerd
that you installed separately, and nothing else uses it.
[PROVENANCE.md](https://github.com/NickGuAI/Bell-Ox/blob/main/docs/PROVENANCE.md)
says what was imported from HappyHerd, what was removed and how to verify it.
