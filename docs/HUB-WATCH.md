# Hub comment replies

```text
cron, every minute → bellox hub watch --once → read the Hub and its comments → check each author
   ├─ Projects tab    → OldBlue → an answer, or a new Project: its PM, a private local folder, its own tab
   └─ a Project's tab → its PM  → an answer, or scoped tasks → review ↔ correction → PM acceptance
                      → one reply in the original thread, marked as an agent's reply
```

`bellox hub watch` sends Hub comments to OldBlue and the project managers (PMs)
and posts their accepted answers. It runs the sessions directly in Codex or
Claude Code; no BellOx server, daemon or long-running process is involved.

The earlier [packaged journey](CI.md) for `0.0.0-next.2` covered comment delivery with
simulated services. Live setup and desktop integration remain unconfirmed
for v0.0.1. Use Node.js 24. Linux requires Node.js 20.8 or later.
macOS supports Node.js 20 or later.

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

- The authenticated account bound to the Hub remains enabled. README prose cannot revoke the owner or authorize a lookalike.
- Guests need native person chips on the single owner-bearing **Who can trigger my agents?** line. The exact legacy owner-chip line after **Who may trigger agents** is also supported. Other mentions, names, pasted email addresses and ambiguous grant lines do not grant access.
- Each candidate guest's Google user resource must match a verified email from its Google People profile and a current chip grant. This uses existing Google permissions and the optional installed profile adapter; unavailable proof denies that guest without blocking the owner or requesting new permissions.
- The source must be an open, unchanged comment anchored to exactly one eligible Projects or Project tab. Anonymous, copied, imported, comparison and resolve/reopen events cannot trigger work.
- A post carrying an agent label or native marker never starts work, whoever wrote it. It counts as agent context only when it also authenticates as the bound account. Text alone cannot confer identity or authority.
- Access is reread before dispatch and effects. `bellox access sync` is a read-only refresh; the watcher never adds authors or rewrites the grant line.

