# Backup and restore

```text
Local memory and records → snapshot + manifest → local queue → chosen store / backups
      working copy                                  │                │
                                             retry failures          ▼
Chosen restore folder ← publish checked files ← download and verify every file
```

Local files remain the working copy. Drive is the default snapshot store; no
GitHub account or FUSE mount is needed. A private GitHub repository is optional.

**Availability:** packing, the background queue, checked restore, retention
and command handlers are implemented, and `bellox backup` runs them. `now`
uploads its snapshot right away; a failed upload waits for a later pass: the
next `now` or `archive`, or for Drive the next Hub check pass. `now`, `archive`, `list` and `restore` use the selected store.
Drive uses the Google account that setup saved; `status` works offline.
With Drive configured, saving a native session or recording a completed delivery
can queue a local snapshot of the selected memory files. The Hub check processes
the upload queue. Session records, prompts and provider credentials stay out of
the snapshot. Other file edits have no general file watcher.

The explicit `archive` command uploads named finished-work files and folders through
the same queue and store selection. These uploads are separate from memory
snapshots and are never removed by snapshot retention.

## Choose a store

```text
backup store → Drive (default) → BellOx/backups and BellOx/archive
             → GitHub         → .bellox/backups and .bellox/archive
                                 in one chosen private repository
```

```sh
bellox backup store --json
bellox backup store github --repository example-org/backups --credential backup-github --json
bellox backup store drive --json
```

`store` without a destination reads the choice offline. Missing settings mean
Drive, so existing users need no GitHub tool or account. Selecting Drive is
also offline and keeps setup's saved Google account and folder.

GitHub selection uses the same named credential mechanism as the agents'
archive: first provision `backup-github` in BellOx's encrypted Google credential
store, with its local key, under the Google account saved by setup. The credential
must have repository Contents read/write permission, preferably limited to the
chosen repository. No Discussions permission is needed for file transfers. BellOx reads repository
metadata, refuses public or internal visibility and foreign replies, and saves
its name, ID, default branch, credential name and Google account in `backup/store.json`. It
never saves a token there, creates a repository, or starts sign-in. Credential
lookup only reads existing Google files; it cannot initialize a missing Sheet. A failed
check leaves the previous choice untouched. Discussions need not be enabled;
`bellox archive` and `archive.json` are separate and remain unchanged.

GitHub stores snapshots in `.bellox/backups` and finished work in `.bellox/archive`
on the default branch saved at selection. The repository must have an initialized,
writable branch; branch rules and token permissions still apply. BellOx checks
repository ID, full name, private visibility and the pinned branch before transfers,
and checks them again immediately before each create or retention delete. It never
follows returned download URLs or redirects, overwrites an existing file, or writes
outside this repository. Existing content must match the captured bytes exactly.
A changed default branch holds the old jobs; explicitly select the repository again
to pin the new branch for new jobs. Earlier branchless selections are upgraded after
one successful repository check. Until that check has succeeded online, `now` and
`archive` cannot capture for such a selection; after it, they capture offline and
failed uploads stay queued. The migration writes only if the saved selection
is still unchanged; all selection writes share a short local lock. A later explicit
`store drive` selection cannot be replaced by an older lookup. An interrupted
selection write can leave `backup/store.json.lock`: stop all selectors before
removing that lock, then retry.

`now` and `archive` capture locally even when GitHub or its credential lookup is
unavailable. Upload failures remain queued. Repository/public-visibility mismatches
fail closed and never fall back to Drive. Each job and retention receipt belongs to
its original store and destination; changing stores leaves other jobs pending. An
upload pass already in progress may finish against its original store. Select Drive
again to resume its pending jobs. Each pass reads the selection again.

`status` remains offline and includes the GitHub selection beside the local queue
history across stores. Pending count and last success/failure describe this home,
not a fresh remote inventory. Drive status keeps its existing format.

