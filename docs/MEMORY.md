# Memory

OldBlue and the managers of the default path keep their own role memory. It is loaded into each of their turns, `bellox setup` schedules the two memory jobs that build it, and the Hub check backs it up: see [Onboarding](ONBOARDING.md), steps 8 and 14.

OldBlue and each Project's project manager keep a memory between sessions. The files and observer follow HappyHerd's layout. A seat is OldBlue or the manager of one Project. Reflection starts one agent on OldBlue's engine, Codex or Claude Code, to follow the cleanup and distillation skills for every seat. Back to the [roadmap](../ROADMAP.md) (task point h).

**Status:** built and tested offline. The two jobs, the role folders, the `bellox memory` commands, the role scope at session start and the [schedule](#the-schedule) that `bellox setup` installs are in the package. The scheduled jobs have not yet run on a real machine, with either engine (task point f).

## What loads on each turn

| Data | How the manager uses it |
|---|---|
| L1 observations | Look up the original evidence on demand. |
| L2 working memory | Load current project rules and topic pointers. |
| L3 long-term memory | Load durable lessons and the conditions where they apply. |
| Private topic pages | Read the relevant, verified page copy for the manager's authorized label. See [private archive](UWA.md). |
| Delivery state | Use the local project record. Delivery receipts are stored separately in `native/outcomes/`. |

After a confirmed reply, BellOx records the outcome once. A retry can finish a
pending receipt without dispatching another worker or sending another reply.
These machine-local flags track completion, worker use and project creation.
A restore on a different machine uses the original Hub reply and its marker
to reconcile the delivery. The local receipts stay on the original machine.

When a manager has a complete, recognizable activity block from an earlier
installation, BellOx first saves its exact bytes in a private local record
under `native/retired-activity/<roleId>.md`. It moves the block out of L2 only
when the preserved bytes match. A damaged block, an ambiguous entry or a
conflicting destination stays in place. The record remains local and outside
the topic archive. Other user notes stay intact.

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

Optional detail storage: `L2/L3 → labelled UWA topic pages → local page indexes`.
With the owner's separate archive memory opt-in, `bellox memory archive <oldblue|project-id>`
uses one agent session to group exact procedures, settings, numbers and edge
cases into topic pages. Important information and repeated rules, patterns and
principles stay local. Each removed line must have a verified page readback and
a mapping entry; uncertain writes keep the source text. Labels are `pm/<project>`
and `global`. Old activity blocks, including damaged or edited blocks, stay local
and are excluded from archive and cleanup agent input. See [configuration, safety gates and reading pages](UWA.md#memory-topic-pages-and-labels).

Open an index's page with `bellox archive show <page-number>`. Search within a
Project with `bellox archive search --label pm/<project> "terms"`, or use
`--label global` for shared knowledge. The index alone does not contain the detail.

```mermaid
flowchart LR
    T["Each role's own saved session<br/>(its Claude Code or Codex transcripts)"] -->|"every day<br/>bellox memory observe"| L1["L1 observations<br/>0-observations.jsonl"]
    L1 -->|"weekly cleanup<br/>verified seat rules"| L2["L2 working memory<br/>1-working-memory.md"]
    L1 -->|"weekly cleanup<br/>verified seat rules"| L3["L3 long-term memory<br/>2-long-term-memory.md"]
    L2 -->|"repeated rules"| C["OldBlue RULE_CANDIDATES.md<br/>待批阅"]
    L3 -->|"repeated rules"| C
    C -->|"owner approves on Hub"| G["Hub Global Rules"]
    L2 -->|"session start<br/>up to 64 KiB"| S["Next session of the same role"]
    L3 -->|"session start<br/>up to 64 KiB"| S
```

| Layer | File | Format | What it holds | Written by | Loaded when a session starts |
| --- | --- | --- | --- | --- | --- |
| L1 observations | `0-observations.jsonl` | **JSON lines, not Markdown.** One JSON object per line. | Daily evidence: what was asked, decided, delivered, fixed or left open. | The observer adds lines. Cleanup may remove low-tier records older than 90 days, or records already merged into a rule. | No. An agent reads it when it needs to. |
| L2 working memory | `1-working-memory.md` | Markdown | Rules for current Projects, and valuable details awaiting archive. | The weekly cleanup agent | Yes, up to 64 KiB |
| L3 long-term memory | `2-long-term-memory.md` | Markdown | The seat's general rules, valuable details and retained UWA indexes. | The weekly cleanup agent | Yes, up to 64 KiB |

One L1 line:

```json
{"ts":"2026-12-18T15:04:05Z","tier":"medium","text":"What happened and why it matters.","source":"session-observer:codex:2026-12-18","refs":["codex:<session-id>"]}
```

`tier` is `high` (a lasting decision, limit or method), `medium` (project state, a milestone, a trade-off) or `low` (one day's task flow, which cleanup may later expire).

## Where the files are

```text
~/.bellox/commanders/                     (BELLOX_HOME_DIR moves ~/.bellox)
├─ oldblue/                               OldBlue
│  ├─ COMMANDER.md                        role file: name, id, workspace folder
│  └─ agentcontext/memory/
│     ├─ 0-observations.jsonl             L1
│     ├─ 1-working-memory.md              L2
│     ├─ 2-long-term-memory.md            L3
│     └─ RULE_CANDIDATES.md               Hub rule candidates, section 待批阅
└─ <project-id>/                          the project manager of that Project
   ├─ COMMANDER.md                        workspace = the Project's folder
   └─ agentcontext/memory/
      └─ (the same three files)
```

- The internal folder and file names (`commanders/`, `COMMANDER.md`) are kept from HappyHerd so that its observer and BellOx's memory loader can keep reading them.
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

A session of OldBlue or of a project manager is bound to its role and loads only that role's L2 and L3. A worker or reviewer loads no memory: it starts blank and knows only its brief ([roles](../roles/README.md)). Its session still runs in the Project's folder, so the observer can file its evidence under that Project's L1, and what is worth keeping reaches the manager through the handoff.

In HappyHerd a side chat kept its parent's Commander and so loaded that Commander's memory. BellOx's native workers have no role, so a worker or reviewer loads no memory.

## What runs when

| When | What runs | Reads | Writes | Limits |
| --- | --- | --- | --- | --- |
| A session of OldBlue or a project manager starts or resumes | BellOx's native session runner (`src/native/roleMemory.ts`) | Its L2 and L3 | Nothing. The memory goes into that turn's input as background notes, never as instructions. | 64 KiB per memory file. L1 is not loaded. |
| Every day at 12:30, by the [schedule](#the-schedule) | `bellox memory observe --days 3` runs `memory-observer.py` once for each role with a saved session: one agent on [OldBlue's engine](#the-engine), in a private copy | That role's own saved session: its transcripts, found by file name, from the last three complete days; that role's L1. No other session is opened | New lines at the end of that role's L1, after BellOx checks them | Run by hand: one day by default, at most 14. A day already observed adds nothing, so the scheduled three days catch up a run missed while the machine was off. A role without a saved session is not observed. |
| Every Monday at 16:30, by the [schedule](#the-schedule) | `bellox memory reflect`: one agent cleans every seat, then reports repeated rules as Hub candidates | L2/L3, rules and selected L1 evidence | Cleanup edits seat memory; distill writes only OldBlue's `RULE_CANDIDATES.md` | Independent backups before the agent; checks after exit; one run per home; 18,000-second time limit. Failures exit non-zero. |
| When asked | `bellox memory list`, `bellox memory show` | The files | Nothing | |

## The schedule

`bellox setup` installs the two jobs right after the [Hub check](HUB-WATCH.md#schedule), as one more block in your user's crontab, under the same rules:

```text
# bellox-native-memory:<the BellOx home, encoded>
SHELL=/bin/sh
HOME="<your home folder>"
30 12 * * *  …  bellox memory observe --days 3   ──► native/memory-observe.log
30 16 * * 1  …  bellox memory reflect && bellox memory archive --scheduled && bellox memory cleanup --scheduled
                                               ──► native/memory-reflect.log
<your crontab's earlier HOME and SHELL lines>
# bellox-native-memory:<the BellOx home, encoded>:end
```

- Times are this machine's local time: observe every day at 12:30, reflect every Monday at 16:30. Midday, because cron skips a job while a laptop sleeps. Each observe covers the last three complete days, so one or two missed days are caught up; a day already observed adds nothing.
- After a successful weekly reflect, `memory archive --scheduled` visits only
  existing authorized seats, then `memory cleanup --scheduled` runs the
  `uwa-cleanup` skill in one agent session. Without memory opt-in it skips
  without reading memory, credentials or starting an agent. With opt-in it
  merges duplicate topic pages, fixes labels and indexes, and closes obsolete
  or locally owned unreferenced pages as retired without deleting them. Setup preserves recognized
  older memory schedules and reports that an explicit owner update is needed.
  Edited blocks still fail closed.
- Each job starts Node and BellOx by their absolute paths in a clean environment with only `HOME`, `PATH`, `SHELL` and `BELLOX_HOME_DIR`, like the Hub check. So the scheduled jobs find `python3` and the engine through the `PATH` saved at setup; `BELLOX_PYTHON` or an engine path such as `CODEX_BIN` set in your shell does not reach them. To change the `PATH`, run `bellox setup` again from a shell that has it.
- Each run replaces its log in the BellOx home's `native/` folder with the last 64 KiB of its output. The observer's log can quote session text: keep it private. Logs are not backed up.
- A BellOx home has one memory block. Running `bellox setup` again reads a current-format block back and changes nothing, or refreshes it in place when Node, BellOx or `PATH` moved. Older blocks require the explicit update described above. Other crontab entries, the Hub check's block among them, are kept unchanged.
- An edited, incomplete or duplicated block, or an untagged memory job for the same home, stops this step with `scheduler-mismatch` and is left unchanged. Setup still prints the Hub link, reports the error and exits 1; repair the block with `crontab -e`, then run `bellox setup` again.
- Linux and macOS only. On Windows this step stops with `scheduler-platform`, and the jobs refuse to run there.
- `bellox setup --independent` installs no schedule.
- **To stop the memory jobs,** delete the block, from its first line to its `:end` line, with `crontab -e`. The Hub check keeps running. Setup keeps your choice: `native/memory-schedule.json` in the BellOx home records whether it installed the block, so when the block is gone, later setups record "off" and leave it out. To turn the jobs on again, delete that file and run `bellox setup`.

## What the memory jobs need

| Need | Why |
| --- | --- |
| Python 3.9 or later as `python3` on `PATH`, or named by `BELLOX_PYTHON` | The observer and the two skill checkers use Python. CI runs them on 3.9 (macOS), 3.10 (Linux) and the newest Python 3. |
| The engine OldBlue was set up with, installed and signed in: Codex (`codex`, or `CODEX_BIN`) or Claude Code (`claude`, or `CLAUDE_BIN`) | Each job's semantic work is done by agents on that engine; see [the engine](#the-engine). If it is not found, the job stops before running anything and names the engine to install. Sign in through the engine itself: the agents get a short list of variables, so a key or token held only in an environment variable does not reach them. |
| For Claude Code on Linux: `bubblewrap` and `socat` (`bwrap` and `socat` on `PATH`) | Claude Code runs the agents' shell in its sandbox and refuses to start without it, so a Claude Code job checks for both first and names what is missing (`sandbox-missing`). macOS needs nothing more. |
| Linux or macOS | The memory jobs support POSIX provider execution only. On Windows, sessions still load memory, but `bellox memory observe` and `reflect` refuse with this reason before running anything, and exit with an error. |

Loading memory at session start needs none of these.

### The engine

```text
native/oldblue.json  provider: claude ──► the memory agents run on Claude Code
                     provider: codex, none saved, or no OldBlue ──► on Codex
BELLOX_MEMORY_HARNESS=codex|claude, set in your shell, overrides both for a job you run;
the scheduled jobs do not see it
```

Reflection uses one `codex exec --ephemeral` or `claude --print
--no-session-persistence` process, with the BellOx home as its working folder
and access to its own external run folder for checks. `--model` is passed to that
one process; otherwise the engine chooses its own default. The short input
names the home, seats, both skills and the checker paths. There is no output
schema, per-seat provider launch, audit agent or correction round.

The process receives an allowlisted environment and uses the engine's write
sandbox, with shell networking disabled. Codex ignores user configuration and
rules, and excludes both temporary-folder write exceptions. Claude uses its
strict sandbox and blocks writes outside the home and agent run folder.
Both engines can read files their account can access; Claude's enforcement
depends on its installed version. Reflection writes no UWA page or Hub rule.
Keep its output and retained backups private. The checkers detect mechanical
violations; they do not establish semantic rule retention. Failed checks retain
the original private baselines and report differences for manual recovery;
they never overwrite live memory. Fake-process tests do not prove live model
behavior.

The observer still works on a private copy for each saved session, with its
existing sandbox and transcript scope described below.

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

### Reflection skills

```text
command locks home → independent baselines → one agent
    → cleanup every seat → distill Hub candidates → agent's checks
agent exits → checks against command baselines → unlock → exit status
```

- The command supplies the local seat roster. The agent follows
  `commander-memory-cleanup/SKILL.md` for every seat in turn, then
  `commander-memory-distill/SKILL.md`, both shipped under `memory/`.
- Cleanup separates **rules**, **task flow** and **details that still have value**.
  Rules stay. Task status, assignments, pending decisions, handoffs, done work
  and events that only record what happened leave memory for the Project's task
  records and Hub. Valuable tool behavior, exact steps, conditions, numbers,
  limits and sources stay word for word until the archive step moves them.
  A number, ID or date inside a detail is part of that detail; only bare status
  counts and task IDs are items. Missing archive authorization or an unclear
  UWA write leaves the original detail in memory. Candidates and reports do
  not count as archiving it.
- A rule leaves only when it no longer applies, its owner states it (leave a
  pointer), or another rule absorbs it with the same condition and limit.
  Uncertain rules stay. The 64 KiB limit is a ceiling, never a size target.
  A file already above that ceiling may stay the same size or shrink, but may
  not grow. Cleanup must not delete text merely to fit the ceiling.
- Every UWA index line stays byte for byte, without merging or rewording.
  The agent never edits and never removes the retired activity block. Only the
  native controller moves it to a local record. Unchanged blocks and native
  entries appended at the end pass; partial edits fail. Damaged, hand-edited or
  ambiguous blocks, including unmatched or repeated markers, are detected
  before the agent starts and kept as ordinary user text, without a preflight
  error. A pass never deletes user content to make a check pass.
  Cleanup removes only whole L1 lines: low-tier lines older than 90 days, or
  lines already merged into a rule. It never edits the role file.
- Whole-block disappearance passes only with a matching local record at
  `native/retired-activity/<roleId>.md` under the private BellOx home.
  `<roleId>` is exactly the seat directory name: `oldblue` or `pm-` followed by
  64 lowercase hexadecimal characters. There is one record per native seat.
  The file must be regular, with no link anywhere on its path. Its raw UTF-8
  bytes must equal the baseline block from the first opening-marker byte
  through the last closing-marker byte, with no trailing LF or wrapper.
  L2 bytes before and after the removed block must be unchanged. A missing,
  different or linked record fails the check. The command passes the home with
  `--home HOME`; the checker reads the local record only for this comparison,
  never into a prompt or run backup. The local record belongs in neither Drive
  backup nor UWA. The native controller owns migration and preserves L2 when
  a record already exists with different bytes.
- Distillation finds rules stated by at least two seats with the same condition
  and limit. It writes each repeat once with source seats and exact lines to
  `commanders/oldblue/agentcontext/memory/RULE_CANDIDATES.md`, under `## 待批阅`,
  and to the run report. It changes no seat memory, shared file or page, and
  never changes an existing candidate's tick state.
- Only these Hub **Global Rules** candidates need the owner's approval on the
  Hub. A local checkbox alone cannot approve a Hub rule. After the owner puts
  the same rule on the Hub, a later cleanup may replace seat copies with a
  one-line pointer. Existing candidates survive, pending or processed. BellOx
  has no local shared-rules file; reflection never writes to the Hub.
- The command takes every seat baseline and a `commanders/**` baseline before
  starting the agent. Its private baselines are outside the agent's writable
  folders and absent from its instructions. The agent takes separate backups
  before each cleanup and its strict candidates-only distill check.
- Post-run cleanup checks use the command's baselines for protected files,
  ordered L1 removal, size, secrets, UWA indexes, retired blocks and candidates.
  Previously empty L2/L3 files may stay empty. The command's distill check
  validates the combined pass: only independently checked cleanup memory
  changes and candidates are allowed under `commanders/**`. The agent's strict
  distill check permits only OldBlue's candidates file. Native state, logs and
  the backup queue are outside that protected tree.
- A second reflection on the same home refuses while one runs. The lock records
  its owner's process ID and start time; the next run can reclaim a dead owner's
  lock once the prior provider group is gone. A still-running group or an
  uncertain prior launch stops a new run. Uncertain or malformed owner records
  are kept and refused.
  After 18,000 seconds, or on SIGINT, SIGTERM or SIGHUP, the provider process
  group is stopped and the command fails with the reason. Signal handling also
  covers baseline creation and final checks. `--no-timeout` lifts only the time
  limit. This lock does not serialize deliveries or other memory jobs.
- Backups live beside the resolved home in `<home>.memory-reflect/`; the newest
  five runs that started an agent and passed their checks are retained, along
  with every failed-check or incomplete run. The path is printed at start and
  finish. After a failed check the command never writes, replaces or deletes
  live L1, L2, L3 or candidates, so concurrent user edits survive. It names the
  differing files for each failed seat and the original private baseline and
  backup paths for manual recovery. Missing, linked or unreadable files are
  reported. The failed run and its baseline remain; no automatic restore runs.

## Commands

| Command | What it does |
| --- | --- |
| `bellox memory list [--json]` | The memory of OldBlue and of each Project's manager, with the size of each file. |
| `bellox memory show <oldblue\|project-id> [--json]` | One role's L2 and L3, with the file paths. |
| `bellox memory archive [<oldblue\|project-id> \| --scheduled] [--json]` | Move selected details to labelled topic pages after readback and a complete removed-line mapping. Requires owner memory opt-in. |
| `bellox memory archive inspect` / `clear --reviewed-run RUN` | Inspect and explicitly clear a reconciled held topic run without replay; see [UWA.md](UWA.md). |
| `bellox memory cleanup [--scheduled] [--json]` | Consolidate opted-in memory pages and their local indexes in one agent session; retire by closing and relabelling, never delete. `--scheduled` skips when opt-in is absent. |
| `bellox memory observe [DATE \| --since DATE --until DATE \| --days N]` | Run the observer now: one day by default, at most 14. `--days N` covers the last N complete days, as the schedule does with 3. |
| `bellox memory reflect [--model MODEL] [--no-timeout]` | Run one cleanup and candidates-only distillation session, then check independently. |

## Where the code comes from

The observer and its tests came from HappyHerd at
[`dc23a56`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206),
under the same MIT licence, with a Claude Code harness added. The former
reflector launcher and its tests have been deleted. The cleanup and distill
skills and Python checkers are adapted for BellOx seats, its home and the
Project's task records and Hub. They are not unchanged upstream files.
[The memory package](../packages/bellox/memory/README.md) lists their tests and
source classification.
