# Checks and releases

```text
Other 7 OS/Node cells  → install lockfile → lint → types → tests → build → install tarball
Ubuntu / Node 20       → install lockfile → lint → types → tests ────────────┐
                      → separate checkout + install → build → package ────┴→ CI required
Pull request / main push → Linux / Node 24 → packed end-to-end journey (stand-ins, no server)
Pull request / main push → hygiene scan of the change (Guard workflow, under a minute)
Pull request            → sync guard: tests and this file keep up with the code
Pull request            → release dry run → pack once → install that tarball → SHA-256 checksum
Version tag / manual    → same preparation → GitHub release (created, or kept if it exists)
                                           → npm gets the release's own tarball (token set, no opt-out)
```

The native unit suite covers busy PM handoff in `pmBacklog.test.ts`, linked action notices in `projectRecords.test.ts`, and scoped file changes in `workerWrites.test.ts`. The Hub journey exercises the PM and worker path through the packed CLI.

The `bellox` package contains the native default path
(`packages/bellox/src/native/`) and the BellOx modules listed below. It carries
no HappyHerd runtime: no sync server, daemon, agent runners or their commands.
The private root package manages the one workspace, `packages/bellox`, and is
never published.

The earlier [0.0.0-next.2](https://github.com/NickGuAI/Bell-Ox/actions/runs/50938368132) release packaged the shared HH Hub and project template.
The [install-to-reply journey](https://github.com/NickGuAI/Bell-Ox/actions/runs/50937821076/job/157246083303) uses simulated services.
Two Google Docs rendered with the shared template matched its text and list
depths. Full live setup, comment delivery and desktop behavior on this
version remain outside that evidence.

## What a pull request adds

A pull request that adds or changes behaviour brings, in the same pull request:

1. **Tests that prove it.** Put them beside the code
   (`packages/<name>/src/<folder>/<file>.test.mjs`) or under
   `packages/<name>/test/`. They run offline against fakes. CI finds new test
   files by itself and runs them on Linux and macOS with each Node
   version; no workflow edit is needed. Where behaviour differs by system,
   feed the test each system's real reading.
2. **Its row in the map below.** Name your module folders, what CI now proves,
   and the test files that prove it.
3. **No private literal** in files, commit messages, commit identities or the
   description; see [Hygiene](#hygiene). Commit with your GitHub noreply address.

The sync guard fails a pull request that changes source without a test, adds a
module folder, package or workflow without changing this file, or leaves the
map naming a path that is gone; see [Sync guard](#sync-guard).

## What CI proves

The map, task point by task point (see the [roadmap](../ROADMAP.md)). Each pull
request extends its area's table. Keep rows in byte order by the Task point
column; separate area headings keep unrelated additions apart. The sync guard
reads every area's Module folders and Tests columns: every folder directly
under `packages/*/src/` needs a row, and every path named must exist.

### a. CI/CD

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| a. CI/CD | `.github/workflows/`, `scripts/` | On Linux and macOS with Node 20, 22, 24 and 26: lint, types, tests, build, and the packed tarball installs and runs. Windows checks are paused; Windows clean-install remains enabled. Package phases report progress and bound pack/install/version subprocesses. Release preparation rejects package repository metadata that does not match the publishing repository, including in dry runs. A release packs once and publishes only the checksummed tarball it ran. Hygiene exempts only files byte-identical to the pinned upstream while retaining the ordinary e-mail address, home path and document link checks; both guards run through symbolic links. Import checks compare bytes in the upstream Git object format, including SHA-256 repositories importing SHA-1 sources; binary content, changed bytes and file modes are tested. The import verifier uses only the pinned HappyHerd source and rejects missing changes, unclassified files, unsorted path lists and duplicate paths within a list. The Guard workflow's Import check runs it on every pull request (on the merge result) and every push to main, so an unclassified file fails the pull request. A real two-branch Git merge proves unrelated manifest paths and CI-map rows merge without conflict and still pass both verifiers. The sync guard keeps tests and this map current. A new test file runs without editing a script or a workflow. | `scripts/release.test.mjs`, `scripts/pack-check-all.test.mjs`, `scripts/pack-check.test.mjs`, `scripts/hygiene.test.mjs`, `scripts/sync-guard.test.mjs`, `scripts/test-discovery.test.mjs`, `scripts/verify-import.test.mjs`, `scripts/shared-metadata-merge.test.mjs` |

### b. Runtime import

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| b. Runtime import and its removal | `packages/bellox/src/testing/` | BellOx imported HappyHerd's runtime at `dc23a56` and has removed it: the server, self-host, wire and control-agent workspaces, and from the command line tool the daemon, agent runners, sessions, sign-in, their commands, the tool archives and the legacy bundle. The import check verifies the few files kept from the pin byte for byte, proves every removed upstream file absent and fails when one comes back; [PROVENANCE.md](PROVENANCE.md) lists what remains. The package test proves the package carries no runtime: three runtime dependencies, no install script or library entry, and only native modules, the launcher and the memory jobs packed. The unit setup gives each Vitest test its own BellOx home and clears inherited HappyHerd session variables. | `scripts/verify-import.test.mjs`, `packages/bellox/test/runtime-package.test.mjs` |

### c. Terminal first run

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| c. Native setup | `packages/bellox/src/native/`, `packages/bellox/bin/` | Offline Vitest tests run the public launcher with the built router: bare `bellox` and bare `bellox setup` reach native setup; `setup --independent` and `pm send` the independent command; saved roles, workers, the Hub check, Cowork and the data commands their own handlers; option values and literal arguments are never read as routes. The removed integration setups, the removed HappyHerd runtime commands and the retired service options are refused before any setup code runs, and `--help` lists every kept command and none of the removed ones, without warnings or state. With a fake `gwscli` and provider, setup fills the Hub template, saves OldBlue and reuses every resource on retry; finishes a partly filled Hub; recovers a lost create response into the same Hub and refuses a second create; never replaces a missing saved resource or switches accounts; keeps damaged records and unknown unfinished Docs; adopts one existing filled Hub; refuses duplicate folders; and runs one setup at a time. Command tests cover distinct OldBlue and PM sessions, retries without new turns, busy locks, unchanged malformed or symlinked records, bounded stdin, and help without state or provider access. Google's CLI is installed only when missing, an existing sign-in is reused and a different account is refused; setup schedules the Hub and memory jobs without running them; `oldblue status\|show` and `pm list\|show` read only the selected home's saved records and refuse links and damaged state. OldBlue's handover instructions are shared by native setup and Projects comments. | `packages/bellox/src/native/launcher.test.ts`, `packages/bellox/src/native/cli.test.ts`, `packages/bellox/src/native/help.test.ts`, `packages/bellox/src/native/setup.test.ts`, `packages/bellox/src/native/command.test.ts`, `packages/bellox/src/native/authGoogle.test.ts`, `packages/bellox/src/native/watchSetup.test.ts`, `packages/bellox/src/native/memorySchedule.test.ts`, `packages/bellox/src/native/roleCommands.test.ts`, `packages/bellox/src/native/onboarding.test.ts` |

### d. Data policy

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| d. Data policy | `packages/bellox/src/archive/` | BellOx carries none of the HappyHerd runtime's data paths: no sync server or its endpoints, usage reports, push, voice, provider-token uploads or remote logging; the package test proves none of their dependencies ships. Archive diagnostics stay local and JSON output remains one document even with the old remote-logging variables set. What leaves the machine, and when: [DATA.md](DATA.md). | `packages/bellox/src/archive/router.test.mjs`, `packages/bellox/test/runtime-package.test.mjs` |

### e. Google route and Drive folder

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| e. Google route and Drive folder | `packages/bellox/src/google/`, `packages/bellox/src/commands/` | Calls run only as the checked account; gwscli is found on PATH as npm installs it on each system; its errors become typed results; no prompt can hang a call, and a call past its time limit stops; flags are passed one by one. The managed BellOx folder is found, adopted or created once per account, reused by its saved ID, never chosen between two matches, and its record is readable only by its owner. The sign-in list includes every Google command called by the source, including `drive get_file_permissions` for the credentials store. Trash uses the shared sign-in and checked account, accepts an empty success response, and preserves access, missing-file, rate-limit and approval errors. `bellox drive`, renamed from `context-folder`, keeps that folder through the adapter in the BellOx home: it runs nothing without a chosen account, saves the account only on success, lists duplicates without saving, and names the setup step when gwscli is missing or signed out; its fake gwscli sits on PATH as npm places it on each system, and the router, the hints, agent guidance, every credentials file and `docs/CREDENTIALS.md` name only `bellox drive`. `readGoogleSelection` gives other commands the saved account and folder with their record, `not-set-up` before the first save, and `failed` for a damaged record, which it leaves in place. | `packages/bellox/src/google/gwscli.test.mjs`, `packages/bellox/src/google/workspace.test.mjs`, `packages/bellox/src/google/managedFolder.test.mjs`, `packages/bellox/src/commands/drive.test.ts` |

The role-alignment implementation and its existing fixture changes have not been
run as part of that change. The tables below describe coverage surfaces, not new
acceptance evidence. Parallel tasks, correction sessions, verified guest profiles
and private PM Doc integration require the combined review and authorized run.

### f. Roles, skills, Hub

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| f. Native Hub watch | `packages/bellox/src/native/` | Offline Vitest tests with fake Google, provider and crontab boundaries check one PM and tab per Project and their reuse for later comments, one accepted worker and one reply; recovery of a posted reply whose response was lost, without resending; no replay of an uncertain reply and no trust in a forged marker; skipped agents' posts, resolved threads and detached comments; no false acceptance or completion for a blocked result, with the actual blocker reported when safe; serialized decisions and receipts; a stop when the source comment changes; `--once` without scheduling; and a crontab install that keeps other entries, quotes paths, reads the result back, reuses its entry and fails closed on unreadable crontabs, invalid paths or a different existing entry. Further tests cover authenticated owner and guest identity for API author shapes, every leading agent marker, refusal of credentials and local paths in replies, the Projects overview link and Project page, and a crontab block that keeps other jobs and refuses changed settings. Hub recovery tests cover a first-time Hub that still answers its first comment, tab recovery only from the original Hub context and a matching local PM, old answered posts recorded without replay, held follow-ups whose destination was lost, and no duplicate PM for an unbound existing project. Recovery holds stay with the affected thread, tab or Project while unrelated work continues; ordinary notes and unassigned tabs are skipped without requests or errors. | `packages/bellox/src/native/delivery.test.ts`, `packages/bellox/src/native/watch.test.ts`, `packages/bellox/src/native/deliveryGoogle.test.ts`, `packages/bellox/src/native/deliveryPage.test.ts`, `packages/bellox/src/native/watchSchedule.test.ts`, `packages/bellox/src/native/hubRecovery.test.ts`, `packages/bellox/src/native/hubRecoveryIntake.test.ts` |
| f. Native sessions and workers | `packages/bellox/src/native/` | Offline Vitest tests with fake provider processes check read-only Codex turns fed on stdin that resume only the saved thread and refuse another; bounded, sanitized output and time limits; Codex desktop naming through the app server, paginated history checks, saved sessions kept when naming fails, and no claim of desktop visibility; and `worker start`, `result` and `accept`: fresh read-only direct workers, results saved after exit and delivered once to the same PM, explicit acceptance, no rerun after a timeout, idempotent retries, task and PM locks, shell-free HappyHerd launches with bounded waits, private result files and bounded UTF-8 briefs. Further tests cover Claude Code turns and direct workers that resume only the exact saved session; provider selection bound to each saved record, without fallback; Codex roles through the app server; each role's own bounded memory, its safe outcome records and queued backup; native CPU and memory admission; the SSH route, which returns once to the original PM and never retries an uncertain run; and the Cowork plugin file and connector, which send only with consent and never create a session. Worker results return to the saved PM in its saved engine: older records count as Codex, and a changed PM engine is refused without dispatch. Lock tests cover exclusive ownership, interrupted owners and concurrent reclaimers: Linux abstract UNIX guards (Node 20.8+) and macOS loopback guards, refusal of live or uncertain owners, safe legacy migration and preserved pending-operation records. A recovered lock never authorizes replay of an uncertain action. | `packages/bellox/src/native/codex.test.ts`, `packages/bellox/src/native/desktop.test.ts`, `packages/bellox/src/native/sessions.test.ts`, `packages/bellox/src/native/codexWorker.test.ts`, `packages/bellox/src/native/happyherdWorker.test.ts`, `packages/bellox/src/native/workerCommand.test.ts`, `packages/bellox/src/native/claude.test.ts`, `packages/bellox/src/native/claudeProvider.test.ts`, `packages/bellox/src/native/claudeWorker.test.ts`, `packages/bellox/src/native/provider.test.ts`, `packages/bellox/src/native/providerCodex.test.ts`, `packages/bellox/src/native/roleMemory.test.ts`, `packages/bellox/src/native/memoryBackup.test.ts`, `packages/bellox/src/native/nativeMemoryFlush.test.ts`, `packages/bellox/src/native/nativeMemoryOutcome.test.ts`, `packages/bellox/src/native/nativeMemoryStore.test.ts`, `packages/bellox/src/native/resource.test.ts`, `packages/bellox/src/native/remoteAgent.test.ts`, `packages/bellox/src/native/remoteTransport.test.ts`, `packages/bellox/src/native/remoteWorker.test.ts`, `packages/bellox/src/native/coworkPlugin.test.ts`, `packages/bellox/src/native/workerBinding.test.ts`, `packages/bellox/src/native/lock.test.ts`, `packages/bellox/src/native/lockProcess.test.ts` |
| f. Owner project preferences | `packages/bellox/src/native/` | The delivery fixtures describe owner-only scope, PM briefing and review, repeat delivery, handover and excluded messages. They do not establish live Google or provider behavior. | `packages/bellox/src/native/delivery.test.ts` |
| f. Roles, skills, Hub | `packages/bellox/src/commands/` | `bellox hub ensure` copies the Hub template once the BellOx Drive folder is chosen: one native Google Doc named BellOx Hub using the shared `HUB_LAYOUT` and `hubPageRequests` contract (see [Hub template](../hub/README.md)), through the Google adapter as the checked account, against a fake gwscli. A second run keeps it and copies nothing; a Hub already in the folder is recorded and kept, and two are listed with neither picked; a damaged record stops it with its path and stays as it is; a Hub in the trash is kept; a copy whose tabs were not all filled in is finished by the next run, never copied again. `bellox hub show` prints the recorded Hub through the launcher without a Google call, and exits 2 until a finished Hub is recorded. The runtime role guides and skills were removed with the runtime; native turns use the instructions in `packages/bellox/src/native/onboarding.ts` (row c). | `packages/bellox/src/google/hub.test.mjs`, `packages/bellox/src/commands/hub.test.ts` |

### g. Who may trigger

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| g. Who may trigger | `packages/bellox/src/google/` | Current source uses owner identity plus unique native-chip guest grants and verified profile email. The fake-gwscli fixtures check that the former display-name list forms grant no guest and never disable the authenticated owner; chip order and source on the single owner-bearing line; a guest admitted only with both a chip grant and a verified profile proof; a read-only `access sync` that writes no Hub line and keeps no ledger; and README edits that cannot revoke the owner. Live Google People verification is not exercised; independent review and runtime validation remain separate gates. | `packages/bellox/src/google/access.test.mjs`, `packages/bellox/src/commands/access.test.ts` |

### h. Memory

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| h. Memory | `packages/bellox/src/memory/` | The observer and cleanup/distill checkers pass Python tests on Linux and macOS. Both skills stay within 450 words. Cleanup preserves UWA indexes, valuable details and candidate ticks; only the native controller moves a retired activity block, with an exact local record required for removal; distill writes only OldBlue’s Hub rule candidates. Reflection takes independent baselines, starts exactly one Codex or Claude Code process, then reruns the checkers. Tests cover stale lock recovery, process-group timeout/stop including SIGHUP, signals during baselines/checks, failed-check difference reporting and retained baselines without writing live memory. Tests use synthetic seats and fake providers, never real memory. The package includes both skills and checkers, without the old launcher, tests or caches. Role folders and the local roster retain their layout; native sessions load only their own seat's memory (row f). | `packages/bellox/memory/tests/test_memory_observer.py`, `packages/bellox/memory/commander-memory-cleanup/tests/test_check_memory.py`, `packages/bellox/memory/commander-memory-cleanup/tests/test_skill_contract.py`, `packages/bellox/memory/commander-memory-distill/tests/test_check_distill.py`, `packages/bellox/test/memory-package.test.mjs`, `packages/bellox/src/memory/roles.test.mjs`, `packages/bellox/src/memory/roster.test.mjs`, `packages/bellox/src/memory/jobs.test.mjs`, `packages/bellox/src/commands/memory.test.ts` |

### i. Drive backup

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| i. Drive backup | `packages/bellox/src/backup/` | Snapshot packing preserves allowed UTF-8 state byte for byte, records sizes and SHA-256 hashes, and verifies the full archive. Credentials, keys, caches, logs, unknown files, links and recognized secret content cannot enter a snapshot. Corruption, missing content, unsafe paths, duplicate names, incomplete roles and size limits are checked on every OS/Node matrix entry. The home `credentials.key` is excluded. The durable background queue uploads through the managed Drive folder, retries without blocking local work, resumes after restart, reconciles lost replies by checking bytes, and refuses account changes, duplicate folders and corrupt jobs. Awaited shutdown drains accepted captures, uploads, receipts and failure writes before cleanup; status reads create no folders. Fake Drive round trips prove restore checks every file before writing, refuses damaged or partial snapshots and unsafe paths, requires explicit overwrite, preserves unrelated state and rolls back failed publication. Rollback fault injections match canonical paths through directory aliases on every system; unavailable hard links are refused before destination changes. Retention keeps ten owned snapshots by default (configurable), rechecks metadata, preserves unowned or changed files, and retries failed trash operations. Backup handlers cover durable enqueue, read-only listing, checked restore and offline status with typed text/JSON results. `now` uploads once in its own process; a failed upload stays queued until a later pass uploads it as the saved account: the next `now` or `archive`, or for Drive the next Hub check pass. An upload lock keeps one uploader per home, and a lock whose holder died is taken over. `now`, `list` and `restore` use setup's saved account and name a missing or damaged selection. `bellox backup` through the launcher passes its arguments through: help, offline `status`, and `setup-required` or `selection-damaged` before anything is captured. | `packages/bellox/src/backup/snapshot.test.mjs`, `packages/bellox/src/backup/queue.test.mjs`, `packages/bellox/src/backup/restore.test.mjs`, `packages/bellox/src/backup/command.test.mjs`, `packages/bellox/src/backup/worker.test.mjs`, `packages/bellox/src/native/cli.test.ts` |

### j. CPU and memory protection

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| j. CPU and memory protection | `packages/bellox/src/resourceGuard/` | The pure admission policy keeps its boundaries on Linux, macOS and Windows readings, and failed, partial or invalid readings fail open with a warning while a known overload still refuses. Native admission reads the BellOx home's `settings.json` for each launch, allows equality, refuses symlinked settings, and reads available Mac memory from `vm_stat` output without counting file-backed pages twice; native worker starts and result deliveries above the limits are refused (row f). See [Resource guard](#resource-guard). | `packages/bellox/src/resourceGuard/index.test.mjs`, `packages/bellox/src/native/resource.test.ts` |

### k. Clean-machine run

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| k. Clean-machine run | `scripts/` | Ported to the server-free package. On Linux, macOS and Windows with Node 26: source and built-checkout `npm ci`, then global tarball installation with lifecycle scripts, leave the temporary home untouched. The installed CLI runs version and help, and refuses the removed runtime commands without writing anything, with the repository removed from PATH; Node filesystem writes are restricted to its own home. The documented global install uses `--foreground-scripts`: with Prisma engine downloads blocked, the server-free package installs and requests no engine. Uninstall removes the package and command shim. | `scripts/clean-install.mjs`, `scripts/clean-install-copy.test.mjs`, `scripts/clean-install-guard.test.mjs`, `scripts/clean-install-native.test.mjs` |
| k. Default package without a server | `packages/bellox/scripts/` | On every OS/Node matrix entry, `npm test` runs `test/runtime-package.test.mjs`: the package carries no HappyHerd runtime, with three runtime dependencies, no install script or library entry, and only native modules, the launcher and the memory jobs packed. `npm run pack:check` runs `packed-native-check.mjs`: a clean build removes stale output, the packed tarball installs with lifecycle scripts, contains no server, runtime bundle, tool archives or runtime dependencies, ships the native modules, answers version, help and the role roster, and creates no BellOx or HappyHerd home. | `packages/bellox/test/runtime-package.test.mjs`, `packages/bellox/scripts/packed-native-check.mjs` |
| k. End-to-end journey | `scripts/` | Ported to the default package. On Linux with Node 24, one run installs the packed default package in a clean prefix and temporary home and drives the installed CLI through offline Google, Codex and system-cron boundaries. Every runtime Node child keeps the write and network guards, and only the installed product creates BellOx state. | `scripts/e2e-journey.mjs`, `scripts/e2e-network-guard.test.mjs`, `scripts/e2e-native-codex.test.mjs`, `scripts/e2e-google.test.mjs` |

### l. HappyHerd side

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| l. HappyHerd side | – | Checked in the HappyHerd repository. | – |

### m. HTML artifacts

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| m. HTML artifacts | `packages/bellox/src/artifacts/` | vercel is found and checked (missing, too old, signed out) before anything runs; on Windows its `.cmd` shim gets only arguments that `cmd.exe` cannot misread. Publish makes a preview, never production, and keeps a local record; a new version keeps the comment state that a poll wrote meanwhile. Comments are returned once across polls, replies and resolves reach vercel unchanged, and a thread ID can never become an option. Launcher tests prove comments, replies and resolves use the saved project/team from neutral and unrelated linked folders; failures retain state, wrong targets are refused, and temporary contexts are cleaned up and isolated across concurrent calls. A team-only Vercel double proves every reply/resolve first inspects the exact thread and rejects missing or mismatched thread/project identity before writing, including closing replies. The `bellox artifact` commands print text or one JSON document, report each failure with a code, and exit 2 on wrong usage; `bellox artifact` through the launcher passes its arguments through and exits with the command's code. | `packages/bellox/src/artifacts/vercel.test.mjs`, `packages/bellox/src/artifacts/publish.test.mjs`, `packages/bellox/src/artifacts/comments.test.mjs`, `packages/bellox/src/artifacts/command.test.mjs`, `packages/bellox/src/artifacts/targeting.test.mjs`, `packages/bellox/src/native/cli.test.ts` |

### n. Credentials

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| n. Credentials | `packages/bellox/src/credentials/` | Offline fake Google tests on every OS/Node matrix entry prove local authenticated encryption, private folder/Sheet checks, names-only listing, deletion, real-child environment injection, safe errors, and refusal of missing/wrong keys, damaged rows, duplicate Sheets and unsafe key files. The command handler reads stdin or a hidden prompt, restores terminal state, passes values only in the child environment, inherits child stdin/stdout/stderr, preserves exit status and reports safe text or JSON; the JSON status follows child output. Invalid arguments never echo input values. The handler reads the shared Google selection, checks its account through gwscli and locates the Sheet inside its saved folder ID without a separate folder search. All four operations return `setup-required` for missing selection or `failed` for a damaged record before any Google call or value input; the damaged record is preserved and errors contain recovery instructions without raw record content. Router tests prove Sheet-specific help, safe JSON usage errors and one-line JSON setup errors, with no CLI argument log or sync-server credential access. [Credentials](CREDENTIALS.md) documents the commands, key location and protection limits. | `packages/bellox/src/credentials/store.test.mjs`, `packages/bellox/src/credentials/command.test.mjs`, `packages/bellox/src/credentials/input.test.mjs`, `packages/bellox/src/credentials/router.test.mjs`, `packages/bellox/src/credentials/selection.test.mjs` |

### 8. GitHub backup store

| Point | Source | Proof | Tests |
| --- | --- | --- | --- |
| 8. GitHub backup store | `packages/bellox/src/backup/`, `packages/bellox/src/archive/` | Offline command tests reuse the two-repository HTTP stand-in for snapshot upload/list/checked restore and finished-work files/folders. Public, internal, mismatched and changed repository identities, changed branches, foreign metadata, symlinks, redirects, corrupt bytes and truncated listings fail closed with no Drive fallback. A fresh privacy check precedes every mutation. Durable jobs retry original bytes after offline capture or lost replies; retention retries dropped deletes, preserves changed or unowned files, and rechecks receipts after transient 404s or lost delete replies. A restarted queue converges to keepLast=1 after a false 404. Concurrent selection writes have one conditional winner, and a paused branchless worker migration cannot replace a later explicit Drive choice or redirect its next archive. Archive links encode branch and filename. Generic store tests cover default/configurable quota, kind/identity isolation and legacy Drive jobs. Selection uses read-only named credentials and pins the default branch; Drive defaults need no GitHub credentials/calls, and switching back resumes/restores its jobs. Core Drive tests are unchanged; UWA regression tests exercise the shared bounded transport. | `packages/bellox/src/backup/selection.test.mjs`, `packages/bellox/src/backup/store.test.mjs`, `packages/bellox/src/backup/githubStore.test.mjs`, `packages/bellox/src/backup/archive-command.test.mjs`, `packages/bellox/src/archive/github.test.mjs` |

### o. UWA, agents' archive

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| o. UWA, agents' archive | `packages/bellox/src/archive/`, `packages/bellox/src/native/archiveDelivery.ts` | The separate module build emits the archive before its automatically discovered node:test files run. Offline HTTP fake GraphQL tests prove search, ask, answer, accept and show; evidence-bearing accepted answers survive fresh-client reuse with citations. Two repositories and broad/restricted fake credentials prove scope refusal, including injected foreign results. Tests cover private visibility, category and ID checks, comments/replies pagination, incomplete search, bounded work, safe failures, acceptance readback and no automatic write retries. The real credential store runs over fake Google, preserves safe archive errors and refuses missing/shared credentials before GitHub access. Separate public lookup tests prove read-only requests, dedicated credential use without an ambient fallback, public-only results and citations, bounded failures, and sensitivity refusals before credentials or HTTP. Command tests exercise all six operations through real clients and fakes, strict bounded JSON input, explicit verification, named Google credential selection, public separation and local setup-required errors. Built-launcher tests prove registration, local help, safe JSON errors and no argument logging/auth/daemon/provider startup, including dev and remote-debug settings; see [UWA.md](UWA.md). Native-controller offline regression additionally covers per-project owner approval, exact source/customer/original PM binding, real native Worker receipts and same-PM evidence review, citations/reuse, unchanged default delivery, two-repository refusal, revocation, lost-write deduplication and evidence changes. Supported owner commands are exercised without guessed IDs or receipt edits. The real credential store uses the selected Google folder, refuses account/folder drift or missing/shared storage without provisioning, and identity checks run again on resume. Tests cover explicit same-customer cross-project reuse, mention/notification refusal, fields-only Workers and unchanged ordinary delivery. Delta tests cover owner-enabled holds across watcher cycles, ticket grants without raw source/IDs, revoked or changed bindings, malformed configuration without plain-task notices, pre-write reporting, link/label injection and canonical question+answer citations. Named-topic delta cases exercise installed command/watch handlers, bound-owner proof, fixed projections without per-task grants, old-source exclusions, revocation, stale-binding visibility, identity checks and no duplicate asks after lost responses. This is not live installed acceptance; focused configuration skips the global build. Memory topic tests prove repository-label creation/application, label-first search/list, strict memory opt-in before reads or provider access, secret refusal, exact removed-line mapping and page readback before local replacement. Unclear writes retain local text and block replay. Project seats can archive only to their own label. Cleanup tests refuse cross-label merges and relabels; global deduplication needs identical points from two distinct authorized Projects and completed archive receipts proving explicit sharing consent on each original line. The real global page reads back before indexes move and source pages retire. Missing proofs, unshared points, unclear writes, and retired targets fail closed. Search and list verify every returned label before excluding marked or closed pages; retired pages cannot be updated or reused, and cleanup removes their active index pointers. Offline schedule tests prove reflect, then archive for existing authorized native or legacy seats, then cleanup; failures stop the chain, missing opt-in skips both topic steps, and old or self-managed blocks remain unchanged. Additional regressions prove rejection of standalone page-write commands before any I/O, credential/repository/category preflight before memory reaches a provider, full-plan validation before mutation, explicit held-run inspection/clear and abandoned-lock recovery, exact copies of precomputed Unicode-safe line prefixes, canonical outgoing text with strict readback equality, activity-block exclusion from provider/page data, conservative non-failing protection of damaged blocks, top-window indexes, session-locked paired writes and rollback after L3 failure. The public memory command succeeds through the real configured client and encrypted credential store over fakes. Retirement closes pages and removes knowledge labels; denied label creation sends no discussion, and failed label application closes a content-free placeholder. Listings exceed 200 pages, cleanup rotates bounded batches and ignores another home's unindexed pages. Ten full journals are retained with minimal source proof preserved. Native Claude and Codex fixtures read local page copies under unchanged tool limits; missing/stale copies refresh before a turn, with opt-in, label and path checks. Both memory skills ship in the package. | `packages/bellox/src/native/archiveDelivery.test.ts`, `packages/bellox/src/native/codexWorker.test.ts`, `packages/bellox/src/native/claude.test.ts`, `packages/bellox/src/native/delivery.test.ts`, `packages/bellox/src/archive/index.test.mjs`, `packages/bellox/src/archive/credentials.test.mjs`, `packages/bellox/src/archive/public.test.mjs`, `packages/bellox/src/archive/public-guard.test.mjs`, `packages/bellox/src/archive/command.test.mjs`, `packages/bellox/src/archive/router.test.mjs`, `packages/bellox/src/archive/labels.test.mjs`, `packages/bellox/src/memory/archiveTopics.test.mjs`, `packages/bellox/src/memory/cleanupTopics.test.mjs`, `packages/bellox/src/memory/command.test.mjs`, `packages/bellox/src/memory/topicCache.test.mjs`, `packages/bellox/src/native/sessions.test.ts`, `packages/bellox/src/native/memorySchedule.test.ts`, `packages/bellox/src/native/roleMemory.test.ts`, `packages/bellox/test/runtime-package.test.mjs` |

The [backup guide](BACKUP.md) describes the tested storage allowlist, queue,
retention, command handlers and restore limits, including the retention setting, which no command or flag sets yet.

## Local checks

Use a maintained Node.js release and its bundled npm. Development tooling needs
Node 20.19+, Node 22.13+, or Node 24+. Node 24 is recommended for this
release. The native CLI requires Node 20.8+ on Linux; macOS supports
Node 20+. Start from a fresh clone:

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run pack:check
```

| Root command | What it proves |
| --- | --- |
| `npm run lint` | JavaScript and TypeScript follow the shared ESLint rules. |
| `npm run typecheck` | TypeScript checks each workspace without emitting files. |
| `npm test` | Offline tests check observable behavior using local fixtures and subprocesses. Node finds the test files by itself: every `*.test.mjs` under `scripts/`, and in each workspace whatever its own test script discovers. No script lists files, so a new test file runs without an edit. |
| `npm run build` | Every workspace builds its distributable files. |
| `npm run pack:check` | Each workspace checks its package. For `bellox`, npm packs once per invocation, checks its version in a clean prefix without lifecycle scripts, then passes that exact checksummed archive to the independent installed-home check with lifecycle scripts and a separate prefix. Temporary artifacts are removed on success or failure; ambient `BELLOX_TARBALL` cannot replace the fresh pack. The install resolves the package's runtime dependencies from the npm registry, so this check needs network access; the tests do not. |

Every workspace must define all five scripts. Root scripts use npm's workspace
runner and deliberately fail if a workspace omits a check. Add dependencies and
their lockfile entries when adding a workspace. npm runs workspaces in their
declared order; packages that depend on another workspace's build must arrange
that order explicitly. Tests must remain offline and must not need user accounts
or provider sessions.

## The BellOx package

`packages/bellox` holds BellOx's native command line tool. `npm test --workspace
bellox` runs the Vitest suites (`src/**/*.test.ts`), then
`scripts/run-module-tests.mjs`, which finds every `*.test.mjs` in the package
(the BellOx modules and package checks) and runs them with Node's own runner.
The build compiles every module listed in `tsconfig.modules.json` to
`dist/<module>/` with `tsc`. There is no bundle, server or tool archive.

The root `pack:check` uses `pack:check --workspace bellox -- --keep` in a fresh
temporary directory. It passes the verified archive to `npm run test:packed
--workspace bellox` through `BELLOX_TARBALL`, avoiding a second pack and prepack
build. The two installed checks retain separate clean prefixes and their
existing assertions. The root check refuses disabled lifecycle scripts and
cleans up even when `BELLOX_KEEP_TEST_DIR` is set. Standalone workspace
`--keep`/`--tarball` and explicit `BELLOX_TARBALL` behavior is unchanged.
`test:packed` is the installed check (row k. Default package without a server):
it installs with lifecycle scripts into a clean prefix and an empty home, checks
the shipped native modules, the version, help and role roster, and fails if the
package contains a server, the runtime bundle, tool archives or a runtime
dependency, or if a BellOx or HappyHerd home is created.

The HappyHerd runtime slices that BellOx imported (wire, control agent, server
pair, and the command line tool's daemon, agent runners and commands) were
removed with their tests. [PROVENANCE.md](PROVENANCE.md) records what was
imported, what was removed and how the import check keeps it out.

### Known gaps

| File (under `packages/bellox/` unless stated) | Test | System / change | Reason | Classification |
| --- | --- | --- | --- | --- |
| `.github/workflows/ci.yml` (repository root) | Complete Windows lint/types/tests/build/package job | Windows: job budget 15 → 30 minutes; individual test deadlines unchanged | The complete job, which then still held the imported runtime, reached 15 minutes after tests and build passed, during package verification. Package phases now report progress and bound pack/install commands to five minutes each and version startup to 30 seconds. | CI environment budget; package-phase latency is checked by the native run. |
| `.github/workflows/ci.yml` (repository root) | Complete macOS lint/types/tests/build/package job | macOS: job budget 15 → 20 minutes; individual test deadlines unchanged | Node 22 completed the final packed-home test successfully, then the aggregate job deadline cancelled the job. | CI environment budget; no product assertion or test deadline changed. |

Windows checks other than the clean install are paused; see [CI matrix](#ci-matrix).

## CI matrix

Each pull request and push to `main` runs the checks on `ubuntu-latest` and
`macos-latest`, using the latest patch of each listed Node major. Windows
checks are paused across Node 20, 22, 24 and 26; this is not a fix. The separate
Windows clean-install job remains enabled. The lockfile fixes package dependencies; action references use full commit
SHAs. CI has read-only repository permissions.

All 8 OS/Node combinations keep lint, types, tests, build and one package check.
Ubuntu/Node 20 splits that work between two parallel jobs: the existing `checks`
entry runs lint/types/tests; `ubuntu20-package` runs the explicit build and package
check in its own clean checkout after its own `npm ci`. It does not depend on the
test job or reuse its build output. Both jobs retain a 15-minute budget and both
must succeed for `CI required` to pass. Failure, cancellation or a skipped job on
either side blocks the aggregate. The other seven cells have the same steps,
environments and deadlines as before; they receive no additional package job.

Jobs run within GitHub's concurrency limits. Linux jobs have 15-minute budgets,
macOS has 20 minutes, including prepack builds and
two clean-prefix installations.
Individual test deadlines are unchanged. Package verification reports its
current phase and bounds its pack/install commands to five minutes each and
installed-version startup to 30 seconds. The package step sets `TEMP`, `TMP`
and `TMPDIR` to GitHub's `runner.temp`, so both clean-prefix installs use the
runner's temporary volume instead of Windows' profile temp directory. The
basic install also records npm timing diagnostics on failure.

| Node | Reason |
| --- | --- |
| 20 | Existing runtime compatibility floor; tested for compatibility only. |
| 22 | Maintained LTS line above the floor. |
| 24 | Maintained LTS line and the release build environment. |
| 26 | Current LTS line and a required target installation environment. |

Node 20 is end-of-life. Use a maintained LTS line for development and deployment;
the Node 20 matrix entry does not imply upstream security support. See the
[Node.js release schedule](https://github.com/nodejs/Release#release-schedule).

## Installed end-to-end journey

The default native CLI is under target acceptance. This fixture journey
describes the offline coverage; it does not establish a full real-user pass.

```text
installed CLI → setup --json → Hub + OldBlue + captured crontab entry → denied, agent and unassigned comments refused
             → owner's Projects comment → Project, PM and tab → one worker → the same PM accepts
             → one reply in the original thread → follow-up to the same PM → duplicate refused → memory backup → cleanup
```

The required `e2e-journey` job runs on Linux with Node 24. After `npm ci` and
sequential workspace builds, `npm run test:e2e` packs BellOx once and installs it
in a clean global prefix with a temporary home. Package preparation may download
npm dependencies; the installed product then runs under the clean-install
filesystem guard, with external TCP/UDP rejected by a Node preload. No server or
daemon starts. Fresh native Linux locks use abstract UNIX sockets; macOS
locks need their fixed local TCP guard ports to be available.

Google, Codex and the system scheduler are offline fixtures.
`scripts/e2e-google.mjs` models empty native tabs, Google-assigned tab IDs,
parent/child placement, UTF-16 style ranges, nested bullets, owner chips,
revision-guarded edits and reply markers. The existing journey consumes the
Hub that setup writes and locates project pages under Projects. `scripts/e2e-native-codex.mjs`
models persistent app-server threads (start, resume, read, name, list), a
read-only worker and the same PM's review. `scripts/e2e-scheduler.cjs` intercepts only the system
`crontab` call, in a disposable OS home, so no real cron job is touched; the
captured command then runs with its installed CLI entry, clean environment and
arguments. This does not prove execution by a real cron daemon.

The run checks the product's own receipts: the native setup result, each watch
pass's processed, posted, pending and error counts, `native/docs-watch.json`,
the PM record and one accepted worker record. It requires every covered step,
reports elapsed time and coverage, and stops every child it started. The CI job
is bounded to 15 minutes. Run it locally on Linux or macOS with Node 24 after
`npm ci && npm run build` with `npm run test:e2e`. Google, Codex and scheduling
are synthetic: this is not real-account acceptance.

## Clean installation and first use

```text
npm ci → build → fresh built copy → npm ci → pack → global install with --foreground-scripts → home unchanged
                                                 └→ Prisma engine downloads blocked → install succeeds, no engine request
--version, native help, pm list --json, --help → home unchanged
removed runtime commands (doctor, daemon, auth, session) → exit 2, nothing written → uninstall keeps user data
```

The separate `clean-install` job runs on standard Linux, macOS and Windows
runners with Node 26. It is required by `CI required`; no existing check is
removed. Run it locally with `npm run test:clean-install` before installing
workspace dependencies. It uses only Node built-ins and npm.

Both installs run lifecycle scripts. The second `npm ci` uses a fresh copy of
the built checkout, retaining `dist` but excluding every `node_modules`
directory and Git metadata, so no earlier child can hold a file in the new
installation tree. It uses `--foreground-scripts` to keep any install output
visible. No install retry or process-wide kill is used. The package has no
install script, and no command creates application state before it is needed.

The [installation guide](../README.md#install) uses `npm install --global --foreground-scripts` with a tarball URL or local path.
The job's global install uses this flag. npm documents
that [foreground scripts share its standard output and error](https://docs.npmjs.com/cli/v11/using-npm/config/#foreground-scripts).
Without the flag, Windows npm can hide lifecycle failure output behind a debug-log
path; a package cannot enable foreground output for its parent npm process.
This check covers the documented command, not visible guidance from npm's
default background mode. Existing plain-install packed checks remain unchanged.

The package needs no Prisma engine. The job points the Prisma downloader at a
local HTTP 503 fixture with no cached engine, then requires the documented
install to succeed, the fixture to record no engine request and the home to stay
unchanged. The installed package must contain no server, server workspace,
runtime bundle, Prisma client or engines, PGlite, Redis or ElevenLabs package.

The job uses a fresh HOME/USERPROFILE without `BELLOX_HOME_DIR`, empty npm config,
a clean prefix and working directory, and explicit temporary npm/tool caches
and XDG configuration. It removes repository paths and development CLI
directories from PATH and resolves the installed command, so no installed
provider or account is used. It checks that the fixture home matches its
baseline after each install, version query and native help command, that
`pm list --json` reports no saved native PMs, and that `--help` lists the native
commands and none of the removed ones. The removed runtime commands `doctor`,
`daemon status`, `auth status` and `session list` each exit 2 as unknown
commands without writing anything, and no BellOx home is created.
A Node preload guard rejects and records writes outside the allowed locations,
including promise APIs and symbolic-link escapes. On Windows it compares both
allowed roots and write paths in the same long-path namespace. Existing extended
drive and UNC prefixes are removed before native realpath resolution, including
its output, then one namespace is applied for comparison. This supports Node 20
as well as newer versions and npm's `prefix/node_modules` layout. Regression
tests cover already-namespaced paths longer than 260 characters: prefix writes
and cleanup succeed, while home writes and junction escapes remain denied.
During npm cleanup, native resolution can report a drive's `$Extend\$Deleted`
object instead of the original path. Windows [POSIX deletion keeps open handles
usable after removing the visible name](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntddk/ns-ntddk-_file_disposition_information_ex).
Only for that exact same-volume directory, the guard checks the original lexical
path against its allowed roots. It also refuses symbolic links and requires the
nearest surviving parent to resolve inside the real roots. Regression tests
simulate this race and retain outside-home, sibling, junction, cross-volume and
lookalike-path denials; all other resolutions use the normal realpath check.
During the CLI checks only
`~/.bellox` is writable through those APIs; home and working-directory snapshots
also catch unexpected files. This verifies the tested commands, not a kernel
sandbox or arbitrary native-program behavior. Uninstall removes the package and
shim; saved native records and other application data stay byte for byte. Cleanup removes only the
job's own temporary fixture.

## Resource guard

Resource-guard tests run through `npm test` on every OS/Node matrix entry.
The pure policy checks defaults and configuration, threshold equality, CPU and
memory refusals on Linux, macOS and Windows readings, and failed, partial or
invalid readings. The native admission tests read the BellOx home's settings for
each launch, refuse symlinked settings, and read available Mac memory from
`vm_stat` output: free, inactive and speculative pages, file-backed pages not
added again, duplicate or malformed output left unavailable. Native worker
starts and result deliveries above the limits are refused, with no override
(row f). No real sample is taken and no provider is started. The tests establish
admission behavior, not reservations for future worker peaks; see
[RESOURCE-GUARD.md](RESOURCE-GUARD.md).

## Memory jobs

The observer and two skill checkers ship in `packages/bellox/memory/`.
The Python CI job runs observer, cleanup and distill tests on the newest
Python 3 and the oldest supported version available on each runner: 3.10 on
Linux and 3.9 on macOS. The memory commands still refuse Windows.

| Step | What it proves |
| --- | --- |
| Observer tests | Evidence windows, instructions, one provider per observation, sandbox settings, failure reporting and fixture-only Claude execution. |
| Cleanup checker and skill tests | Backup integrity, unchanged protected files, L1 whole-line removal in order, baseline-aware L2/L3 limits (existing oversized files cannot grow), loader-compatible secret detection, preserved UWA indexes and candidate ticks, retired-block appends and removal only with an exact unlinked local record and unchanged surrounding bytes, pre-pass damaged-marker classification, and the three-kind cleanup contract. |
| Distill checker and skill tests | Candidate backups, content and unchanged ticks, secret detection, and protection of every seat file except OldBlue’s candidates file. The command’s combined-pass check permits only independently verified cleanup changes; native state, logs and backup queue writes do not invalidate a pass. |
| `src/memory/jobs.test.mjs` | Harness choice, model validation, Python/provider prerequisites, the one-agent reflection plan and Windows refusal. Observer date windows remain covered. |
| `test/memory-package.test.mjs` | The package contains the observer, both skills, both checkers and secret patterns, without tests, caches or the deleted launcher. |
| `src/memory/roles.test.mjs`, `src/memory/roster.test.mjs` | The role layout, preserved memory, refused links, and the real local roster command. |
| `src/commands/memory.test.ts` | Listing and showing memory, scoped observer runs, engine selection and early refusal. Fake provider processes prove one reflection agent on either engine, isolation arguments, command-owned baselines, failed-check difference reporting without changing live files, process-group timeout/stop and whole-run signals, dead-owner lock recovery, and durable retention that never prunes check-failed runs. |

These are offline checks, not live model quality evaluations. The Python job
uses the runner's temporary folder. Run locally from `packages/bellox/memory/`:

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
python3 -m unittest discover -s commander-memory-cleanup/tests -p 'test_*.py'
python3 -m unittest discover -s commander-memory-distill/tests -p 'test_*.py'
```

## Maintainer setup

1. Require pull requests for `main` and require the CI checks listed below in a
   branch protection rule or ruleset. Keep the checks required as new workspaces
   arrive. Repository settings are configured separately from this change.
2. To enable npm publishing, add a repository Actions secret named `NPM_TOKEN`.
   Use a granular token with publish access to the unscoped `bellox` package and
   bypass 2FA enabled for noninteractive publishing. Confirm that the
   publishing account controls that package name. Keep the token current.
3. Leave `NPM_TOKEN` unset to produce GitHub release assets only. The workflow
   explicitly reports the skipped npm publication in its job summary. That
   version can be published to npm later; see
   [Publish an existing release to npm](#publish-an-existing-release-to-npm).

| Required check | Covers |
| --- | --- |
| `CI required` | All 8 OS/Node combinations (including both Ubuntu/Node 20 jobs), the 3 clean-install jobs, the Linux/Node 24 end-to-end journey, the 4 memory-job combinations and the pinned actionlint workflow linter. The aggregate fails if any dependency fails, is cancelled or is skipped. |
| `Release preparation` | The release workflow's validation, checks, single pack and clean-prefix installation of that tarball, checksum verification and artifact upload, without publication. |
| `Hygiene` | The change carries no private literal; see [Hygiene](#hygiene). |
| `Sync guard` | Source changes come with tests, new module folders, packages and workflows update this file, and the map is current; see [Sync guard](#sync-guard). |

Select these names after their first completed run. CI does not use path filters,
so documentation-only pull requests also report the required checks.

Publishing uses a GitHub-hosted runner, a job-scoped OIDC permission, and
`npm publish --provenance --access public`. The package's repository metadata
must continue to match this public repository. See npm's
[provenance guide](https://docs.npmjs.com/generating-provenance-statements/) and
[public package publishing guide](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/).
The [release rehearsal and provenance findings](RELEASE.md) explain SHA-256
commit support, the repository metadata check, and what dry runs cannot prove.

## Hygiene

The `Hygiene` job of the Guard workflow scans what a pull request adds: the added
lines and new file names of its diff, every commit message, the author and
committer of every commit, and the pull request's title and description. It
runs again when the description is edited. On a push to `main` it scans the
pushed range. It fails on any of these private literals:

| Kind | Examples of what fails | What passes |
| --- | --- | --- |
| Home path | `/home/<name>`, `/Users/<name>`, `C:\Users\<name>` | `~/`, `$HOME`, URLs, relative paths, placeholder users such as `test`, `user`, `example-…` |
| E-mail address | a personal or work address | GitHub noreply, `noreply@…`, `example.com`, `.test` |
| Commit identity | an author or committer e-mail that is not a GitHub noreply address | `<id>+<login>@users.noreply.github.com` |
| Session or document identifier | UUIDs, session and message IDs, Google Docs, Notion, Slack and chat links | synthetic values: all zeros, counting characters, or words such as `fixture`, `example`, `test` |
| Private network address | `10.x`, `172.16–31.x`, `192.168.x`, `100.64–127.x`, `fd…` addresses; machine names (with a hyphen or a digit) under `.local`, `.internal` or `.lan`, and `.ts.net` names | `127.0.0.1`, `192.0.2.x`, `203.0.113.x`, range boundaries, code such as `flags.local` |
| Secret | private keys and GitHub, AWS, Slack, npm, Google and API tokens | obvious fakes such as `ghp_xxxx…` |
| Worker label, in an `upstream-import.json` only | `B` and digits as a word, such as `B<n>: adds a check`, or a worker's agent label, `B<n>-agent:` in any case | the reason alone; other agents' labels such as `OldBlue-agent:`; `SHA-256`, `B2B`, `B-tree`, `B64-encoded`; the same token in any other file |

A classification reason says why a file differs from upstream, not who changed
it. `scripts/hygiene.test.mjs` also checks the committed manifest, so a worker
label that reaches `main` fails the script tests until it is removed.

CI logs of this public repository show only the first and last characters of a
finding; the job summary lists where each one is. Run
`node scripts/hygiene.mjs origin/main HEAD` before pushing to see the full text.
To fix a finding, replace the literal with a placeholder or a synthetic
fixture, or rewrite the commit (`git commit --amend --reset-author` after
setting `user.email` to your GitHub noreply address). A value that is public or
generic, such as a runner's home folder, goes on one line of
`scripts/hygiene-allow.txt`, with the reason in the pull request description.
Tests that need a private-looking value assemble it at run time, as
`scripts/hygiene.test.mjs` does.

### Files imported unchanged

A file imported unchanged from HappyHerd receives a limited exemption. CI
checks all three conditions:

1. A manifest named `upstream-import.json` anywhere in the repository maps its
   BellOx path to an upstream path: `{"repository": …, "commit": …, "mappings":
   [{"source": "<upstream path>", "target": "<BellOx path>"}]}`. Mappings can
   name folders or individual files.
2. The repository and commit match an accepted `upstream` line in
   `scripts/hygiene-allow.txt`: HappyHerd at
   `dc23a567f14af0d3bca765f29104b3738ba6f206`.
3. The file has the same Git blob as the mapped upstream file. CI fetches the
   upstream file listing; set `HYGIENE_UPSTREAM_DIR` to a local clone for an
   offline check. If the listing cannot be read, no files are exempt.

| In an unchanged imported file | Result |
| --- | --- |
| E-mail address | Ordinary rules: reserved/example and noreply addresses pass; real-looking addresses need an explicit allowance |
| Home path | Ordinary rules: placeholder users pass; real-looking users need an explicit allowance |
| Document or session link | Ordinary rules: synthetic IDs pass; real-looking IDs need an explicit allowance |
| Other existing hygiene patterns | Exempt |

These three checks are exactly the same in ordinary and exempt files. Other
patterns, such as session identifiers and UUIDs, are exempt only in unchanged
imports. A third party's public address that the ordinary scan flags needs its
own literal line in `scripts/hygiene-allow.txt`, a preceding comment explaining
the reason, and the
reason in the pull request description. No identity-specific data is needed.
Files that differ from upstream or have no accepted mapping receive all normal
checks on their added lines. A newly imported file is therefore scanned in full
if even one byte differs. Commit identities, messages and pull request text
always receive the normal checks. The job summary counts exempt files and
added lines, and mapped files that differ, for each manifest.

The offline hygiene tests exercise blob matching, rejected upstreams and fetch
failure, parity with the ordinary rules for the remaining three checks, explicit
allowances, changed files, and command execution through a symbolic link. Both
guards have symlink regression tests, run on every OS/Node matrix entry.

### Import object formats

Hygiene hashes committed file bytes as Git blobs in the accepted upstream's
format: SHA-1 for a 40-digit commit ID, SHA-256 for a 64-digit ID. The import
verifier checks staged and working-file bytes in that same format while keeping
its separate file-mode checks. When the upstream commit is not already local,
its objects are fetched into a temporary repository in their own format. The rules for accepted sources,
changed-file classification and private literals are unchanged. Tests cover
all four head/upstream format pairs, binary and Unicode content, changed files,
missing files and mode changes. A `removedPaths` entry takes out every pinned
upstream file at or below its path: the verifier fails when such a file comes
back, and on an entry that matches no pinned file. BellOx's own files may live
below a removed path when they are listed as changed.

### Import manifest order

Keep every path list in `scripts/upstream-import.json` in UTF-8 byte order:
`mappings` by `target`, object entries (including `removedPaths`) by `path`,
and `packages` and `supportPaths` by their string values. Each list must have
unique keys.
`scripts/verify-import.sh` reports the list and offending paths before fetching
upstream. The offline script tests also check the committed manifest, so CI
rejects unsorted or duplicate entries without a network fetch. Insert new paths
in place; do not append them to the end of a list.

## Sync guard

The `Sync guard` job of the Guard workflow checks each pull request against
three rules. It runs again when the description is edited.

| Rule | Fails when |
| --- | --- |
| Tests keep up | A file under `packages/<name>/src/` is added, changed or renamed, and no test in `packages/<name>/` is added or changed. |
| This file keeps up | A new module folder (`packages/<name>/src/<folder>/`), a new package or a new workflow arrives without a change to `docs/CI.md`. |
| The map is current | A folder directly under `packages/*/src/` has no row in [What CI proves](#what-ci-proves), the map names a path that does not exist, or an area's rows have duplicate Task points or are out of byte order. |

The first two rules look at the pull request's own changes. The third looks at
the result of merging it into `main`, so a branch made before a map change
needs no update for it.

Tests are `*.test.*` and `*.spec.*` files, files under `test/`, `tests/` or
`__tests__/`, and Python `test_*.py` or `*_test.py`. Test helpers (`fake-*`,
`testing/`, `fixtures/`) and Markdown files count as neither source nor test.
Deleting source needs no test.

For a mechanical change only (a rename, a move, formatting, generated code),
add one line to the pull request description:

```text
Mechanical change: <a reason of at least three words>
```

The job then passes, reports each waived problem as a warning, and shows the
line and the waived problems in its summary. The line does not waive the map
rule: a rename or a move updates the paths in the map. Run
`PR_BODY="$(cat body.md)" node scripts/sync-guard.mjs origin/main HEAD` to see
the result before pushing.

## Cut a release

Release only after the intended product behavior and installation have been
reviewed. A green skeleton build is not a completed product release.

1. Change `packages/bellox/package.json` to the intended version, update the
   lockfile, and merge the version change through a green, reviewed pull request.
2. Tag that reviewed commit with `v` followed by the exact package version, then
   push the tag. For example, package version `0.1.0-next.1` requires tag
   `v0.1.0-next.1`. To release only on GitHub, set the repository Actions variable
   `RELEASE_GITHUB_ONLY_TAG` to the tag name before pushing. Only that tag push
   skips the npm job. Manual runs ignore this variable.
3. Alternatively, run the **Release** workflow manually. A dry run can use a
   branch or a matching version tag. To publish, select the existing matching
   version tag and disable `dry_run`. A branch cannot be published through manual
   dispatch. Manual dispatch becomes available after the workflow is on `main`.
   If a GitHub release for that tag already exists, the run keeps it unchanged
   and only publishes to npm, as described below.
4. Check the GitHub release assets and npm publication result. Install the exact
   released version in a clean environment before announcing it.

The preparation checks the tag against the package version and runs the checks.
`npm run pack:check --workspace bellox -- --keep "$PWD/artifacts"` then packs
`bellox` once, installs that exact file into a clean prefix, runs it, and writes
`SHA256SUMS` from the bytes it ran. Every later step verifies that checksum
before it uses the file, so a second pack with different output cannot take the
tested file's place. The GitHub release receives this tarball and `SHA256SUMS`.
The npm job downloads both back from the GitHub release, verifies the checksum,
installs and runs the tarball from a clean prefix again, and publishes that file.
Pre-release versions use npm's `next` tag and GitHub's pre-release flag; stable
versions use `latest`.

On pull requests, the Release workflow exercises preparation and artifact creation
without creating a Git tag, GitHub release, or npm publication. Manual dry runs
also stop before those external effects. No npm secret is needed for these checks.

## Publish an existing release to npm

If `NPM_TOKEN` was missing or the tag push skipped npm, you can publish later
from the same GitHub release.

1. Add the `NPM_TOKEN` secret if it is missing.
2. Run the **Release** workflow manually on that release's tag, with `dry_run` off.

The run repeats the preparation checks, finds the existing GitHub release and
keeps it unchanged, then publishes the release's own `bellox-<version>.tgz` after
its `SHA256SUMS` check and a clean-prefix installation pass. Re-running a failed
npm job works the same way. The tarball comes from the GitHub release, not from
the run's 7-day workflow artifact, so there is no time limit.

Limits:

- The release must still have its original `bellox-<version>.tgz` and
  `SHA256SUMS` assets. The run fails if either is missing or they do not match.
- npm receives the GitHub release's tarball. The tarball the new run builds is
  only checked; it is not published or attached.
- The npm provenance statement names the new run and the tag's commit. Do not
  move a tag after its release, so that this commit stays the one the tarball was
  built from.
- npm accepts each version once. A run for a version that is already on npm fails
  at the publish step and changes nothing.
- A run never replaces an existing release's assets. To rebuild a release's
  assets, delete that GitHub release (keep the tag) before running the workflow.
