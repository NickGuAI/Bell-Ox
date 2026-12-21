# Memory

OldBlue and the managers of the default path keep their own role memory. It is loaded into each of their turns, `bellox setup` schedules the two memory jobs that build it, and the Hub check backs it up: see [Onboarding](ONBOARDING.md), steps 8 and 14.

OldBlue and each Project's project manager keep a memory between sessions. It is HappyHerd's memory system: the same two Python jobs, the same files and the same loader. Two things change: the owner is a role (OldBlue, or the manager of one Project) instead of a Commander, and the jobs run their agents on the engine OldBlue was set up with, Codex or Claude Code. Back to the [roadmap](../ROADMAP.md) (task point h).

**Status:** built and tested offline. The two jobs, the role folders, the `bellox memory` commands, the role scope at session start and the [schedule](#the-schedule) that `bellox setup` installs are in the package. The scheduled jobs have not yet run on a real machine, with either engine (task point f).

## Project preferences

On a Project tab, start a comment with a direct instruction. BellOx checks the owner and the saved manager, then updates the preference before the manager answers or prepares a worker brief. There is no approval step and no need to wait for the next memory job.

| Owner comment | Effect on this Project |
| --- | --- |
| 以后交稿都附来源。 | The manager gets the instruction to include sources on this turn and later turns. |
| 以后只附原文。 | The original-source preference replaces the previous source instruction. |
| 这次不用。 | Skip the latest preference once. The saved setting resumes on the next request. |
| 恢复上一条约定。 | Undo the last saved change. Replaying the same request cannot undo another change. |

The parser recognizes explicit Chinese and English preferences for sources, format, length, language and visuals. For instance, “From now on, include sources.” and “Always respond in English.” set independent preferences. Use a complete instruction first. Other wording stays in the ordinary conversation. The manager receives the preferences as guidance for its decision and its review. BellOx does not check whether a model actually supplied a good citation.

The private local ledger is separate from the scheduled Markdown layers below. Its key binds the account, Hub, Project and saved manager thread. It stores fixed choices and source receipts. It does not copy the comment text into the ledger. A different Project or a replacement manager cannot load it. Guest posts, archive operations and model output cannot set preferences. Only the task brief goes to the worker. Preferences cannot authorize actions or change access. BellOx does not import a HappyHerd Commander or personal history. The local ledger is outside the existing Markdown backup.

## The three layers

```mermaid
flowchart LR
    T["Each role's own saved session<br/>(its Claude Code or Codex transcripts)"] -->|"every day<br/>bellox memory observe"| L1["L1 observations<br/>0-observations.jsonl"]
    L1 -->|"every week<br/>bellox memory reflect"| L2["L2 working memory<br/>1-working-memory.md"]
    L1 -->|"every week<br/>bellox memory reflect"| L3["L3 long-term memory<br/>2-long-term-memory.md"]
    L2 -->|"session start<br/>up to 64 KiB"| S["Next session of the same role"]
    L3 -->|"session start<br/>up to 64 KiB"| S
```

| Layer | File | Format | What it holds | Written by | Loaded when a session starts |
| --- | --- | --- | --- | --- | --- |
| L1 observations | `0-observations.jsonl` | **JSON lines, not Markdown.** One JSON object per line. | Daily evidence: what was asked, decided, delivered, fixed or left open. | The observer adds lines. The weekly reflector may remove three kinds of lines (below). | No. An agent reads it when it needs to. |
| L2 working memory | `1-working-memory.md` | Markdown | Current state that should shape the next task: limits in force, handoffs, paths, warnings. | The weekly reflector | Yes, up to 64 KiB |
| L3 long-term memory | `2-long-term-memory.md` | Markdown | Lasting decisions with their reasons, methods and domain knowledge, grouped by topic. | The weekly reflector | Yes, up to 64 KiB |

One L1 line:

```json
{"ts":"2026-12-18T15:04:05Z","tier":"medium","text":"What happened and why it matters.","source":"session-observer:codex:2026-12-18","refs":["codex:<session-id>"]}
```

`tier` is `high` (a lasting decision, limit or method), `medium` (project state, a milestone, a trade-off) or `low` (one day's task flow, which the reflector may later expire).

## Where the files are

```text
~/.bellox/commanders/                     (BELLOX_HOME_DIR moves ~/.bellox)
├─ oldblue/                               OldBlue
│  ├─ COMMANDER.md                        role file: name, id, workspace folder
│  └─ agentcontext/memory/
│     ├─ 0-observations.jsonl             L1
│     ├─ 1-working-memory.md              L2
│     └─ 2-long-term-memory.md            L3
└─ <project-id>/                          the project manager of that Project
   ├─ COMMANDER.md                        workspace = the Project's folder
   └─ agentcontext/memory/
      └─ (the same three files)
```

- The internal folder and file names (`commanders/`, `COMMANDER.md`) are kept from HappyHerd so that its observer, reflector and session loader read them as they are.
- `COMMANDER.md` here is a short role file that BellOx writes: the role's name, workspace and duties, and no persona. The role's ID is its folder name. No HappyHerd Commander file is copied.
- The role file starts with the block the loader reads. The `workspace` must be an absolute folder; the observer uses it to tell which sessions belong to the role.

  ```yaml
  ---
  identity_and_scope:
    name: OldBlue
    workspace: /absolute/folder
    role: BellOx super agent
  ---
  ```

- A project manager's memory is kept by Project ID, so it stays when the manager is removed, and the next manager of that Project starts with it.
- All files are ordinary local files. There is no FUSE mount and no dependence on GitHub. Drive backup and restore of these folders is task point i.

## Who sees what

```text
OldBlue session ──────────────► commanders/oldblue/        only
PM session of Project A ──────► commanders/<A>/            only: never <B>, never oldblue/
Worker or reviewer of that PM ► nothing                    starts fresh, with its brief only
```

A session of OldBlue or of a project manager is bound to its role and loads only that role's L2 and L3. A worker or reviewer loads no memory: it starts with `--context fresh` and knows only its brief ([roles](../roles/README.md#elephant-and-goldfish)). Its session still runs in the Project's folder, so the observer can file its evidence under that Project's L1, and what is worth keeping reaches the manager through the handoff.

In HappyHerd a side chat keeps its parent's Commander and so loads that Commander's memory. This is the one behaviour BellOx changes: the daemon starts a side chat made with `--context fresh` without its parent's role, so a worker or reviewer loads no memory. A side chat that inherits the parent's conversation keeps the role.

## What runs when

| When | What runs | Reads | Writes | Limits |
| --- | --- | --- | --- | --- |
| A session of OldBlue or a project manager starts or resumes | The session loader | Its role file, L2 and L3 | Nothing. The context reaches the agent in a temporary file, with each file's path and bytes. | 64 KiB per memory file, cut at a whole character. L1 is not loaded. |
| Every day at 12:30, by the [schedule](#the-schedule) | `bellox memory observe --days 3` runs `memory-observer.py` once for each role with a saved session: one agent on [OldBlue's engine](#the-engine), in a private copy | That role's own saved session: its transcripts, found by file name, from the last three complete days; that role's L1. No other session is opened | New lines at the end of that role's L1, after BellOx checks them | Run by hand: one day by default, at most 14. A day already observed adds nothing, so the scheduled three days catch up a run missed while the machine was off. A role without a saved session is not observed. |
| Every Monday at 16:30, by the [schedule](#the-schedule) | `bellox memory reflect` runs `memory-reflector.py weekly`: one agent per role, then one audit agent, on [OldBlue's engine](#the-engine) | L1, L2, L3 and the guides | L2, L3, and only the allowed L1 removals | At most 3 agents at a time. Each role's change is checked, then published whole or not at all. The audit can send roles back for correction, at most 2 rounds. |
| When asked | `bellox memory list`, `bellox memory show` | The files | Nothing | |

## The schedule

`bellox setup` installs the two jobs right after the [Hub check](HUB-WATCH.md#schedule), as one more block in your user's crontab, under the same rules:

```text
# bellox-native-memory:<the BellOx home, encoded>
SHELL=/bin/sh
HOME="<your home folder>"
30 12 * * *  …  bellox memory observe --days 3   ──► native/memory-observe.log
30 16 * * 1  …  bellox memory reflect            ──► native/memory-reflect.log
<your crontab's earlier HOME and SHELL lines>
# bellox-native-memory:<the BellOx home, encoded>:end
```

- Times are this machine's local time: observe every day at 12:30, reflect every Monday at 16:30. Midday, because cron skips a job while a laptop sleeps. Each observe covers the last three complete days, so one or two missed days are caught up; a day already observed adds nothing.
- Each job starts Node and BellOx by their absolute paths in a clean environment with only `HOME`, `PATH`, `SHELL` and `BELLOX_HOME_DIR`, like the Hub check. So the scheduled jobs find `python3` and the engine through the `PATH` saved at setup; `BELLOX_PYTHON` or an engine path such as `CODEX_BIN` set in your shell does not reach them. To change the `PATH`, run `bellox setup` again from a shell that has it.
- Each run replaces its log in the BellOx home's `native/` folder with the last 64 KiB of its output. The observer's log can quote session text: keep it private. Logs are not backed up.
- A BellOx home has one memory block. Running `bellox setup` again reads it back and changes nothing, or refreshes it in place when Node, BellOx or `PATH` moved. Other crontab entries, the Hub check's block among them, are kept unchanged.
- An edited, incomplete or duplicated block, or an untagged memory job for the same home, stops this step with `scheduler-mismatch` and is left unchanged. Setup still prints the Hub link, reports the error and exits 1; repair the block with `crontab -e`, then run `bellox setup` again.
- Linux and macOS only. On Windows this step stops with `scheduler-platform`, and the jobs refuse to run there.
- `bellox setup --independent` installs no schedule.
- **To stop the memory jobs,** delete the block, from its first line to its `:end` line, with `crontab -e`. The Hub check keeps running. Setup keeps your choice: `native/memory-schedule.json` in the BellOx home records whether it installed the block, so when the block is gone, later setups record "off" and leave it out. To turn the jobs on again, delete that file and run `bellox setup`.

## What the memory jobs need

| Need | Why |
| --- | --- |
| Python 3.9 or later as `python3` on `PATH`, or named by `BELLOX_PYTHON` | The observer and the reflector are HappyHerd's Python scripts, shipped with a Claude Code harness added; their Codex path is unchanged. CI runs them on 3.9 (macOS), 3.10 (Linux) and the newest Python 3. |
| The engine OldBlue was set up with, installed and signed in: Codex (`codex`, or `CODEX_BIN`) or Claude Code (`claude`, or `CLAUDE_BIN`) | Each job's semantic work is done by agents on that engine; see [the engine](#the-engine). If it is not found, the job stops before running anything and names the engine to install. Sign in through the engine itself: the agents get a short list of variables, so a key or token held only in an environment variable does not reach them. |
| For Claude Code on Linux: `bubblewrap` and `socat` (`bwrap` and `socat` on `PATH`) | Claude Code runs the agents' shell in its sandbox and refuses to start without it, so a Claude Code job checks for both first and names what is missing (`sandbox-missing`). macOS needs nothing more. |
| Linux or macOS | The reflector stops its agents through POSIX process groups. On Windows, sessions still load memory, but `bellox memory observe` and `reflect` refuse with this reason before running anything, and exit with an error. |

Loading memory at session start needs none of these.

### The engine

```text
native/oldblue.json  provider: claude ──► the memory agents run on Claude Code
                     provider: codex, none saved, or no OldBlue ──► on Codex
BELLOX_MEMORY_HARNESS=codex|claude, set in your shell, overrides both for a job you run;
the scheduled jobs do not see it
```

| | Codex | Claude Code |
| --- | --- | --- |
| Agent command | `codex exec --ephemeral`, as HappyHerd ships it | `claude --print --no-session-persistence --output-format json` |
| Where it works | the observer: the private copy of one role; a reflector agent: `-C` its staged copy | the observer: the private copy of one role; a reflector agent: its run's folder (staged copy, control files, audit evidence), under the resolved temporary folder |
| What it may read | anything its user can (Codex's sandbox does not limit reading); it is given only the copies | BellOx requests a working-folder read limit. Enforcement by the installed Claude Code version has not been confirmed. |
| What it may write | Codex's `workspace-write` sandbox: the working folder, not `/tmp` | BellOx requests a working-folder write limit and uses sandboxed shell commands. |
| Network for the shell | off | off: the sandbox allows no host, and no command may leave it |
| Settings, hooks, tool servers | user configuration and rules ignored (reflector) | user, project and local settings, hooks, slash commands and MCP servers off |
| Environment (reflector) | a short allowlist with Codex's sign-in location | the same allowlist with Claude Code's configuration location; the observer's agent gets it too |
| Model, effort | Codex's own default for your account; none is forced | Claude Code's own default for your account; none is forced |
| `bellox memory reflect --model M` | passed to every agent as is | passed to every agent as is |
| The answer | the reflector's report, read from a capped file | the reflector's report, read from Claude Code's capped JSON result |
| Leftover processes | any process left in the agent's group fails that run | the same, after two seconds for sandbox helpers that are already exiting |

Everything around the agents is the same for both: the staging copy, the checks, publishing whole or not at all, at most three agents at a time, and command output with no memory text. No session is saved, so the next observer pass does not observe the memory agents. Both engines were tested with stand-in programs; a real run of either is still to come.

Known behaviour kept as it is: the observer counts days in New York time (`America/New_York`).

### The observer

```text
native/oldblue.json, native/pm-*.json ──► each role's saved session (engine, session ID)
   │  no saved session ──► role not observed
   ▼
find that session's transcripts by file name     Claude Code: projects/<folder>/<session ID>.jsonl
   (nothing is opened yet; other sessions never)  Codex: sessions/YYYY/MM/DD/rollout-…-<thread ID>.jsonl
   ▼
private copy: those transcripts + the role's file + its L1 ──► observer agent works there
   ▼
BellOx checks: L1 only grew; each new line is one observation of that session
   ├─ yes, and live L1 unchanged meanwhile ──► append the new lines to the role's L1
   └─ otherwise ──► L1 unchanged, run reported as failed
```

- One run per role, one role at a time. A role is OldBlue or a native project manager with a saved session; anything else is not observed. Files of that session last changed before the window are left out.
- BellOx copies only the active role’s session into the observer’s working folder. Codex can read other files it can name. BellOx asks Claude Code to restrict reads to the working folder, but this has not been confirmed on a live installation. Run the observer only under an account whose file access you trust.
- New lines must be exactly one observation each, with the fields below, `source` `session-observer:<engine>:<date>` and `refs` naming that session. A pair already in L1 is dropped, so a rerun adds nothing.
- The agent adds lines only. It never edits, merges, reorders or deletes a line, and leaves out sub-agents, tool output, status polling, secrets and credentials, and never copies a transcript. If the session contains only automation instructions or status polls, the observer may produce no observations.

### The reflector

```text
live files ──copy──► staging ──agent edits the copy──► checks ──all pass──► replace live files together
                                                          │                       │ any failure
                                                          └── any check fails ────┴──► live files unchanged
```

- It gets the roster of roles from `bellox commander list --json`, a hidden command that lists the role folders.
- Checks before publishing: the agent's report has the exact expected shape, the file hashes match, only that role's memory files changed, no secret is present, and every L1 change is one of the three allowed kinds.
- Allowed L1 changes: merge medium lines on the same topic, remove a line already kept in a rule file of the role or a shared rule file, remove an expired low line. Every other line stays byte for byte.
- Publishing replaces the files one after another. If it fails or the run is stopped part-way, every file goes back to its earlier content, and a failed rollback is reported.
- Ideas that belong to every role or to a project guide go into the report only. The reflector never writes rules, guides or another role's memory.
- Agents run with a minimal environment, without the engine's user rules, settings and tool servers ([the engine](#the-engine)). The command prints only counts, states and IDs, never memory text.

## Commands

| Command | What it does |
| --- | --- |
| `bellox memory list [--json]` | The memory of OldBlue and of each Project's manager, with the size of each file. |
| `bellox memory show <oldblue\|project-id> [--json]` | One role's L2 and L3, with the file paths. |
| `bellox memory observe [DATE \| --since DATE --until DATE \| --days N]` | Run the observer now: one day by default, at most 14. `--days N` covers the last N complete days, as the schedule does with 3. |
| `bellox memory reflect [--max-concurrency 1..3] [--model MODEL] [--no-timeout]` | Run the reflector now, for every role. |

## Where the code comes from

All from HappyHerd at commit [`dc23a56`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206), under the same MIT licence.

| In BellOx | From HappyHerd | Change |
| --- | --- | --- |
| `packages/bellox/memory/memory-observer.py` and its tests | `server/scripts/` | A Claude Code harness, `--harness claude`; the Codex command is unchanged |
| `packages/bellox/memory/commander-memory-cleanup/` (skill text, reflector, tests) | `.dev/skills/commander-memory-cleanup/` | One line of the skill text, so that its own contract test passes. A Claude Code harness, `--harness claude`, sharing one process runner with Codex; the Codex command and every check are unchanged |
| `packages/bellox/memory/systemops-preserve-ai-state/scripts/secret_patterns.py` | none; the reflector loads its patterns from this path | New, written from public token formats |
| The session loader | `server/packages/happyherd-cli/src/agentContext/commanderContext.ts`, imported with the runtime | None |
| The side-chat line in `packages/bellox/src/daemon/run.ts` | `server/packages/happyherd-cli/src/daemon/run.ts`, imported with the runtime | One line: a side chat made with `--context fresh` gets no role |
| `packages/bellox/src/commands/memory.ts` (`bellox memory`) and `packages/bellox/src/memory/` (role folders, job runner) | none | New |
