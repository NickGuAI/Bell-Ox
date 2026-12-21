# Hub comment replies

```text
cron, every minute → bellox hub watch --once → read the Hub and its comments → check each author
   ├─ Projects tab    → OldBlue → an answer, or a new Project: its PM, a private folder, its own tab
   └─ a Project's tab → its PM  → an answer, or one read-only worker → PM review → accept
                      → one reply in the original thread, marked as an agent's reply
```

`bellox hub watch` sends Hub comments to OldBlue and the project managers (PMs)
and posts their accepted answers. It runs the sessions directly in Codex or
Claude Code; no BellOx server, daemon or long-running process is involved.
The candidate has been built, unit-tested and packed; target acceptance is in
progress. The complete real-user journey and desktop integration are not yet
proved. Use Node.js 24 (recommended); Linux requires Node.js 20.8 or later,
and macOS is supported with Node.js 20 or later.

## Schedule

- `bellox setup` installs the schedule after your Hub and OldBlue are ready. If that step fails, setup still prints the Hub link, reports the scheduler error and exits 1; fix cron, then run `bellox hub watch`.
- `bellox hub watch` installs it on its own if it is missing. `bellox hub watch --once` runs one pass now. `--json` prints the result as JSON.
- The schedule is one block in your user's crontab, on Linux or macOS. Windows is not supported: there, setup stops when it reaches this step.
- The block runs from a line `# bellox-native-watch:` plus the encoded BellOx home to the same line ending in `:end`. Its entry starts Node and BellOx by their absolute paths in a clean environment with only `HOME`, `PATH`, `SHELL` and `BELLOX_HOME_DIR` set, and writes each pass's JSON result to `native/docs-watch.log` in the BellOx home, which keeps only the last 64 KiB of the latest pass. The block then restores the crontab's earlier `HOME` and `SHELL` settings.
- Other crontab entries are kept unchanged, including the block of the [memory jobs](MEMORY.md#the-schedule). A BellOx home has at most one Hub-check block. Running setup or `bellox hub watch` again refreshes only that BellOx-owned block in place, for example after Node, BellOx or `PATH` moved.
- Relative or empty `PATH` entries are left out of the job. A `PATH` with control characters or `%` stops with `scheduler-path`.
- Before installing, BellOx checks that the Hub is finished, OldBlue exists and the Hub's author list can be read. It stops with `setup-required` or `access-failed` otherwise.
- An incomplete, duplicated or edited block, or an untagged watcher line for the same home, stops installation with `scheduler-mismatch` and is left unchanged. Repair it with `crontab -e`, then run `bellox hub watch`.
- Each pass also uploads memory backups already waiting in the queue, even when there are no new comments.
- **To stop the schedule,** delete the block, from its first line to its `:end` line, with `crontab -e`.

## Who triggers work

- The README's **Who may trigger agents** list controls access; by default it holds only you. A bound Hub needs an explicit, active list containing the signed-in profile's name. A bound owner matches by Google user ID while that name remains listed, even if the comment's display name differs. Other collaborators match exact display names, including case, after trimming surrounding spaces. A different Google user ID cannot impersonate the bound owner's name.
- The author must not be anonymous. The thread must be open, and its anchor must sit on exactly one tab: the Projects tab or a Project's tab. Other comments are skipped. Ordinary notes and unassigned tabs create no requests or recovery errors; a page with a project identity or prior local binding still needs a trusted route.
- Agents' posts never trigger work: text that begins with `<label>-agent:`, including the README setup comment, or ends with a native reply marker. Addressing `OldBlue:` or a PM by name alone does not mark a human post as an agent's reply.
- **Name-based access is not verified identity.** The Doc's sharing decides who can comment, and its edit access decides who can change the list. Anonymous or nameless authors are refused, and contradictory account metadata cannot establish an owner match.
- The list is read on every pass. Each pass first adds people mentioned with @ on the README tab, once each, as `bellox access sync` does.

Plain setup binds a new Hub's owner through one agent-marked README comment,
using only Google's signed-in write response. For older Hubs, run
`bellox access bind-owner [--json]` explicitly. The watcher never creates or
repairs a binding, and a binding cannot restore removed README access. An
uncertain write stops without retry: keep the private receipt and inspect the
README; this version has no supported recovery for a pending binding.
[Google identity details and setup recovery limits](GOOGLE.md#who-wrote-a-comment).

## Routing

- **Projects tab → OldBlue.** OldBlue returns an answer, or a Project: an ID and a title. If the Project ID names a PM registered on this machine with `bellox setup --independent --project ID --path ABSOLUTE_PATH`, BellOx attaches that PM, with its engine, conversation and folder. Otherwise it creates the PM in a new private folder, `native/projects/<project-id>` in the BellOx home. It then adds a Hub tab with the Project page and replies with that tab's link. A comment cannot choose or replace a folder, and a Project with a route reuses its PM. A name that matches more than one saved Project gets a reply asking for the exact ID. Later posts in the same Projects thread go to that PM.
- **A Project's tab → its PM.** The PM answers directly, or writes a brief for one read-only worker in the PM's engine. The worker runs once in the PM's folder. The PM reviews the result against the comment and accepts or refuses it explicitly. Only an accepted answer is posted. A refused result gets no completion answer and no automatic rework; BellOx posts a failure notice when it can safely do so.
- A new PM uses OldBlue's engine, Codex or Claude Code. Workers started from comments use their PM's engine.
- A worker's result goes back to the PM that briefed it, in that PM's saved engine; a PM whose saved engine changed is refused. A worker start is refused while CPU or memory is above the limits in the BellOx home's `settings.json`; the next pass tries again.
- Agents receive comments as data, with the thread's earlier allowed comments as context. They are told not to use tools, post or change access, and their sessions are read-only.
- A PM created with `bellox setup --independent` gets a Hub tab only when a Projects comment names its exact project ID.
- A worker run may take up to 30 minutes, a limit separate from the roles' own turns. A worker that stops without a usable result is neither restarted nor delivered to the PM.

## Replies and recovery

- A reply starts with `OldBlue-agent:` or `<project-id>-PM-agent:` and ends with a `[bellox-native:<request-id>]` marker on its own line.
- A reply containing a local path, a local address, or text that looks like a key, token or password is not posted (`private-output`).
- Before each step and before posting, BellOx checks again that the comment is unchanged, open, on the same tab and by an allowed author, and that the Project's route and PM are the same.
- Each step is saved before it starts. Creating a Project, its tab, the worker start, the PM review and the acceptance keep their own receipts and resume on the next pass.
- A request that fails gets one notice in its original thread, for example when the PM does not accept the result, the answer is invalid or unsafe, the worker stops, the registered folder is unavailable, or an earlier attempt was interrupted. The notice claims no completion; a new reply in that thread asks for another attempt, and the request never runs again by itself.
- Changes to authorization, to the source comment or to the route, and unsafe or invalid local state, get no notice.
- A provider turn or reply whose outcome is unknown is never repeated. A reply is recorded as posted only when BellOx can verify its receipt in the original thread; a marker alone does not authorize recovery. If a write is unconfirmed, inspect that thread first. If the reply is absent, a new human reply can request a new attempt; the old turn and reply remain reserved.
- A busy session or a CPU and memory refusal is tried again on the next pass, as is a pass that finds another one running (`watch-busy`).
- Errors appear in the pass's `errors` list, and the command then exits 1. Recovery guidance also appears in the result when available. A pass can report an affected thread or Project while still delivering unrelated work.

### Recovery holds

```text
Unknown thread or Project route → hold affected work → restore trusted local records
Unrelated Projects and bound PMs → continue
Ordinary notes / unassigned tabs → ignore
Uncertain provider turn or reply → inspect original outcome → new request only after reconciliation
```

- `hub-recovery-required` holds the affected thread, tab or Project identity. Restore this Hub's `native/docs-watch.json` and matching `native/pm-ID.json` records from a trusted backup. Keep the pages and receipts; do not invent a route or recreate an old PM. A Hub page or reply marker alone cannot restore a local conversation. Held posts are not replayed automatically after recovery; submit a new request once the original state is reconciled.
- Pending requests saved before the owner-identity upgrade, or owner requests in flight when `bind-owner` changes their author identity, can be held as `source-changed` without a thread notice. Inspect the pass's `errors` or private `native/docs-watch.log`. Reconcile any existing PM, page, worker or reply effects before using a fresh thread; do not replay the old request or edit its saved state to resume it.
- A Project with an unresolved identity stays reserved, so a new comment cannot create a duplicate PM or page with that ID or title. Unrelated Projects comments and correctly bound Project pages can continue.
- If PM creation is unconfirmed, reconcile the original PM and restore its record if it exists. Only after confirming that no PM was created, run `bellox setup --independent --project ID --path ABSOLUTE_PATH` with the reserved ID and your selected workspace. Then add a new Projects comment naming that ID.
- Do not delete or hand-edit state to clear a hold or resend an uncertain action.

## State and privacy

| In the BellOx home | Keeps |
| --- | --- |
| `native/docs-watch.json` | Each Project's route: ID, title, tab, PM session and folder. Each request: the comment's IDs, author and text, the brief, the worker's state, the reply and the posted reply's ID. Requests stay after completion |
| `native/docs-watch.lock` | Held during a pass or a schedule install |
| `native/docs-watch.log` | The JSON result of each scheduled pass |
| `native/oldblue.json`, `native/pm-<project-id>.json` | Each session's engine, session ID and folder; each has a `.lock` while a turn runs |
| `native/happyherd-workers/` | Worker records, results and locks, for every worker route |
| `native/projects/<project-id>/` | The folders of PMs created from comments |

These files contain comment text and answers; keep them private. The state
file must be a regular file of yours that only you can access, or the pass
stops with `unsafe-watch-state`. Do not edit it to force a retry.

Native locks use an OS-owned guard: a named abstract UNIX socket on Linux,
and a fixed local TCP port on macOS. The OS releases the guard when its owner
exits. BellOx can reclaim a matching abandoned lock record after proving that
its owner is gone; age alone is never enough. Live, foreign, malformed or
uncertain owners stay protected.

**Never delete or rename a live or uncertain lock, change its guard address,
or clear pending records to force progress.** On `busy` or `watch-busy`, wait
for the active command to finish. If contention persists, inspect the owner
of the socket or port named in the error; unrelated software can occupy the
same guard. Keep uncertain files for diagnosis.

`session-interrupted` means that invocation did not run. BellOx keeps a
`.lock.interrupted` diagnostic receipt; it does not block later new requests.
Reconcile the previous operation before submitting new work. Pending setup,
worker and delivery records still govern whether that operation can proceed;
recovering a lock never clears them or silently resends it.

## Earlier watchers

The earlier daemon-based watcher, `src/commands/hubWatch*.ts` with
`hub/scripts/watch_runtime.py`, routed comments through `bellox pm` records.
It remains in the source with its tests, but `bellox hub watch` no longer
reaches it.

## Legacy per-tab helper

The `watch_comments.py` helper is still packaged for existing callers.
It sends batches and expects the receiving session to post its answer. Its
flags, start boundary and separate state format below apply only to that helper;
`bellox hub watch` uses the command behavior above and needs no Python.

### Run and schedule

Use Python 3.9 or later on Linux or macOS; only its standard library is needed.
The helper uses POSIX file locks, alarms and process groups, so it does not run
on Windows. Put Google's official `gwscli` and the BellOx runtime on `PATH`.
Follow [Google setup](GOOGLE.md) for the Google account. `--account` checks
the signed-in account; it does not select or switch accounts.

From the checkout root, `--help` works without Google or a running session:

```sh
python3 packages/bellox/hub/scripts/watch_comments.py --help
```

Preview a PM tab with the following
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

### Routing, start boundary and retries

The first nonempty paragraph of each PM tab must begin
`PM: <name>, session <session-id>.` as in the [page template](../hub/template/4-project-page.md).
Comment anchors determine the tab; matching quoted text does not. The shared
record remembers a thread's tab if the anchored text later disappears.
Tabs with no PM session, and threads with no known tab, go to `--unowned`.

Only new, undeleted posts in open threads trigger a send. On the first normal
run, `--start` sets the earliest allowed creation time; without it, that run's
time is saved, even if a later command fails. A later `--start` can move the
boundary forward, never back. Editing an old post does not make it new.
A leading `<role-name>-agent:` marks an agent reply; new posts carrying only
agent labels do not trigger another send. Use `<Project>-PM-agent:` or
`OldBlue-agent:` for answers. Existing commander-name-plus-colon labels remain
recognized for compatibility; body mentions of `-agent` are ordinary text.

Each pass sends at most one batch. A queued receipt advances shared seen state,
even if the session is stopped; queued means accepted, not answered. A send
with an uncertain result keeps its deterministic message ID and retries the
pending batch before new work. Keep the state directory across restarts to
preserve that behavior. Answers are the receiving session's responsibility,
using the [Google comment commands](GOOGLE.md#what-each-operation-runs).

### Who may trigger agents

The watcher rereads the tab named `README`, section **Who may trigger agents**,
on every pass. The [README template](../hub/template/1-readme.md#who-may-trigger-agents)
starts with the owner alone: the signed-in profile's name, also used for
`{{OWNER}}` or when the README or section is absent. An explicit empty section
allows nobody. A missing owner name stops the run.

Add a person with `@` and pick their name on its own list line. Native Docs
bullets, Markdown bullets and named person mentions are accepted. Additions
and removals take effect on the next pass; no separate access-sync command is
needed by this helper. Separately, `bellox access sync` ensures a five-minute
schedule that adds each README-tab person mention once; mentions on other tabs
never add authors. Pending insertions do not authorize someone; accept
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

### What stays on disk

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

### Verification

[Hub CI jobs](CI.md#hub-jobs) run the offline Python tests for both watchers on Linux and macOS,
using the same Python matrix as the memory jobs. They cover author changes,
agent-label skips, routing, state, retries, time bounds and command failures.
Package tests on the OS/Node matrix check that npm ships the helper without
its tests or Python caches. No live Google account or document is used.