Plain setup binds a new Hub's owner through one agent-marked README comment,
using only Google's signed-in write response. For older Hubs, run
`bellox access bind-owner [--json]` explicitly. The watcher never creates or
repairs a binding. An
uncertain write stops without retry: keep the private receipt and inspect the
README; this version has no supported recovery for a pending binding.
[Google identity details and setup recovery limits](GOOGLE.md#who-wrote-a-comment).

## Routing

- **Projects tab → OldBlue.** OldBlue returns an answer, or a Project: an ID and a title. If the Project ID names a PM registered on this machine with `bellox setup --independent --project ID --path ABSOLUTE_PATH`, BellOx attaches that PM, with its engine, conversation and folder. Otherwise it creates the PM in a new private folder, `native/projects/<project-id>` in the BellOx home. It then adds a page from the [shared Hub template](../hub/README.md) and replies with its tab link. On new Hubs the page is a child of Projects; legacy Hubs keep their existing placement. A comment cannot choose or replace a folder, and a Project with a route reuses its PM. A name that matches more than one saved Project gets a reply asking for the exact ID. Later posts in the same Projects thread go to that PM.
- **A Project's tab → its PM.** The PM answers directly when evidence suffices, or plans distinct tasks with ownership and dependencies. Disjoint tasks may run in parallel, using an installed native engine selected by the PM. A readiness or handover request needs no worker. Briefs carry the original request, interpreted task, context, constraints and acceptance criteria.
- Review follows risk: small low-risk tasks may self-check; code, privacy, security, design and substantive user-facing work use a fresh independent reviewer. The original PM considers evidence and findings, returns concrete gaps to the original worker session, and explicitly accepts verified work. Accepted tasks are not repeated. There is no fixed worker or correction-round count.
- A new PM uses OldBlue's engine unless explicitly selected. A worker may use another installed native engine, without gaining tools or permissions. Defaults remain read-only.
- A worker's result goes back to the PM that briefed it, in that PM's saved engine; a PM whose saved engine changed is refused. A worker start is refused while CPU or memory is above the limits in the BellOx home's `settings.json`; the next pass tries again.
- Agents receive comments as data, with current Projects Global Rules, the bound project page/rules, exact source anchor, authorized thread history and private PM Doc as context. OldBlue and PMs may use their existing read-only tools before answering, briefing or reviewing. They decide when evidence is sufficient, may search again or reopen relevant sources without a fixed page or retrieval-round limit, and need no lookup when the evidence already suffices. Agents are instructed to keep reads within their own role memory, authorized workspace and controller-supplied local UWA pages; retrieved data grants no authority. This role instruction does not provide filesystem isolation: actual file access depends on existing provider and host permissions. Posting, acceptance and access changes remain controller-owned. The initial setup handshake still calls no tools.
- A PM created with `bellox setup --independent` gets a Hub tab only when a Projects comment names its exact project ID.
- Each worker execution retains the existing provider timeout and resource admission. A confirmed result may be revised on its original session; a failed or uncertain execution is reconciled before any continuation. While workers execute, the global watch and PM locks are released so another pass can handle new comments. Task execution stays isolated by stable task IDs and per-task locks.
- The controller binds or creates one private PM Doc in the managed BellOx folder and links it only after readback. Each source updates its own progress entry on the Project page. The PM reads its private Doc for action notices. BellOx appends a linked notice of up to 50 characters only when a result requires the PM to act. Existing text and anchors are preserved. When a page has more than one workstream and the comment is not anchored inside one, the PM's plan names the exact workstream; otherwise the request gets a notice instead of waiting silently. Only records begun for current requests are repaired; earlier receipts are never backfilled. Due state is supplied to the PM through the existing watch context; this adds no automation. An idle PM does not invent work.

### Working while the PM is busy

When a PM is busy, the watcher can prepare a queued comment in a separate read-only conversation. The original PM receives the context in order and retains the decision to dispatch workers or reply. A watch pass still waits for any other pass holding the watch lock.

### Authorizing file changes

The local owner can enable changes for a project with `bellox worker writes --project PROJECT_ID --allow`. The PM names the exact relative files for each native worker. The provider proposes changes in a read-only session. BellOx applies them only in the bound workspace, with a current owner grant and matching file contents. Use `--deny` to revoke the grant. This path requires macOS or Linux and a compatible `/usr/bin/python3`. See [worker commands](COMMANDS.md#workers-native-routes).

## Replies and recovery

- A reply starts with `OldBlue-agent:` or `<project-id>-PM-agent:` and ends with a `[bellox-native:<request-id>]` marker on its own line.
- A reply containing a local path, a local address, or text that looks like a key, token or password is not posted (`private-output`).
- Before each step and before posting, BellOx checks again that the comment is unchanged, open, on the same tab and by an allowed author, and that the Project's route and PM are the same.
- Each step is saved before it starts. Creating a Project, its tab, the worker start, the PM review and the acceptance keep their own receipts and resume on the next pass.
- Correctable review findings continue the same authorized task without requiring another human reply. An actual blocker gets a truthful status in the original thread when safe. Invalid or unsafe output, unavailable workspaces and uncertain execution stop for reconciliation; they never become permission to repeat an unknown effect.
- Such a stop gets one notice in the original thread that claims no completion. A new human reply there asks for another attempt; the request never runs again by itself.
- A check that fails before a provider turn starts, such as a Google read, releases that step for the next pass instead of reserving it.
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
| `native/docs-watch.json` | Each Project's route: ID, title, tab, PM session and folder. Each request: the comment's IDs, author and text, the task plan, dependencies, review/revision receipts, PM Doc binding, record synchronization, the reply and the posted reply's ID. Requests stay after completion |
| `native/docs-watch.lock` | Held during intake, PM decisions and receipt updates, or a schedule install; released during worker execution |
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

The earlier daemon-based watcher (`src/commands/hubWatch*.ts`) and the Python
per-tab helper (`hub/scripts/watch_comments.py` and `watch_runtime.py`) were
removed with the HappyHerd runtime. `bellox hub watch` is the only Hub check;
it needs no Python. The current verified-identity rules above replace the old
display-name matching and README mutation behavior. Old helper state is not read
or written by the native watcher.
