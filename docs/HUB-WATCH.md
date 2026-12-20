# Hub comment replies

`bellox hub watch --once --json` runs one pass: read the Hub, send allowed
comments to the project manager assigned to each tab, and post completed
answers in the original threads. Use `bellox hub watch --json` to ensure one
automation that repeats that pass every minute. Manage it with the existing
`bellox automation` commands; its tag is `bellox-hub-watch`.

If the shared Hub reader returns no record or `filled: false`, the command
reports "No Hub yet" with `skipped: "no-hub"` and exits successfully. It reads
no authors or PM roster, makes no Google/session calls and creates no schedule.
Existing reply journals stay untouched, ready to resume once the Hub is complete.
The notice also goes to stderr so an existing automation keeps it in its history.

The watcher uses the saved Hub, the README's allowed-author display names and
the registered project managers. Its first pass includes existing open
comments that it has not processed before. Resolved threads and deleted posts
are ignored. A denied author produces an `ignored` entry containing the thread
and post IDs plus `author-not-allowed`; their text never reaches a session.
These audit entries also go to stderr, which automation history retains.
Display names follow the existing Hub policy and are not unique account IDs.

Every agent comment and reply begins at character 0 with `<role-name>-agent: `.
Role labels contain letters, numbers, underscores, dots and dashes, with dashes
between words: `Project-A-PM-agent: ` or `OldBlue-agent: `. Hub watch derives
the PM label from the saved `projectName` and adds it when the answer has no
marker. A leading marker suppresses re-dispatch. A human sentence mentioning
`-agent` or `Please explain OldBlue-agent: in the output` still reaches the PM.
Markers never authorize an author: the allowed-author check still runs first.
The known legacy `<Project> PM:` and `OldBlue:` labels and trailing reply
journal markers remain recognized.

Each allowed post gets a stable session message ID. The prompt asks the manager
to return its answer in a request-specific `bellox-hub-reply` envelope and to
let the watcher post it. Only a complete matching envelope in visible root
assistant text after that message is eligible. Tool output, thinking and
subagent output cannot become a reply. Answers not yet visible in the most
recent 100 messages stay pending. The manager is asked for at most 1900
characters; a longer answer stays pending with `answer-too-long`, without
truncation. A later concise matching answer can finish it.

A private journal under the BellOx home's `hub/watch/` remembers each request
and reply. Repeated passes reuse the same session message ID and never repost
a completed request. If a Google response is lost, the next pass looks for
the reply's trailing `[bellox-hub:…:1]` marker in the actual thread before
trying again. Recovery requires an undeleted reply with a nonblank post ID,
the exact marker on its own final line, and Google's `author.me: true` with
no anonymous author. The posting account need not be allowed to trigger agents.
A display-name match or another user's copy of the marker cannot acknowledge
the write; missing or malformed receipt fields cannot either. Google provides
this account-relative flag in [PostAuthor](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#PostAuthor).
Keep those markers and the journal. Pending records temporarily
hold the allowed comment prompt and answer; completion or cancellation removes
that text. The directory uses mode 0700 and its files mode 0600.

Each pass rechecks the allowed list, thread state and PM route. Removed authors
or deleted/resolved requests are cancelled. A changed PM route stays pending
with `project-manager-changed`, rather than delivering an answer to another
session. Errors are reported in `errors` and make the command exit 1; ordinary
pending answers exit 0. The next scheduled pass resumes pending work. A lock
prevents simultaneous passes and duplicate schedule creation.

This command reuses the shipped Python watcher on Linux and macOS and requires
Python 3.9 or newer (`python3`, or the executable named by `BELLOX_PYTHON`).

## Shared reader boundary

The Hub, access and PM owners supply their shared readers. The watch adapter
consumes them directly, without another reader or writer of their files or a
child CLI invocation for access lookup:

| Owner boundary | Fields consumed |
| --- | --- |
| `readHub(home)` from `google/hub` | `undefined`, or `{ id, account, filled }`; only a filled Hub is watched |
| `readAllowedAuthors(home, gwscli)` from `google/access` | `ok: true` with `value.authors`, or `ok: false` with an error kind, message and hint |
| `readProjectManagers(home)` from `pm/records` | Active records with `id`, `sessionId`, `hubTabId`, `hubAccount`, `hubDocumentId`, `projectName`; only the selected Hub/account is routed |

The adapter validates these fields before dispatch or schedule creation. A
missing reader, invalid result or access error sends and posts nothing, creates
no schedule, and reports the reason and recovery hint. It never starts the
default agent route. A `no-hub` access result reports a successful no-Hub pass
and leaves existing journals untouched. An explicitly empty author list stays
empty. The access reader and the comment reader use the same Google adapter
for the saved Hub account.

Invalid records or two active managers claiming one tab fail the pass. The PM
reader excludes creating, removing and removed records. The shared readers
must be installed before using the watcher.

## Legacy per-tab helper

The `watch_comments.py` helper is still packaged for existing callers.
It sends batches and expects the receiving session to post its answer. Its
flags, start boundary and separate state format below apply only to that helper;
`bellox hub watch` uses the command behavior above.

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
