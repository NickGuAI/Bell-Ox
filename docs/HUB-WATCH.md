# Hub comment watcher

```text
once a minute → check Google account → read Hub and README author list
                                            │
                         allowed new posts in open threads
                                            │
                         anchor → tab → PM session / OldBlue
                                            │
                         queue one batch → session answers in the thread
```

The Python helper ships at `packages/bellox/hub/scripts/watch_comments.py`
in this checkout, or `hub/scripts/watch_comments.py` inside the installed
BellOx package. It reads once, runs no model and exits. The receiving session
does the work and posts the answer; the watcher does not write or resolve
Google comments.

**Integration is still open:** the current CLI is a skeleton. The helper calls
`bellox commander list`, `bellox session ensure-assistant` and
`bellox session send`, which still need the runtime import and command wiring.
`bellox hub watch` and scheduler setup are not wired. Installing the package
does not start polling. The behavior below is covered by offline tests;
live Google-to-session delivery has not been validated here.

## Run and schedule

Use Python 3.9 or later on Linux or macOS; only its standard library is needed.
The helper uses POSIX file locks, alarms and process groups, so it does not run
on Windows. Put Google's official `gwscli` and the BellOx runtime on `PATH`.
Follow [Google setup](GOOGLE.md) for the Google account. `--account` checks
the signed-in account; it does not select or switch accounts.

From the checkout root, `--help` works without Google or a running session:

```sh
python3 packages/bellox/hub/scripts/watch_comments.py --help
```

Once the runtime commands are available, preview a PM tab with the following
shape. All values here are synthetic; replace them with your Hub, account,
tab and chosen start time:

```sh
python3 packages/bellox/hub/scripts/watch_comments.py \
  --hub example-hub --account owner@example.invalid \
  --tab t.example-project --start 2026-01-01T00:00:00Z --dry-run
```

`--dry-run` reads Google and may query the commander roster. It prints allowed
thread text, sends nothing and does not advance the saved start, pending batch
or seen entries. It **does** create state folders and remember thread-to-tab
locations in `hub.json`. Keep its output private.

For normal operation, omit `--dry-run`. Arrange one invocation **each minute**
per PM tab, plus one with `--unowned` instead of `--tab` for OldBlue. Use the
same Hub, account and state directory for all of them. The scheduler must use
the same user's environment and tool paths. No schedule is installed by this
helper. Optional `--profile FILE` sources a trusted Bash profile for Google
commands only; `--state-dir PATH` changes the state root.

Each pass has a 47-second work budget. Ordinary commands get at most eight
seconds, a send at most 30, each capped by the remaining budget; timeout cleanup
can take another two seconds. A concurrent run for the same tab skips with
exit 0. Other tabs share a short lock when updating the Hub record.

## Routing, start boundary and retries

The first nonempty paragraph of each PM tab must begin
`PM: <name>, session <session-id>.` as in the [page template](../hub/template/4-project-page.md).
Comment anchors determine the tab; matching quoted text does not. The shared
record remembers a thread's tab if the anchored text later disappears.
Tabs with no PM session, and threads with no known tab, go to `--unowned`.

Only new, undeleted posts in open threads trigger a send. On the first normal
run, `--start` sets the earliest allowed creation time; without it, that run's
time is saved, even if a later command fails. A later `--start` can move the
boundary forward, never back. Editing an old post does not make it new.
The commander's name followed by `:` marks an agent reply; new posts carrying
only agent labels do not trigger another send. Use `<Project> PM:` or
`OldBlue:` for answers, consistent with the commander roster.

Each pass sends at most one batch. A queued receipt advances shared seen state,
even if the session is stopped; queued means accepted, not answered. A send
with an uncertain result keeps its deterministic message ID and retries the
pending batch before new work. Keep the state directory across restarts to
preserve that behavior. Answers are the receiving session's responsibility,
using the [Google comment commands](GOOGLE.md#what-each-operation-runs).

## Who may trigger agents

The watcher rereads the tab named `README`, section **Who may trigger agents**,
on every pass. The [README template](../hub/template/1-readme.md#who-may-trigger-agents)
starts with the owner alone: the signed-in profile's name, also used for
`{{OWNER}}` or when the README or section is absent. An explicit empty section
allows nobody. A missing owner name stops the run.

Add a person with `@` and pick their name on its own list line. Native Docs
bullets, Markdown bullets and named person mentions are accepted. Additions
and removals take effect on the next pass; no separate access-sync command is
needed by this helper. Pending insertions do not authorize someone; accept
edits before relying on them. Suggested deletions remain until accepted.

Names match exactly, including case, after trimming surrounding spaces.
**A display name is not a verified identity:** another person can choose the
same name. The Doc's sharing decides who can comment at all, and its edit
access decides who can change this list. This is the limit of the name-only
author data available through `gwscli`.

Missing, anonymous or unlisted authors do not trigger delivery. Their posts
are also removed from forwarded thread history, so they receive no answer
through this watcher. Removing a name filters pending retries too, while
keeping the retry ID. It cannot retract a message already queued.

## What stays on disk

The default root is `~/.local/state/bellox-pm-comments`, separate from
HappyHerd's state. Each Hub has its own `<hub-id>/` directory, created with
owner-only access. JSON updates use temporary files and atomic replacement.

| File under the Hub directory | Keeps |
| --- | --- |
| `hub.json` | Shared thread-to-tab locations and newest handled entry ID/time per thread |
| `tab-<tab-id>.json` or `unowned.json` | Start boundary; an unconfirmed batch's target session, message ID and last entry ID per thread |
| `hub.lock`, `tab-<tab-id>.lock`, `unowned.lock` | Coordination between processes; leaving these files in place does not mean a process holds a lock |
| `.message-*` | Comment text during a send; normally deleted on exit, with interrupted leftovers removed by the next normal run of that watcher |

JSON state contains identifiers, not comment bodies or credentials. Treat the
directory and logs as private: normal send diagnostics include session and
thread IDs, and dry-run output includes comments. Do not delete or hand-edit
state to force a retry. Stop scheduling before inspecting a damaged record;
keep it for diagnosis. Error exits return 1 and omit raw child output. A
successful or overlapping skipped run returns 0; invalid CLI usage returns 2.

## Verification

[Hub CI jobs](CI.md#hub-jobs) run 84 offline Python tests on Linux and macOS,
using the same Python matrix as the memory jobs. They cover author changes,
agent-label skips, routing, state, retries, time bounds and command failures.
Package tests on the OS/Node matrix check that npm ships the helper without
its tests or Python caches. No live Google account or document is used.