GitHub transfers use the existing 96 MiB archive bound, below the Contents API's
100 MB file limit. Snapshot listing fails closed at the API's 1,000-entry directory
limit instead of showing an incomplete result. Use a dedicated repository with
headroom; see the [GitHub Contents API limits](https://docs.github.com/en/rest/repos/contents?apiVersion=2022-11-28#get-repository-content).

Damaged or linked backup settings fail closed. The selector is not part of a
snapshot; select the store again on a new machine. The current snapshot format,
checks and Drive behavior below are unchanged.

## What a snapshot contains

Paths below are relative to the BellOx home: `~/.bellox` by default, or
`BELLOX_HOME_DIR` when set. This is the complete file allowlist.

| Included path | Contents |
| --- | --- |
| `commanders/<role-id>/COMMANDER.md` | Role definition for OldBlue or a project manager |
| `commanders/<role-id>/agentcontext/memory/0-observations.jsonl` | L1 observations |
| `commanders/<role-id>/agentcontext/memory/1-working-memory.md` | L2 working memory |
| `commanders/<role-id>/agentcontext/memory/2-long-term-memory.md` | L3 long-term memory |
| `artifacts/artifacts.json` | Local artifact record, including its saved metadata |
| `google/drive-folder.json` | Managed Drive folder locator: account, ID and name |

`oldblue` and each project manager use the same four role files; see
[Memory](MEMORY.md#where-the-files-are). A discovered role must have all four.
Missing optional records are omitted. The snapshot preserves file bytes,
not original timestamps, permissions or file ownership.

Each `bellox-<snapshot-id>.json.gz` archive contains a manifest with its format
version, ID, UTC creation time, machine name (the hostname by default), and
every included path, byte size and SHA-256 hash. File contents are encoded in
compressed JSON. Anyone with access to the archive can read the included
memory, account/folder metadata and machine name.

## What never goes into a snapshot

| Left out | Recovery consequence |
| --- | --- |
| `credentials.key`, credential stores, OAuth client files, passwords, tokens and other key files | Sign in again; recover the credentials key separately as described in [Credentials](CREDENTIALS.md#where-things-live). |
| Caches, logs, lock files, temporary files and `backup/queue/` jobs/receipts | Only uploaded snapshots survive loss of the machine; local queue/status/retention history does not. |
| Raw agent transcripts, runtime databases, sessions, pairing records and general settings | This is a memory-and-record backup, not a complete runtime migration. |
| Project source files, HTML artifacts themselves, installed tools, skills and arbitrary extra files | Restore those through their own storage or installation process. The artifact record alone does not contain the artifacts. |
| Files or folders outside the allowlist | No recursive copy of the home or project folders takes place. |

Excluded paths are not read into the archive, including a binary
`credentials.key`. Keep secrets out of the included memory and records too:
recognized token/key formats and credential assignments cause the entire
snapshot to be refused, without printing the value. Pattern checks cannot
identify every possible secret hidden in ordinary prose.

Selected state must be UTF-8 text. Linked paths, hard-linked files, incomplete
roles and files that change during a read are refused. Limits are 10,000 files,
64 MiB of combined file contents, and 96 MiB for both the archive and expanded
JSON envelope. Files are read individually; capture is not a transaction across
all local writers.

## Google account and location

```text
Account saved by setup → backup's Google adapter → check gwscli's signed-in account
(google/drive-folder.json)                         │ match
                                                   ▼
                                       managed BellOx folder / backups
```

With Drive selected, `now`, `archive`, `list` and `restore` use the account that
`bellox drive ensure --account EMAIL` saved in `google/drive-folder.json`, read
without contacting Google. Backup has no account selector or sign-in of its
own. Without a saved account these commands stop with `setup-required` and name
the setup commands;
a damaged record stops them with `selection-damaged` and names the file to fix.
The shared authentication and account check are described in [Google](GOOGLE.md).
A pending snapshot remains bound to the account selected when it was queued.

Uploads find or create `backups` inside the managed `BellOx` Drive folder. The
user does not choose a backup folder. A saved managed-folder ID is reused after
rename or move; without it, BellOx searches for the managed folder at the top
of My Drive. Folder lookup refuses duplicates; uploads and restore refuse
ambiguous snapshot matches. Listing can show those duplicate IDs. Listing
and restore only read Drive and never create missing folders.

## Commands and timing

| Command | Result |
| --- | --- |
| `bellox backup store [drive\|github --repository OWNER/REPO --credential NAME] [--json]` | Read or select the backup store. Drive is the default; GitHub selection checks a private repository and pins its default branch. |
| `bellox backup now [--json]` | Capture a snapshot, save a durable queue entry, then upload it once. A failed upload stays queued for a later pass. |
| `bellox backup list [--json]` | List candidate snapshot IDs and store file IDs (Git blob SHAs on GitHub). Listing does not download or verify their contents. |
| `bellox backup restore <snapshot-id> --to <folder> [--overwrite] [--json]` | Download, check and restore one snapshot. |
| `bellox backup archive <path>... [--project PROJECT_ID] [--json]` | Capture only the named paths, queue them durably, then upload them to the archive area; unchanged work is reused. |
| `bellox backup status [--json]` | Read local pending count, last successful upload and last failure with its time and reason. Works offline without sign-in. |

With `--json`, each command prints one JSON document; errors have `error` and
`code`. Exit codes are 0 for success, 1 for an operational error and 2 for
invalid arguments. `now` returns `snapshotId`, `queued: true`, `uploaded`, and
`failure` with `kind` and `message` when its upload failed; `list` returns
`snapshots`; restore returns `snapshotId`, `destination` and `files`. Status
uses `pending`, optional `lastSuccess` and optional `lastFailure`. A later
success preserves failure history, so an old failure is not proof of a current
upload failure. `status` does not check whether remote files still exist.

Each upload pass works against the store saved at that moment, so pending jobs
resume after a restart and failed uploads are retried. `now` and `archive` each
make one pass, and so does each Hub check pass for the Drive store; no
background process makes passes on its own. Uploads hold
`backup/queue/upload.lock`, so two passes never upload from one home at the
same time. The
holder refreshes the lock while it works; a lock left by a process that died
is taken over after two minutes. When the lock is held, `now` leaves its
snapshot for the next pass. Capture is local and does not wait for an upload.
There is no daily backup schedule built into this module.
A slow or failed upload leaves local reads and writes usable. Upload retries
start after 60 seconds and double up to one hour by default. Packing errors need the local cause fixed before another
capture. The pending limit defaults to 10 per queue instance; a full queue is
reported in status. Let a running pass finish before removing or replacing
that home.

The queue and checked restore use one backup-store interface. Drive's folder,
upload, download and ownership checks are in its adapter; snapshot packing,
verification, locking, retry timing, retention quota and local restore remain
shared. Queue jobs retain their original store and destination identity, and
older jobs without a store field remain Drive jobs. Changing the selected store
cannot redirect those jobs or make another store's receipts eligible for removal.
GitHub reuses the archive client’s bounded transport and named credential lookup.
The agents’ Q&A Discussions commands remain separate.

## Archive finished work

`archive` follows the selected backup store and shares its durable queue.

```sh
bellox backup archive ./report.pdf ./deliverables --project project-demo --json
```

Each named file is uploaded with its original bytes. Each named folder becomes
one standard `.tar.gz` bundle containing that folder and its descendants,
including empty folders. No sibling paths or BellOx memory are added. BellOx
reads the source and leaves it in place; retries use the captured queue bytes,
so later edits or removal of the source do not change an already queued upload.

Drive destinations are `BellOx/archive/<name>-<content-hash>` for files and
`BellOx/archive/<name>-<content-hash>.tar.gz` for folders. `--project PROJECT_ID`
inserts that ID between `archive` and the uploaded name. GitHub uses the same
names under `.bellox/archive` in the selected repository and pinned branch. The ID starts with a
letter or digit and contains only letters, digits, underscores and hyphens,
up to 128 characters. It groups the archive without creating a local Project.
The saved BellOx folder ID is reused, including after a rename or move. Names
are sanitized and shortened for storage; receipts retain the original name.

Unchanged names, contents and Project reuse the queued job or successful local
receipt. Changed contents create a new version; another Project is a separate
destination. If an upload reply is lost, the next pass checks the existing
remote bytes before recording success. A conflicting remote file is refused.
A successful local receipt is historical: rerunning does not check whether
someone later removed its remote file. Snapshot retention never removes
finished work. `backup list` and `backup restore` are for memory snapshots;
download finished-work files from their receipt links and unpack folder bundles
with an ordinary tar tool.

All named paths are checked and captured before anything is queued or uploaded.
A missing path, a named or nested symbolic link, a hard-linked file, a special
file, an unstable read or an exceeded limit refuses the command. Limits per invocation are 64 MiB of source bytes,
10,000 entries and 64 levels of folder nesting. Binary files are supported.
Folder bundles normalize permissions and omit timestamps; they preserve names,
file bytes and empty folders, rather than filesystem ownership or metadata.
Archive uploads use the queue's existing pending limit and retry backoff. If
the whole request cannot fit the pending limit (10 by default), no new jobs
from it are accepted; retry after pending uploads finish or use smaller batches.

`--json` prints one document with an `archives` array in argument order. Each
entry has `path`, `name`, `kind`, optional `project`, `archiveId`, `queued: true`,
`uploaded`, and `destination` with the relative remote `path` and stored `name`.
An uploaded entry also has destination `fileId`, `folderId` and `url`. A failed
upload has `failure.kind` and `failure.message` and stays queued for a later pass.
As with `backup now`, durable queue acceptance returns exit 0 even when upload
is pending; callers should inspect `uploaded`. Invalid arguments return 2;
local capture and other operational errors return 1. Use `--` before paths
whose names begin with a dash.

## Retention

Each upload pass keeps the newest **10 confirmed owned snapshots** by default,
ordered by snapshot creation time. Its `BackupQueueOptions.keepLast` setting
accepts a positive integer. User-facing configuration wiring is still pending;
there is no retention-setting command or flag yet.

Only a local successful-create receipt grants removal eligibility. On Drive, the account,
current backup folder, file ID, name, type and owner must still match; complete
metadata is required and checked again just before trashing. Removal goes
through the adapter into Drive's trash. It does not permanently delete files.
Failures are recorded and retried, and a lost trash reply is reconciled without
repeating a completed removal.

On GitHub, the repository ID, pinned branch, exact snapshot path and recorded
blob SHA must still match. Retention removes that file from the branch tip with
a new commit; **older commits still contain the bytes**. This is snapshot-list
retention, not erasure or repository-size reclamation. BellOx does not rewrite Git
history. Failed or dropped deletes are retried. A content 404 does not prove a
completed deletion: the receipt stays eligible for rechecking on later passes.
After a lost delete reply, an absent file is left alone; if it reappears with the
same recorded SHA, it is eligible again. Only a successful DELETE response marks
the GitHub receipt retired. Finished-work archives never enter the snapshot quota.

Unknown files, moved or renamed snapshots, incomplete metadata and uploads
reconciled after a lost create response are preserved. Those files do not count
toward the owned quota, so more than N archives may remain. After a lost machine,
the new home has no old creation receipts and will not automatically prune those
older snapshots. Local upload history remains even when retention trashes a file.

## Restore on a new machine

On the new machine:

1. Install BellOx and its Google prerequisites. Use [Google setup](GOOGLE.md#how-you-sign-in)
   and select the same account that owns the snapshots. For GitHub, recover the
   named credential/key and select the same private repository with `backup store
   github --repository OWNER/REPO --credential NAME`. Backup never starts a sign-in
   flow itself.
2. Stop BellOx's writers first: remove or pause the crontab block, and let a
   running command finish. Restore does not stop them for you.
3. List snapshots and choose an ID. Choose a missing or empty destination with
   an existing parent, on a filesystem that supports hard links. Replace
   `SNAPSHOT_ID` below with the ID from `list`:

   ```sh
   bellox backup list --json
   bellox backup restore SNAPSHOT_ID --to ./bellox-restored --json
   ```

4. Inspect the restored files. Recover project files and credentials separately;
   role files may still name workspace paths from the old machine. Set
   `BELLOX_HOME_DIR` to the restored folder when adopting it as the working home,
   and complete that machine's setup before restarting work.

Restore checks the complete archive, every size and hash, allowed paths, role
completeness and the requested snapshot ID **before any destination write**.
A corrupt, truncated, incomplete or mismatched snapshot is refused. A nonempty
destination requires `--overwrite`; that option replaces only included paths
and preserves unrelated files, including an existing credentials key. Linked
destination directories or included leaves, hard-linked leaves and non-file
conflicts are refused even with overwrite.

Verified files are staged beside the destination. Publication and rollback use
exclusive hard links; staging and targets must share a filesystem. An unavailable
staging hard-link probe returns `hard-link-unavailable` before changing the
destination. There is no copy fallback. Avoid destinations or included subfolders
on another mounted filesystem.

A reported write failure rolls back when paths remain unchanged. If another
writer changes a file or directory, restore preserves that writer's data and
reports `rollback-incomplete` with a retained `.bellox-restore-*` recovery folder.
Keep that folder and the verified snapshot: `old-N` holds a prior file and
`new-N` holds snapshot bytes, indexed by `manifest.files[N]`. Stop all writers
before inspecting and recovering files manually. A process or machine crash
can also leave staging and partial changes; automatic crash recovery is not
implemented. Restore is not an atomic switch of the entire home.

The [backup tests](../packages/bellox/src/backup) run offline against the fake
adapter on the [CI matrix](CI.md). No live Google sign-in or restore was used to
validate this implementation.
