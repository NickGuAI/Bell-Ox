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
                                           → npm gets the release's own tarball (when token is set)
```

The `bellox` pre-release package contains the native default path
(`packages/bellox/src/native/`), the imported command line tool and daemon, and
the BellOx modules listed below. It contains no sync server and starts none. The
private root package manages workspaces under `packages/*` and is never
published.

The current candidate has been built, exercised by targeted unit tests and
packed; target acceptance has begun. The rows below describe test coverage,
not a claim that every matrix cell or the complete real-user journey has
passed. Real desktop behavior and public installation remain unproved.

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
| b. Runtime import: command line tool and daemon | `packages/bellox/src/agent/`, `packages/bellox/src/agentContext/`, `packages/bellox/src/agy/`, `packages/bellox/src/api/`, `packages/bellox/src/automations/`, `packages/bellox/src/capabilities/`, `packages/bellox/src/claude/`, `packages/bellox/src/codex/`, `packages/bellox/src/commands/`, `packages/bellox/src/contextWindow/`, `packages/bellox/src/credentialPool/`, `packages/bellox/src/daemon/`, `packages/bellox/src/gemini/`, `packages/bellox/src/modules/`, `packages/bellox/src/parsers/`, `packages/bellox/src/resume/`, `packages/bellox/src/sandbox/`, `packages/bellox/src/sessionProtocol/`, `packages/bellox/src/testing/`, `packages/bellox/src/ui/`, `packages/bellox/src/usage/`, `packages/bellox/src/userSafeguard/`, `packages/bellox/src/utils/`, `packages/bellox/src/voice/`, `packages/bellox/scripts/` | On every OS/Node matrix entry: lint and types of the imported runtime and of the BellOx modules beside it; the runtime's Vitest suites, including BellOx's home rules (only `$BELLOX_HOME_DIR` or `~/.bellox`, never a HappyHerd home, children and the daemon keep it); the modules' node:test suites; the build of runtime and modules, without a server. From the packed tarball, `npm run pack:check` runs the server-free check in row k. Default package without a server. Portable path, home, fake-executable and PTY fixtures run on every host; quoted Commander paths round-trip and the packaged ripgrep fallback preserves JSON stdout. Skill frontmatter accepts native checkout line endings, and usage fixtures await both duplicate enqueue writes before cleanup; scheduled-recovery fixtures await real cron operations and drain reconciliation before resetting their homes. Exec-history and real-PTY fixtures await their actual completion and cleanup. Daemon-resume fixtures explicitly model exited and live saved PIDs while exercising the real duplicate-session guard. The packed-home filesystem guard uses an escaped Node preload path on every host. Windows provider discovery resolves executable paths without starting PowerShell or a provider. Queued credential refreshes stay expired after the callback timeout, even when wall time is behind the stored deadline. Windows exclusions apply only to the POSIX contracts named in Known gaps. | `packages/bellox/src/legacyCompatibility.test.ts`, `packages/bellox/src/distribution.test.ts`, `packages/bellox/src/agentContext/commanderContext.test.ts`, `packages/bellox/src/modules/ripgrep/index.test.ts`, `packages/bellox/src/api/apiSession.test.ts`, `packages/bellox/src/credentialPool/codexAuth.test.ts` |
| b. Runtime import: control agent | `packages/happyherd-control-agent/`, `packages/happyherd-control-agent/src/test-support/` | On every OS/Node matrix entry: lint, types after wire builds, 13 offline Vitest suites for API/auth/session/RPC, CLI commands, config, credentials, output and fixture-home isolation; home expansion uses native path separators and preserves explicit overrides; CJS/ESM/type builds and private artifact checks. | `packages/happyherd-control-agent/src/` |
| b. Runtime import: server pair | `packages/happyherd-server/`, `packages/happyherd-server-self-host/` | On every OS/Node matrix entry: lint and types of the sync server, its Vitest suites including local-file access restrictions, attachment downloads and project-avatar activation/downloads on Windows, with the upstream PGlite adapter patch applied, the self-host launcher's tests, the Node build of the API-only server file and the internal artifact checks. | `packages/happyherd-server/sources/`, `packages/happyherd-server-self-host/index.test.cjs` |
| b. Runtime import: wire | `packages/happyherd-wire/` | On every OS/Node matrix entry: lint and types, the unchanged offline Vitest schema/protocol suites, CJS/ESM and declaration builds, and internal artifact checks. The existing BellOx packed-install check still runs. | `packages/happyherd-wire/src/` |

### c. Terminal first run

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| c. Account identity and recovery | `packages/bellox/src/terminalSetup/` | On every OS/Node matrix entry: recoverable signed account creation, same-account restore, stable per-machine keys and token refresh, interrupted-enrollment retry, wrong-account/server and malformed-key refusal, and home-scoped locked settings updates that retain concurrent machine changes. Malformed private home JSON returns a safe error without its parser cause. Linux/macOS also check private recovery and credential file modes. No setup command reaches this code any more; the built-CLI PM fixture uses it for explicit runtime feature tests. These fixtures do not prove an installed package or live provider. | `packages/bellox/src/terminalSetup/identity.test.ts`, `packages/bellox/src/persistence.test.ts` |
| c. Native setup | `packages/bellox/src/native/`, `packages/bellox/bin/` | Offline Vitest tests check that the launcher sends bare `bellox`, bare `bellox setup`, `setup --independent`, `pm send`, `hub watch` and every `worker` action to the native modules without loading the legacy entry, and keeps other commands and literal arguments. With a fake `gwscli` and provider, setup fills the Hub template, saves OldBlue and reuses every resource on retry; finishes a partly filled Hub; recovers a lost create response into the same Hub and refuses a second create; never replaces a missing saved resource or switches accounts; keeps damaged records and unknown unfinished Docs; adopts one existing filled Hub; refuses duplicate folders; and runs one setup at a time. Command tests cover distinct OldBlue and PM sessions, retries without new turns, busy locks, unchanged malformed or symlinked records, bounded stdin, and help without state or provider access. Google's CLI is installed only when missing, an existing sign-in is reused and a different account is refused; setup installs the Hub-check schedule without running a pass, then the memory jobs' block: one block per BellOx home with the daily observe and the weekly reflect, read back unchanged by a second run, refreshed in place when Node, BellOx or `PATH` moved, refused when edited or duplicated or on Windows, and its two lines run through `/bin/sh` with a stand-in Node and only four variables; a failed memory schedule keeps the Hub link and exits 1; `oldblue status\|show` and `pm list\|show` read only the selected home's saved records and refuse links and damaged state. OldBlue's handover instructions are shared by native setup and Projects comments. | `packages/bellox/src/native/launcher.test.ts`, `packages/bellox/src/native/setup.test.ts`, `packages/bellox/src/native/command.test.ts`, `packages/bellox/src/native/authGoogle.test.ts`, `packages/bellox/src/native/watchSetup.test.ts`, `packages/bellox/src/native/memorySchedule.test.ts`, `packages/bellox/src/native/roleCommands.test.ts`, `packages/bellox/src/native/onboarding.test.ts` |
| c. Terminal first run | `packages/happyherd-control-agent/src/terminalAuth/` | On every OS/Node matrix entry: account-control approval validates canonical request keys and matching account ownership, reuses the encrypted response contract, bounds login polling, refuses invalid responses, and hides transport details in errors. `bellox machine auth approve` reaches it through the router; see [Terminal account-control approval](#terminal-account-control-approval). | `packages/happyherd-control-agent/src/auth.test.ts`, `packages/happyherd-control-agent/src/terminalAuth/approve.test.ts`, `packages/bellox/src/commands/machine.test.ts` |
| c. Terminal pairing | `packages/bellox/src/terminalPairing/` | On every OS/Node matrix entry, two synthetic account machines exercise the real daemon pairing state through a fake authenticated catalog and RPC transport. The Vitest unit tests prove exact target identity, account isolation, expiry, cancellation, replay and collision refusal, bounded RPC waiting, malformed-input rejection, and original-request receipt recovery after a lost response. Existing wire schemas and daemon expiry/receipt owners remain unchanged. Check/confirm clients and the command handler are covered, and `bellox machine pair check` and `confirm` reach them through the router; two physical machines or installed commands are not proven. | `packages/bellox/src/terminalPairing/index.test.ts`, `packages/bellox/src/commands/machine.devicePairing.test.ts` |
| c. Terminal setup | `packages/bellox/src/terminalSetup/`, `packages/bellox/src/commands/` | `routing.test.ts` runs the built entry and the public launcher: the retired service setup options exit 2 with a retirement message and leave private state unchanged, and `setup --help` describes the native setup while the `google-workspace`, `github` and `ticktick` setups keep their own help. `server.test.ts` remains from the server module: shutdown and signal-handler cleanup with fake children. No setup command starts a server or creates an account. | `packages/bellox/src/terminalSetup/server.test.ts`, `packages/bellox/src/terminalSetup/routing.test.ts` |

### d. Data policy

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| d. Client endpoint defaults | `packages/bellox/src/api/`, `packages/happyherd-control-agent/src/` | On every OS/Node matrix entry, fresh or malformed-settings BellOx homes use the bundled loopback API and web endpoint; saved and explicit environment endpoints remain selectable. The control client and its full smoke suite use the same local default. | `packages/bellox/src/configuration.dataPolicy.test.ts`, `packages/happyherd-control-agent/src/config.dataPolicy.test.ts`, `packages/happyherd-control-agent/src/config.test.ts`, `packages/happyherd-control-agent/src/cli-smoke.test.ts` |
| d. Data policy | `packages/happyherd-server/sources/app/monitoring/`, `packages/happyherd-server/sources/storage/`, `packages/happyherd-server/sources/modules/`, `packages/bellox/src/dataPolicy/`, `packages/bellox/src/api/` | On every OS/Node matrix entry, server metrics require exact `BELLOX_METRICS=1`: disabled collection constructs no collectors, reads no labels, runs no metric queries, monitoring hooks, summary or Redis-lag timers, and opens no metrics listener. Health routes remain available; explicit opt-in and timer cleanup work. Redis requires an explicit destination. On every OS/Node matrix entry, importing the server library does not initialize storage; startup selects local PGlite before loading storage and preserves an explicit provider. Fake-network tests prove local/selected GitHub completion redirects, explicit RevenueCat project selection, inactive default GitHub clients/avatar transfer and local file storage without a MinIO client or bucket probe. Offline tests cover attachment-origin selection, default refusal of external blob transfers, exact-origin server auth and disabled redirects. Broader data policy is pending; see `docs/DATA.md`. | `packages/happyherd-server/sources/app/monitoring/metrics2.policy.test.ts`, `packages/happyherd-server/sources/app/monitoring/metrics.test.ts`, `packages/happyherd-server/sources/app/api/socket.metrics.spec.ts`, `packages/happyherd-server/sources/app/api/utils/enableMonitoring.spec.ts`, `packages/happyherd-server/sources/index.defaults.spec.ts`, `packages/happyherd-server/sources/app/api/routes/connectRoutes.redirects.spec.ts`, `packages/happyherd-server/sources/app/api/routes/voiceRoutes.test.ts`, `packages/happyherd-server/sources/app/github/githubConnect.dataPolicy.spec.ts`, `packages/happyherd-server/sources/modules/github.defaults.spec.ts`, `packages/happyherd-server/sources/storage/files.defaults.spec.ts`, `packages/bellox/src/dataPolicy/attachmentDestination.test.ts`, `packages/bellox/src/api/apiSession.test.ts` |
| d. Data policy: explicit actions | `packages/bellox/src/commands/`, `packages/bellox/src/ui/`, `packages/bellox/src/codex/`, `packages/bellox/src/voice/`, `packages/bellox/src/api/`, `packages/bellox/src/archive/` | Offline fakes cover explicit setup selection with no Google adapter call until selected, provider-token uploads, OAuth destinations, local logs unless opted in, lazy configured MCP connections and voice-install triggers. Archive diagnostics stay local and JSON output remains one document even with remote logging opted in. Broader data policy is pending; see `docs/DATA.md`. | `packages/bellox/src/commands/setup.dataPolicy.test.ts`, `packages/bellox/src/commands/setup.test.ts`, `packages/bellox/src/commands/connect.accounts.test.ts`, `packages/bellox/src/commands/connect/oauth.dataPolicy.test.ts`, `packages/bellox/src/ui/logger.dataPolicy.test.ts`, `packages/bellox/src/codex/happyherdMcpStdioBridge.dataPolicy.test.ts`, `packages/bellox/src/voice/localVoiceService.test.ts`, `packages/bellox/src/api/api.test.ts`, `packages/bellox/src/archive/router.test.mjs` |
| d. Data policy: usage reporting | `packages/bellox/src/api/`, `packages/bellox/src/usage/`, `packages/happyherd-server/sources/app/api/socket/` | Offline fake transports prove usage reports require exact opt-in at the CLI and server; default settings do no usage restore, queue, storage or relay work; stored backlog stays untouched across reconnects; normal messages and local accounting callbacks continue. Enabled reporting retains durability and idempotent retries. Other data-policy changes and the full fresh-home network round remain pending. | `packages/bellox/src/api/apiSession.test.ts`, `packages/happyherd-server/sources/app/api/socket/usageHandler.integration.spec.ts`, `packages/happyherd-server/sources/app/api/socket/usageHandler.spec.ts` |
| d. Push opt-in | `packages/bellox/src/api/`, `packages/bellox/src/dataPolicy/`, `packages/happyherd-server/sources/app/push/`, `packages/happyherd-server/sources/app/api/routes/` | Recording fakes prove push is disabled by default in CLI and server, including existing device tokens and direct sender calls; exact opt-in retains session-event routing, direct fallback and Expo payloads. Default dispatch skips presence and token queries. Other data-policy changes and the full fresh-home network round remain pending. Coverage includes: the default CLI has no push dependency, and a separately built push module loads only with the exact push opt-in. | `packages/bellox/src/dataPolicy/pushNotifications.test.ts`, `packages/happyherd-server/sources/app/api/routes/pushRoutes.spec.ts`, `packages/happyherd-server/sources/app/push/pushDispatch.spec.ts`, `packages/happyherd-server/sources/app/push/pushSend.spec.ts`, `packages/bellox/src/api/optionalIntegration.test.ts` |

### e. Google route and Drive folder

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| e. Google route and Drive folder | `packages/bellox/src/google/` | Calls run only as the checked account; gwscli is found on PATH as npm installs it on each system; its errors become typed results; no prompt can hang a call, and a call past its time limit stops; flags are passed one by one. The managed BellOx folder is found, adopted or created once per account, reused by its saved ID, never chosen between two matches, and its record is readable only by its owner. Trash uses the shared sign-in and checked account, accepts an empty success response, and preserves access, missing-file, rate-limit and approval errors. `bellox setup google-workspace` installs gwscli with npm, counts it ready only when gwscli names the signed-in account, and signs in once for every command BellOx runs, giving `--credentials` to `gwscli auth setup` by full path. A test pins that sign-in list, the credentials permission check `drive get_file_permissions` included, and checks that it holds every Google command the source calls. `bellox integration list`, and `check` without a name, check Google Workspace alone: they run neither gh nor ticktick, read no account settings, and count it ready without gh or TickTick. `bellox drive`, renamed from `context-folder`, keeps that folder through the adapter in the BellOx home: it runs nothing without a chosen account, saves the account only on success, lists duplicates without saving, and names the setup step when gwscli is missing or signed out; its fake gwscli sits on PATH as npm places it on each system, and the router, the hints, agent guidance, every credentials file and `docs/CREDENTIALS.md` name only `bellox drive`. `readGoogleSelection` gives other commands the saved account and folder with their record, `not-set-up` before the first save, and `failed` for a damaged record, which it leaves in place. | `packages/bellox/src/google/gwscli.test.mjs`, `packages/bellox/src/google/workspace.test.mjs`, `packages/bellox/src/google/managedFolder.test.mjs`, `packages/bellox/src/commands/setup.test.ts`, `packages/bellox/src/commands/drive.test.ts` |

### f. Roles, skills, Hub

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| f. Native Hub watch | `packages/bellox/src/native/` | Offline Vitest tests with fake Google, provider and crontab boundaries check one PM and tab per Project and their reuse for later comments, one accepted worker and one reply; recovery of a posted reply whose response was lost, without resending; no replay of an uncertain reply and no trust in a forged marker; skipped agents' posts, resolved threads and detached comments; no acceptance or completion answer when the PM refuses its worker's result, with a failure notice when safe; serialized passes; a stop when the source comment changes; `--once` without scheduling; and a crontab install that keeps other entries, quotes paths, reads the result back, reuses its entry and fails closed on unreadable crontabs, invalid paths or a different existing entry. Further tests cover display-name access for both API author shapes, every leading agent marker, refusal of credentials and local paths in replies, the Projects overview link and Project page, and a crontab block that keeps other jobs and refuses changed settings. Hub recovery tests cover a first-time Hub that still answers its first comment, tab recovery only from the original Hub context and a matching local PM, old answered posts recorded without replay, held follow-ups whose destination was lost, and no duplicate PM for an unbound existing project. Recovery holds stay with the affected thread, tab or Project while unrelated work continues; ordinary notes and unassigned tabs are skipped without requests or errors. | `packages/bellox/src/native/delivery.test.ts`, `packages/bellox/src/native/watch.test.ts`, `packages/bellox/src/native/deliveryGoogle.test.ts`, `packages/bellox/src/native/deliveryPage.test.ts`, `packages/bellox/src/native/watchSchedule.test.ts`, `packages/bellox/src/native/hubRecovery.test.ts`, `packages/bellox/src/native/hubRecoveryIntake.test.ts` |
| f. Native sessions and workers | `packages/bellox/src/native/` | Offline Vitest tests with fake provider processes check read-only Codex turns fed on stdin that resume only the saved thread and refuse another; bounded, sanitized output and time limits; Codex desktop naming through the app server, paginated history checks, saved sessions kept when naming fails, and no claim of desktop visibility; and `worker start`, `result` and `accept`: fresh read-only direct workers, results saved after exit and delivered once to the same PM, explicit acceptance, no rerun after a timeout, idempotent retries, task and PM locks, shell-free HappyHerd launches with bounded waits, private result files and bounded UTF-8 briefs. Further tests cover Claude Code turns and direct workers that resume only the exact saved session; provider selection bound to each saved record, without fallback; Codex roles through the app server; each role's own bounded memory, its safe outcome records and queued backup; native CPU and memory admission; the SSH route, which returns once to the original PM and never retries an uncertain run; and the Cowork plugin file and connector, which send only with consent and never create a session. Worker results return to the saved PM in its saved engine: older records count as Codex, and a changed PM engine is refused without dispatch. Lock tests cover exclusive ownership, interrupted owners and concurrent reclaimers: Linux abstract UNIX guards (Node 20.8+) and macOS loopback guards, refusal of live or uncertain owners, safe legacy migration and preserved pending-operation records. A recovered lock never authorizes replay of an uncertain action. | `packages/bellox/src/native/codex.test.ts`, `packages/bellox/src/native/desktop.test.ts`, `packages/bellox/src/native/sessions.test.ts`, `packages/bellox/src/native/codexWorker.test.ts`, `packages/bellox/src/native/happyherdWorker.test.ts`, `packages/bellox/src/native/workerCommand.test.ts`, `packages/bellox/src/native/claude.test.ts`, `packages/bellox/src/native/claudeProvider.test.ts`, `packages/bellox/src/native/claudeWorker.test.ts`, `packages/bellox/src/native/provider.test.ts`, `packages/bellox/src/native/providerCodex.test.ts`, `packages/bellox/src/native/roleMemory.test.ts`, `packages/bellox/src/native/memoryBackup.test.ts`, `packages/bellox/src/native/nativeMemoryFlush.test.ts`, `packages/bellox/src/native/nativeMemoryOutcome.test.ts`, `packages/bellox/src/native/nativeMemoryStore.test.ts`, `packages/bellox/src/native/resource.test.ts`, `packages/bellox/src/native/remoteAgent.test.ts`, `packages/bellox/src/native/remoteTransport.test.ts`, `packages/bellox/src/native/remoteWorker.test.ts`, `packages/bellox/src/native/coworkPlugin.test.ts`, `packages/bellox/src/native/workerBinding.test.ts`, `packages/bellox/src/native/lock.test.ts`, `packages/bellox/src/native/lockProcess.test.ts` |
| f. Owner project preferences | `packages/bellox/src/native/` | The delivery fixtures describe owner-only scope, PM briefing and review, repeat delivery, handover and excluded messages. They do not establish live Google or provider behavior. | `packages/bellox/src/native/delivery.test.ts` |
| f. Project managers | `packages/bellox/src/pm/` | The shipped PM role equals roles/project-manager.md, uses the Project ID and preserves existing role and memory files. The role roster and Hub header use the Project name followed by PM; reply labels use one dashed -agent: token and the PM returns the answer-body envelope without posting a second reply. Unicode/punctuation labels match the Python watcher; repeated polls do not double-post or double-prefix. PM creation binds a persistent session to its Project and memory role, creates and verifies its Hub tab, and records it for the watcher. List/show read the same records; removal archives the session and workers, disables tab routing and retains memory and discussion. Built-CLI tests exercise the default Hub reader, real account/project and daemon client routes against loopback stand-ins, Project/Docs permission failures, one provider process, and retained memory; unsupported providers fail before PM effects, while codex and claude remain supported. A scripted PM provider answers a real watcher request; only the watcher posts, and the next poll recognizes it. No PM command posts a comment reply. Stand-ins also cover unfinished-Hub refusal and damaged-record hints, partial failures, gwscli readback, active-only roster and locks. | `packages/bellox/src/agentContext/projectManager.test.ts`, `packages/bellox/src/pm/records.test.ts`, `packages/bellox/src/pm/sessions.test.ts`, `packages/bellox/src/pm/hub.test.ts`, `packages/bellox/src/pm/command.test.ts`, `packages/bellox/src/pm/router.test.ts`, `packages/bellox/src/pm/built-cli.test.ts` |
| f. Project-manager records | `packages/bellox/src/pm/` | Shared PM records are written atomically under the BellOx home. The watcher reader returns active managers only; incomplete and removed records remain available for inspection, and memory stays untouched. Tests cover deterministic ordering, strict record and path validation, damaged JSON, symlink refusal, exclusive lifecycle locks, and partial creation/removal. | `packages/bellox/src/pm/records.test.ts` |
| f. Roles, skills, Hub | `packages/bellox/hub/` | The imported Python watcher keeps its bounded polling, start boundary, shared seen state, retry IDs, tab routing and agent-label skip. Google calls use gwscli: the selected account is checked before one Docs read with comments; bad accounts, malformed content and failed calls cannot dispatch. Runtime commands use bellox, the coordinator label is OldBlue, and the default state folder is separate from HappyHerd; all external commands are faked. The runtime watcher resolves the actual shared Projects tab to existing account OldBlue by read-only lookup, after the author/open-thread/agent checks; absent or ambiguous routes cannot send. One watcher posts OldBlue-agent replies, preserving pending/retry identities and per-project PM routes; synthetic Python and Node bridge tests cover refusals, lost responses and repeated polls. Pending OldBlue requests pin the selected tab ID: same-anchor replacement, rename and missing identity cannot redispatch or post, while an unchanged tab recovers across send, answer and outbox retries. The npm package contains the watcher without its tests or Python caches; see [Hub jobs](#hub-jobs). `bellox hub ensure`, which `bellox setup` runs, copies the Hub template once the BellOx Drive folder is chosen: one Google Doc named BellOx Hub with the tabs README, Projects and Global Rules, its text the same as `hub/template`, through the Google adapter as the checked account, against a fake gwscli. A second run keeps it and copies nothing; a Hub already in the folder is recorded and kept, and two are listed with neither picked; a damaged record stops setup with its path and stays as it is; a Hub in the trash is kept; a copy whose tabs were not all filled in is finished by the next run, never copied again. `bellox hub show` prints the recorded Hub through the router without a Google call, and exits 2 until a finished Hub is recorded. `bellox oldblue ensure` reaches the daemon's Assistant bootstrap, which starts OldBlue once with the generic role folder `commanders/oldblue` instead of a Commander and reuses it on every later call; with no daemon it says how to start one. | `packages/bellox/hub/tests/test_watch_comments.py`, `packages/bellox/hub/tests/test_watch_runtime.py`, `packages/bellox/src/commands/hubWatch.test.ts`, `packages/bellox/src/commands/hubWatchRuntime.test.ts`, `packages/bellox/test/hub-package.test.mjs`, `packages/bellox/src/google/hub.test.mjs`, `packages/bellox/src/commands/hub.test.ts`, `packages/bellox/src/commands/setup.test.ts`, `packages/bellox/src/agentContext/oldBlue.test.ts`, `packages/bellox/src/commands/oldblue.test.ts`, `packages/bellox/src/index.oldblue.test.ts` |

### g. Who may trigger

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| g. Who may trigger | `packages/bellox/hub/` | The watcher reads the README display-name list each run, defaults to the signed-in owner, delivers allowed authors only, applies additions and removals on the next run, excludes denied posts from thread context, and preserves agent-label skipping and retry identities. Missing author names cannot dispatch. `bellox access list` gives that list through the router with a fake gwscli, by the same rules as the watcher's `allowed_authors`, checked case for case against it in Python. `bellox access sync` adds each person mentioned with @ on the README tab once, tables included and suggestions left out, as new lines after the list's last one; a mention on another tab adds nobody; it adds nobody to an empty list, a person removed from the list stays removed, and it keeps one schedule tagged `bellox-access-sync` against a stand-in daemon. | `packages/bellox/hub/tests/test_watch_comments.py`, `packages/bellox/src/google/access.test.mjs`, `packages/bellox/src/commands/access.test.ts` |

### h. Memory

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| h. Memory | `packages/bellox/src/memory/` | HappyHerd's memory observer and reflector, shipped in `packages/bellox/memory/` with a Claude Code harness added, pass their own tests with the oldest and the newest Python on Linux and macOS, and the package ships them without tests or Python caches; see [Memory jobs](#memory-jobs). A role folder has the shape the scripts and the session loader read and holds no persona; existing memory is kept and links are refused; the unchanged reflector accepts BellOx role folders as its roster. `bellox memory` lists and shows each role's memory and runs the two jobs on the BellOx home. On every OS/Node matrix entry, the scope test on the unchanged session loader: a project manager's session loads its own Project's memory and not another Project's or OldBlue's, OldBlue's session only OldBlue's, and a session without a role none; the daemon starts a fresh side chat, a worker or reviewer, without its parent's role. A schedule names its role with `--role`. | `packages/bellox/memory/tests/test_memory_observer.py`, `packages/bellox/memory/commander-memory-cleanup/tests/test_memory_reflector.py`, `packages/bellox/memory/commander-memory-cleanup/tests/test_skill_contract.py`, `packages/bellox/test/memory-package.test.mjs`, `packages/bellox/src/memory/roles.test.mjs`, `packages/bellox/src/memory/jobs.test.mjs`, `packages/bellox/src/commands/memory.test.ts`, `packages/bellox/src/agentContext/roleMemoryScope.test.ts`, `packages/bellox/src/daemon/run.resume.test.ts`, `packages/bellox/src/commands/automationRole.test.ts` |

### i. Drive backup

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| i. Drive backup | `packages/bellox/src/backup/` | Snapshot packing preserves allowed UTF-8 state byte for byte, records sizes and SHA-256 hashes, and verifies the full archive. Credentials, keys, caches, logs, unknown files, links and recognized secret content cannot enter a snapshot. Corruption, missing content, unsafe paths, duplicate names, incomplete roles and size limits are checked on every OS/Node matrix entry. The home `credentials.key` is excluded. The durable background queue uploads through the managed Drive folder, retries without blocking local work, resumes after restart, reconciles lost replies by checking bytes, and refuses account changes, duplicate folders and corrupt jobs. Awaited shutdown drains accepted captures, uploads, receipts and failure writes before cleanup; status reads create no folders. Fake Drive round trips prove restore checks every file before writing, refuses damaged or partial snapshots and unsafe paths, requires explicit overwrite, preserves unrelated state and rolls back failed publication. Rollback fault injections match canonical paths through directory aliases on every system; unavailable hard links are refused before destination changes. Retention keeps ten owned snapshots by default (configurable), rechecks metadata, preserves unowned or changed files, and retries failed trash operations. Backup handlers cover durable enqueue, read-only listing, checked restore and offline status with typed text/JSON results. `now` uploads once in its own process; a failed upload stays queued and the daemon's worker uploads it later as the saved account. An upload lock keeps one uploader per home, and a lock whose holder died is taken over. `now`, `list` and `restore` use setup's saved account and name a missing or damaged selection. `bellox backup` in the router passes its arguments through: help, offline `status`, and `setup-required` or `selection-damaged` before anything is captured. | `packages/bellox/src/backup/snapshot.test.mjs`, `packages/bellox/src/backup/queue.test.mjs`, `packages/bellox/src/backup/restore.test.mjs`, `packages/bellox/src/backup/command.test.mjs`, `packages/bellox/src/backup/worker.test.mjs`, `packages/bellox/src/index.backup.test.ts` |

### j. CPU and memory protection

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| j. CPU and memory protection | `packages/bellox/src/resourceGuard/` | Unrelated pre-spawn rejection and continuity tests use fixed under-limit readings, with default settings supplied by the pre-spawn fixture, while exercising the real admission policy; policy boundaries on all three platforms; per-admission settings and override; serialized sampling through launch; typed local HTTP, CLI JSON and control-agent refusals. Fake macOS readings cover reclaimable cache, overload and parser failure; each CI host's real sampler memory passes with idle CPU injected. See [Resource guard](#resource-guard). | `packages/bellox/src/resourceGuard/index.test.mjs`, `packages/bellox/src/daemon/resourceGuard.test.ts`, `packages/bellox/src/daemon/run.preSpawn.test.ts`, `packages/bellox/src/daemon/run.resume.test.ts`, `packages/bellox/src/daemon/hostResourceUsage.test.ts`, `packages/bellox/src/daemon/controlServer.resourceGuard.test.ts`, `packages/bellox/src/commands/machine.resourceGuard.test.ts`, `packages/happyherd-wire/src/resourceGuard.test.ts`, `packages/happyherd-control-agent/src/control.test.ts`, `packages/happyherd-control-agent/src/machineRpc.test.ts` |

### k. Clean-machine run

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| k. Clean-machine run | `scripts/` | Ported to the server-free package. On Linux, macOS and Windows with Node 26: source and built-checkout `npm ci`, then global tarball installation with lifecycle scripts, leave the temporary home untouched. The installed CLI runs version/help/doctor with the repository removed from PATH; Node filesystem writes are restricted to its own home. The documented global install uses `--foreground-scripts`: with Prisma engine downloads blocked, the server-free package installs and requests no engine. Uninstall removes the package and command shim. | `scripts/clean-install.mjs`, `scripts/clean-install-copy.test.mjs`, `scripts/clean-install-guard.test.mjs`, `scripts/prepare-server.test.mjs` |
| k. Default package without a server | `packages/bellox/scripts/` | On every OS/Node matrix entry, `npm test` runs `test/runtime-package.test.mjs`: the default package has no bundled server and no engine preparation, and the local installer leaves the daemon alone unless the explicit legacy option asks it to restart one. `npm run pack:check` runs `packed-native-check.mjs`: a clean build removes stale output, the packed tarball installs with lifecycle scripts, contains no server or server dependencies, ships the native modules, answers version and native help, and creates no BellOx or HappyHerd home. | `packages/bellox/test/runtime-package.test.mjs`, `packages/bellox/scripts/packed-native-check.mjs` |
| k. End-to-end journey | `scripts/` | Ported to the default package. On Linux with Node 24, one run installs the packed default package in a clean prefix and temporary home and drives the installed CLI through offline Google, Codex and system-cron boundaries. Every runtime Node child keeps the write and network guards, and only the installed product creates BellOx state. | `scripts/e2e-journey.mjs`, `scripts/e2e-network-guard.test.mjs`, `scripts/e2e-native-codex.test.mjs`, `scripts/e2e-google.test.mjs` |

### l. HappyHerd side

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| l. HappyHerd side | – | Checked in the HappyHerd repository. | – |

### m. HTML artifacts

| Task point | Module folders | What CI proves | Tests |
| --- | --- | --- | --- |
| m. HTML artifacts | `packages/bellox/src/artifacts/` | vercel is found and checked (missing, too old, signed out) before anything runs; on Windows its `.cmd` shim gets only arguments that `cmd.exe` cannot misread. Publish makes a preview, never production, and keeps a local record; a new version keeps the comment state that a poll wrote meanwhile. Comments are returned once across polls, replies and resolves reach vercel unchanged, and a thread ID can never become an option. Launcher tests prove comments, replies and resolves use the saved project/team from neutral and unrelated linked folders; failures retain state, wrong targets are refused, and temporary contexts are cleaned up and isolated across concurrent calls. A team-only Vercel double proves every reply/resolve first inspects the exact thread and rejects missing or mismatched thread/project identity before writing, including closing replies. The `bellox artifact` commands print text or one JSON document, report each failure with a code, and exit 2 on wrong usage; `bellox artifact` in the router passes its arguments through and exits with the command's code. | `packages/bellox/src/artifacts/vercel.test.mjs`, `packages/bellox/src/artifacts/publish.test.mjs`, `packages/bellox/src/artifacts/comments.test.mjs`, `packages/bellox/src/artifacts/command.test.mjs`, `packages/bellox/src/artifacts/targeting.test.mjs`, `packages/bellox/src/index.artifact.test.ts` |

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
| o. UWA, agents' archive | `packages/bellox/src/archive/`, `packages/bellox/src/native/archiveDelivery.ts` | The separate module build emits the archive before its automatically discovered node:test files run. Offline HTTP fake GraphQL tests prove search, ask, answer, accept and show; evidence-bearing accepted answers survive fresh-client reuse with citations. Two repositories and broad/restricted fake credentials prove scope refusal, including injected foreign results. Tests cover private visibility, category and ID checks, comments/replies pagination, incomplete search, bounded work, safe failures, acceptance readback and no automatic write retries. The real credential store runs over fake Google, preserves safe archive errors and refuses missing/shared credentials before GitHub access. Separate public lookup tests prove read-only requests, dedicated credential use without an ambient fallback, public-only results and citations, bounded failures, and sensitivity refusals before credentials or HTTP. The Linux/macOS launch example composes the real Hub watcher and Google adapter with shared fake Workspace state and the archive clients: allowed request, miss/ask, evidence/accept, fresh reuse/citations, Workspace change request and human acceptance, agent-label skip, repository B isolation and public refusal. It runs with restricted and broad fake credentials; Windows explicitly skips this POSIX-watcher example while running client tests. Command tests exercise all six operations through real clients and fakes, strict bounded JSON input, explicit verification, named Google credential selection, public separation and local setup-required errors. Built-launcher tests prove registration, local help, safe JSON errors and no argument logging/auth/daemon/provider startup, including dev and remote-debug settings; see [UWA.md](UWA.md). Native-controller offline regression additionally covers per-project owner approval, exact source/customer/original PM binding, real native Worker receipts and same-PM evidence review, citations/reuse, unchanged default delivery, two-repository refusal, revocation, lost-write deduplication and evidence changes. Supported owner commands are exercised without guessed IDs or receipt edits. The real credential store uses the selected Google folder, refuses account/folder drift or missing/shared storage without provisioning, and identity checks run again on resume. Tests cover explicit same-customer cross-project reuse, mention/notification refusal, fields-only Workers and unchanged ordinary delivery. Delta tests cover owner-enabled holds across watcher cycles, ticket grants without raw source/IDs, revoked or changed bindings, malformed configuration without plain-task notices, pre-write reporting, link/label injection and canonical question+answer citations. Named-topic delta cases exercise installed command/watch handlers, bound-owner proof, fixed projections without per-task grants, old-source exclusions, revocation, stale-binding visibility, identity checks and no duplicate asks after lost responses. This is not live installed acceptance; focused configuration skips the global build. | `packages/bellox/src/native/archiveDelivery.test.ts`, `packages/bellox/src/native/codexWorker.test.ts`, `packages/bellox/src/native/claude.test.ts`, `packages/bellox/src/native/delivery.test.ts`, `packages/bellox/src/archive/index.test.mjs`, `packages/bellox/src/archive/credentials.test.mjs`, `packages/bellox/src/archive/public.test.mjs`, `packages/bellox/src/archive/public-guard.test.mjs`, `packages/bellox/src/archive/launch.test.mjs`, `packages/bellox/src/archive/command.test.mjs`, `packages/bellox/src/archive/router.test.mjs` |

The [backup guide](BACKUP.md) describes the tested storage allowlist, queue,
retention, command handlers and restore limits, including the retention setting, which no command or flag sets yet.

## Local checks

Use a maintained Node.js release and its bundled npm. Development tooling needs
Node 20.19+, Node 22.13+, or Node 24+. Node 24 is recommended for this
candidate. The native CLI requires Node 20.8+ on Linux; macOS supports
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

## Wire runtime slice

`@happyherd/wire` is private and builds before `bellox`. Its imported `npm test`
script builds and runs all 17 Vitest suites under `src/`; the tests cover message
and session schemas, automation, commander context, credentials, device pairing,
provider metadata, queues, voice and workspace messages. `pack:check` verifies
its private package metadata and built CJS, ESM and type entry points using the
unchanged shared helper in `packages/bellox/scripts/check-internal-package.cjs`.
Only BellOx is installed from a tarball by the existing packed-install check.
The manifest maps unchanged files directly to pinned HappyHerd and lists each
BellOx adaptation; verification is in [PROVENANCE.md](PROVENANCE.md).

## Control-agent runtime slice

`happyherd-control-agent` is private and follows wire in workspace order, before
BellOx. Root typechecking builds wire first so clean installations resolve its
declarations. The unchanged default Vitest configuration runs 13 offline test
suites using mocked services and isolated fixture homes. Its separate
`test:integration` suite is preserved but not enabled: it requires upstream
development environments and real daemon/provider sessions absent from this
slice. The shared private-artifact check from the wire slice is reused, and
the existing BellOx tarball installation check still runs. `config.test.ts`
checks home expansion on each native CI platform; `config.paths.test.ts` also
covers bare tilde, normalization, preserving explicit absolute overrides and
Windows path semantics on every test host.

## Terminal account-control approval

The control-agent workspace discovers `src/auth.test.ts` and
`src/terminalAuth/approve.test.ts` through its ordinary Vitest test script on
the existing OS/Node matrix. Synthetic accounts and mocked HTTP responses prove
canonical request-key validation, token/secret ownership agreement, compatibility
with the existing encrypted approval payload, bounded login polling, invalid
response refusal, and errors that do not expose transport details. Missing or
invalid account-control credentials cannot approve a request.

Presentation checks match the complete approval command and confirm the QR
renderer is unused. Instruction checks exclude that command line so a valid
random request key containing `QR` cannot be mistaken for a QR instruction.

This slice exports the terminal approver and prints terminal login instructions.
`bellox machine auth approve` reaches the approver through the router
(`packages/bellox/src/commands/machine.test.ts`); these tests do not prove an
installed BellOx command or a live server/provider workflow.

## Server pair runtime slice

`happyherd-server` (the sync server) and `happyherd-server-self-host` (its
launcher and build) are private and build after wire, which the server imports.
`npm install` runs the root postinstall, the upstream patch that makes the
PGlite Prisma adapter pass Bytes columns as plain arrays, so the server's tests
run against the same adapter as upstream. The server's `npm test` runs its 44
Vitest suites: the session, machine, Project, feed, credential, attachment,
push and voice routes, the socket handlers, migrations, storage and monitoring,
with an in-memory PGlite database where one is needed. The self-host `npm test` runs the launcher's engine selection tests. Its
`build` compiles the server into one Node file, `dist/standalone.mjs`, with
esbuild instead of Bun, which CI and npm do not have; it applies the adapter
patch first and keeps upstream's check that the production summary timer is in
the output. `pack:check` checks the private metadata and the built file, schema
and migrations. Both packages are verified directly against pinned HappyHerd, with BellOx
adaptations listed in the manifest; see [PROVENANCE.md](PROVENANCE.md).

All four local-file storage tests run on every system, including Windows:
`publicLocalFilePath.spec.ts` checks access restrictions and native absolute
paths; `attachmentRoutes.spec.ts` checks owner downloads; `projectRoutes.spec.ts`
checks upload, explicit avatar activation, downloads and retained candidates.
The filesystem mocks map native paths back to slash-separated object refs,
and the expected public-file path uses native resolution. The routes themselves
are unchanged. The manifest records why these three test files differ from
pinned HappyHerd through the manifest mappings.

## Command line tool runtime slice

`packages/bellox` holds the imported HappyHerd command line tool and daemon
under the BellOx name, executable and home. `npm test --workspace bellox` runs
the runtime's Vitest suites (`src/**/*.test.ts`, `scripts/**/*.test.ts`), then
`scripts/run-module-tests.mjs`, which finds every `*.test.mjs` in the package
(the BellOx modules and package checks) and runs them with Node's own runner, then the
macOS capability check. The build bundles wire and the account-control code into
`dist/`, compiles the modules listed in `tsconfig.modules.json` to
`dist/<module>/`, and assembles the sync server in `vendor/server/`.

The root `pack:check` runs the internal workspace checks unchanged, then uses
`pack:check --workspace bellox -- --keep` in a fresh temporary directory. It
passes the verified archive to `npm run test:packed --workspace bellox` through
`BELLOX_TARBALL`, avoiding a second pack and prepack build. The two installed
checks retain separate clean prefixes and their existing assertions. The root
check refuses disabled lifecycle scripts and cleans up even when
`BELLOX_KEEP_TEST_DIR` is set. Standalone
workspace `--keep`/`--tarball` and explicit `BELLOX_TARBALL` behavior is unchanged.
`test:packed` is the server-free installed check (row k. Default package
without a server): it installs with lifecycle scripts into a clean prefix and an
empty home, checks the shipped native modules, the version and native help, and
fails if the package contains a server or server dependency, or if a BellOx or
HappyHerd home is created.

### Known gaps

| File (under `packages/bellox/` unless stated) | Test | System / change | Reason | Classification |
| --- | --- | --- | --- | --- |
| `src/claude/sdk/claudeExecutable.test.ts` | `reuses the local launcher resolver explicit executable override` | macOS: skipped | The resolved executable uses the canonical temp-folder path, not the fixture's alias. | Test environment: path expectation. |
| `src/daemon/run.resume.test.ts` | `reopens a cross-provider claude child with its own native identity and settings` | Failure observed on Linux / Node 26; all systems: spawn wait increased from 1 s to 10 s; test still runs | The probe did not observe the mocked spawn inside 1 s; every identity, setting, and resume assertion remains. | Possible product behavior: delayed reopen is not ruled out; busy-runner timing is the working explanation. |
| `src/daemon/run.resume.test.ts` | `reopens a cross-provider codex child with its own native identity and settings` | Failure observed on Linux / Node 26; all systems: same 1 s → 10 s wait; test still runs | The same parameterized reopen case exceeded the original wait. | Possible product behavior: delayed reopen is not ruled out. |
| `src/agentContext/defaultAssistant.test.ts` | `refuses the installer name %j before writing settings` (four quote/backslash/control-character cases) | All systems: skipped | These execute HappyHerd's native `install.sh` parser, which is outside the npm import. | Test environment / excluded upstream installer; not a BellOx npm-install check. |
| `src/daemon/processStatus.test.ts` | `finds no process for a thread ID, which kill(id, 0) accepts` | Inherited Linux-only case; omitted on macOS / Windows | Uses Linux `/proc/<pid>/task` and Linux thread-ID signaling semantics. | Test environment / Linux-specific behavior. |
| `src/daemon/controlClient.busyDaemon.test.ts` | `is cleared and replaced when its PID now names a thread of another program` | Inherited Linux-only case; omitted on macOS / Windows | Requires Linux `/proc` thread IDs. | Test environment / Linux-specific behavior. |
| `src/daemon/controlClient.busyDaemon.test.ts` | `by daemon stop when it names a thread of another program` | Inherited Linux-only case; omitted on macOS / Windows | Requires Linux `/proc` thread IDs. | Test environment / Linux-specific behavior. |
| `src/daemon/controlClient.busyDaemon.test.ts` | `by an upgraded daemon start when the old PID names a thread of another program` | Inherited Linux-only case; omitted on macOS / Windows | Requires Linux `/proc` thread IDs. | Test environment / Linux-specific behavior. |
| `src/modules/common/registerCommonHandlers.uploadFile.test.ts` | `reports permission failure without leaving a child artifact` | Inherited guard: non-root POSIX only; omitted for root and Windows | A chmod-based denied-write fixture needs POSIX permissions and a user who cannot override them. | Test environment: permission fixture. |
| `src/agentContext/commanderContext.test.ts` | `preserves a custom CLAUDE symlink that points away from canonical AGENTS.md` | Inherited early return on Windows | The fixture requires creating a POSIX-style symlink. | Test environment; Windows custom-symlink behavior is not proved. |
| `src/codex/utils/imageInput.test.ts` | `uses restrictive permissions for plaintext cache files on POSIX` | Inherited Windows early return after the image-count assertion | POSIX mode-bit assertions do not apply on Windows. | Test environment / platform permission model; Windows ACLs are not checked. |
| `scripts/test-capability-parent-lifetime.cjs` | Capability helper exits when its owner exits | Inherited macOS-only check; not applicable on Linux / Windows | The native capability helper is a Darwin executable. | Test environment / platform-specific helper. |
| `vitest.config.ts` | `integration-empty`, `integration-plan-mode`, `integration-authenticated` projects | All systems: excluded from ordinary `npm test` | Require provider executables/accounts or upstream development environments; CI is offline and uses fakes. | Test environment: real-provider behavior is not proved by this import. |
| `packages/happyherd-control-agent/src/cli-smoke.test.ts` | `all authenticated commands fail with auth error message` | Windows startup motivated a 30-second budget; test runs on all systems | Starts seven CLI subprocesses; keeps all authentication failure assertions. | Test environment: process startup time. |
| `src/claude/claudeLocal.test.ts` | `should initialize sandbox, wrap command, and cleanup on exit` | Windows: skipped | The OS sandbox backend supports Linux and macOS; the Windows path does not initialize or wrap a sandbox. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/claude/claudeLocal.test.ts` | `keeps an explicit native permission when wrapping local Claude in the OS sandbox` | Windows: skipped | The OS sandbox backend supports Linux and macOS; the Windows path does not initialize or wrap a sandbox. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/codex/codexAppServerClient.test.ts` | `wraps transport when sandbox is enabled` | Windows: skipped | The OS sandbox backend supports Linux and macOS; the Windows path does not initialize or wrap a sandbox. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/codex/codexAppServerClient.test.ts` | `starts a governed agent app-server with fail-closed policy and manifest-only tools` | Windows: skipped | The OS sandbox backend supports Linux and macOS; the Windows path does not initialize or wrap a sandbox. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/codex/codexAppServerClient.test.ts` | `does not launch a governed agent app-server when its OS sandbox cannot start` | Windows: skipped | The OS sandbox backend supports Linux and macOS; the Windows path does not initialize or wrap a sandbox. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/codex/codexAppServerClient.test.ts` | `resets sandbox on disconnect` | Windows: skipped | The OS sandbox backend supports Linux and macOS; the Windows path does not initialize or wrap a sandbox. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/claude/hookSettingsLaunch.test.ts` | `restores the directory deleted during sandbox wrapping before spawn` | Windows: skipped | The OS sandbox backend supports Linux and macOS; the Windows path does not initialize or wrap a sandbox. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/claude/hookSettingsLaunch.test.ts` | `cleans up an initialized sandbox and preserves the settings error if restoration fails` | Windows: skipped | The OS sandbox backend supports Linux and macOS; the Windows path does not initialize or wrap a sandbox. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/daemon/processStatus.test.ts` | `reads a live process command line and a start time no later than its launch` | Windows: skipped | Process identity uses POSIX ps; there is no supported native Windows identity backend. Parser and unavailable-identity checks still run. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/daemon/processStatus.test.ts` | `finds no process for an exited PID or an invalid PID` | Windows: skipped | Process identity uses POSIX ps; there is no supported native Windows identity backend. Parser and unavailable-identity checks still run. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/daemon/controlClient.busyDaemon.test.ts` | `is cleared and replaced when another program now holds its PID` | Windows: skipped | Requires POSIX ps identity and signal-based daemon control; other no-signal and state-preservation checks still run. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/daemon/controlClient.busyDaemon.test.ts` | `is cleared and replaced when a process started after its last state write holds its PID` | Windows: skipped | Requires POSIX ps identity and signal-based daemon control; other no-signal and state-preservation checks still run. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/daemon/controlClient.busyDaemon.test.ts` | ``while `daemon stop` still force-stops the identified daemon when it does not answer`` | Windows: skipped | Requires POSIX ps identity and signal-based daemon control; other no-signal and state-preservation checks still run. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/daemon/sessionLiveness.test.ts` | `keeps a real owner and backend live after SIGTERM until confirmed exit` | Windows: skipped | Windows terminates on SIGTERM instead of executing the POSIX handler and delayed shutdown acknowledgement. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/commands/credentials.test.ts` | `forwards SIGHUP to the real child, returns its signal exit code, and removes all listeners` | Windows: skipped | Windows force-terminates the child with SIGKILL semantics instead of the POSIX SIGHUP exit code; SIGINT/SIGTERM cases still run. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/persistence.test.ts` | `releases the lock file only while it is still the releasing process's lock` | Windows: skipped | POSIX permits unlinking and replacing a file while its old descriptor remains open; Windows Node 20 rejects the replacement with EPERM. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/voice/localVoiceService.test.ts` | `waits for a spawned worker to exit after cancellation before completing` | Windows: skipped | Windows terminates the worker directly; it cannot execute the POSIX SIGTERM handler delay asserted here. | POSIX-only upstream feature; Windows support is follow-up work. |
| `src/claude/hookSettingsLaunch.test.ts` | `local Claude hook settings at launch: relaunches after removal of its file` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/claude/hookSettingsLaunch.test.ts` | `local Claude hook settings at launch: relaunches after removal of its directory` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/claude/hookSettingsLaunch.test.ts` | `remote Claude hook settings at launch: relaunches after removal of its file` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/claude/hookSettingsLaunch.test.ts` | `remote Claude hook settings at launch: relaunches after removal of its directory` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/commands/connect.credentialFiles.test.ts` | `registers and selects a new Grok account without changing existing auth (inherited override)` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/commands/connect.credentialFiles.test.ts` | `registers and selects a new Grok account without changing existing auth (empty override)` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/commands/connect.credentialFiles.test.ts` | `registers and selects a new Grok account without changing existing auth (unset override)` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/commands/connect.credentialFiles.test.ts` | `rotates two Grok auth files inside one stable runtime home without moving session state` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/commands/connect.credentialFiles.test.ts` | `writes the managed Codex auth file and directory owner-only` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/credentialPool/grokAuth.test.ts` | `retains native refresh bytes across a second activation of the same account version` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/credentialPool/loginManager.test.ts` | `uses Codex device auth and commits only after a valid staged artifact` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/credentialPool/loginManager.test.ts` | `commits and activates the Grok credential scope https://accounts.x.ai/sign-in without rewriting it` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/credentialPool/loginManager.test.ts` | `commits and activates the Grok credential scope https://auth.x.ai::fixture-client without rewriting it` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/credentialPool/loginManager.test.ts` | `commits and activates the Grok credential scope https://auth.x.ai::another-client without rewriting it` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/credentialPool/store.test.ts` | `persists accounts, current selection, and limited-until state` | Windows: POSIX mode assertions omitted; test still runs | POSIX 0600/0700 mode bits do not represent Windows ACLs. Content, launch, persistence and cleanup assertions remain active. | Platform permission model; Windows ACLs are not proved. |
| `src/daemon/run.preSpawn.test.ts` | `finalizes thrown Commander preparation and starts on the next scheduled tick` | Windows: skipped | Atomic replacement of `runs.json` can fail with EPERM while webhook reconciliation reads it; the upstream store has no Windows coordination or retry. | POSIX-style file replacement; possible product behavior on Windows, requiring follow-up support. |
| `src/daemon/run.preSpawn.test.ts` | `finalizes thrown automation bootstrap preparation and starts on the next scheduled tick` | Windows: skipped | Atomic replacement of `runs.json` can fail with EPERM while webhook reconciliation reads it; the upstream store has no Windows coordination or retry. | POSIX-style file replacement; possible product behavior on Windows, requiring follow-up support. |
| `src/daemon/run.preSpawn.test.ts` | `records terminal failures on consecutive scheduled ticks and starts after quota recovers` | Windows: skipped | Atomic replacement of `runs.json` can fail with EPERM while webhook reconciliation reads it; the upstream store has no Windows coordination or retry. | POSIX-style file replacement; possible product behavior on Windows, requiring follow-up support. |
| `.github/workflows/ci.yml` (repository root) | Complete Windows lint/types/tests/build/package job | Windows: job budget 15 → 30 minutes; individual test deadlines unchanged | The complete imported-runtime job reached 15 minutes after tests and build passed, during package verification. Package phases now report progress and bound pack/install commands to five minutes each and version startup to 30 seconds. | CI environment budget; package-phase latency is checked by the native run. |
| `.github/workflows/ci.yml` (repository root) | Complete macOS lint/types/tests/build/package job | macOS: job budget 15 → 20 minutes; individual test deadlines unchanged | Node 22 completed the final packed-home test successfully, then the aggregate job deadline cancelled the job. | CI environment budget; no product assertion or test deadline changed. |
| `src/archive/launch.test.mjs` | `offline UWA launch: Workspace request to human acceptance` (`fixture-token-a`, `fixture-token-broad`) | Windows: two cases skipped (retained from main) | The launch example uses the real Hub watcher, which requires POSIX file locking, signals and process groups; archive-client tests still run on Windows. | Product platform limitation; inherited from main, not added by the runtime import. |

The remaining macOS executable-path skip does not skip a Linux runtime case. Windows-only exclusions above preserve POSIX sandbox, signal, process-identity, file-mode and atomic-file-replacement contracts; they never skip Linux. The four native-installer cases are preserved exclusions for code outside this npm import; the macOS-only native helper is not a Linux executable. BellOx's name, home, and packed-install checks run on every OS/Node matrix entry. No Node 26 test is skipped.

`usageAggregation.spec.ts` checks that delayed retries are filtered and bucketed
by their immutable event time. It explicitly requests UTC for its UTC-midnight
expectation, so the same test runs correctly in a contributor's local timezone.

The root-banner fixture closes Fastify before removing its temporary web folder,
then uses `rmSync` with `maxRetries: 10` and `retryDelay: 50` (ms) for transient
Windows removal errors while served files are still being released. The
control-agent smoke test that starts seven unauthenticated CLI commands has a 30-second budget for Windows
startup time. Both tests retain their assertions and run on every OS/Node entry.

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
`scripts/e2e-google.mjs` models Google-assigned tab IDs, revision-guarded page
inserts and reply markers. `scripts/e2e-native-codex.mjs` models persistent
app-server threads (start, resume, read, name, list), a read-only worker and the
same PM's review. `scripts/e2e-scheduler.cjs` intercepts only the system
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
--version, native help, pm list --json → home unchanged
--help → doctor → seeded guides → only ~/.bellox writes → uninstall keeps user data
```

The separate `clean-install` job runs on standard Linux, macOS and Windows
runners with Node 26. It is required by `CI required`; no existing check is
removed. Run it locally with `npm run test:clean-install` before installing
workspace dependencies. It uses only Node built-ins and npm.

Both installs run lifecycle scripts. The second `npm ci` uses a fresh copy of
the built checkout, retaining `dist` and server schemas but excluding every
`node_modules` directory and Git metadata. Earlier children cannot hold engine
DLLs in this new installation tree. It uses `--foreground-scripts` to run the
workspace lifecycle scripts sequentially: after a build, the server workspaces
generate Prisma clients through the same installed engine, and concurrent
generation can collide on Windows. No install retry or process-wide kill is
used. The built outputs still cover the previous guide-seeding postinstall,
which could write to the user's real home. Installation only unpacks package-local tools. Normal CLI entry seeds missing shared guides; `--version` remains
read-only, and existing guides are preserved. Deferring seeding to CLI use also
keeps a real global install from creating application state before first use.

The documented initial install is `npm install --global bellox --foreground-scripts`.
The job's global install uses this flag. npm documents
that [foreground scripts share its standard output and error](https://docs.npmjs.com/cli/v11/using-npm/config/#foreground-scripts).
Without the flag, Windows npm can hide lifecycle failure output behind a debug-log
path; a package cannot enable foreground output for its parent npm process.
This check covers the documented command, not visible guidance from npm's
default background mode. Existing plain-install packed checks remain unchanged.

The default package needs no Prisma engine. The job points the Prisma downloader
at a local HTTP 503 fixture with no cached engine, then requires the documented
install to succeed, the fixture to record no engine request and the home to stay
unchanged. The installed package must contain no server, server workspace,
Prisma client or engines, PGlite, Redis or ElevenLabs package.

The job uses a fresh HOME/USERPROFILE without `BELLOX_HOME_DIR`, empty npm config,
a clean prefix and working directory, and explicit temporary npm/tool caches
and XDG configuration (including Prisma's command tracking). On macOS, where
Prisma ignores XDG configuration, the fixture's `Library` is a symbolic link to
the temporary config directory; its link is part of the unchanged home baseline.
It removes repository paths and development CLI directories from PATH and
resolves the installed command. Optional Claude help is supplied by a fixture
that accepts only `--help`, so no installed provider or account is used.
It checks that the fixture home matches its baseline after each install, version
query and native help command, and that `pm list --json` reports no saved native
PMs. It then verifies help, account-free doctor, seeded guides and no login.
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
The pure policy checks defaults/config, threshold equality, CPU and memory
refusals on Linux/macOS/Windows, override and failed/partial readings.
`daemon/resourceGuard.test.ts` proves refusal before launch, settings read per
admission and a fresh sample only after the previous launch attempt completes.
Adapter suites preserve the typed receipt through local HTTP 429, CLI text/JSON
with exit 1, wire validation and control-agent RPC. No provider is started.

`daemon/hostResourceUsage.test.ts` injects `vm_stat` output with 4/16-KiB pages:
cached idle memory is admitted, genuinely high usage is refused, and malformed
or failed commands leave memory unavailable without a free-only fallback.
Windows retains its portable memory accounting. A separate `CI=true` test
uses the existing production sampler for each runner's real memory and injects
idle CPU; it requires an available memory reading that passes the defaults.
Local offline runs skip that live probe. The tests establish admission behavior,
not reservations for future worker peaks; see [RESOURCE-GUARD.md](RESOURCE-GUARD.md).

## Memory jobs

The memory observer and reflector are HappyHerd's Python scripts, shipped in
`packages/bellox/memory/` with one addition, a Claude Code harness
([MEMORY.md](MEMORY.md#the-engine)). A separate job runs their tests, HappyHerd's
and the harness's, with the newest Python 3 and with the
oldest Python each runner offers that the scripts support: 3.10 on
`ubuntu-latest` (Ubuntu 26.04 offers nothing older) and 3.9 on `macos-latest`
(the scripts import `zoneinfo`, new in 3.9). Windows is left out because the
reflector stops its agents through POSIX process groups.

| Step | What it proves |
| --- | --- |
| Observer tests (12) | The evidence window, the agent's instructions and its single `codex exec` call; with `--harness claude`, its single `claude --print` call in the private copy BellOx prepares, with sandbox and read- and write-block settings, no saved session, only allowlisted variables and a private temporary folder removed after the run; no agent when there are no role folders; a failed result (including a failed sign-in reported as success) raised with its reason; and a stand-in `claude` run through `main`. |
| Reflector and skill tests (89) | Roster discovery, staging, validation, atomic publish with rollback, the audit, process-group cleanup, and the skill text's contract. For Claude Code: the agent command and its sandbox settings, the environment allowlist, the flag check, the capped JSON result read without printing, refused errors and timeouts, a private temporary folder beside the workspace, two seconds for exiting sandbox helpers before a leak while a member that stays is still one, the harness passed to every agent and the audit with staging under the resolved temporary folder, no model or effort forced unless `--model` names a model, and stand-in `claude` programs: a checked staged change is published, while a run that touched live memory or reported an error publishes nothing. |
| `src/memory/jobs.test.mjs` in the Node checks | `bellox memory observe` and `reflect` run the shipped scripts with the BellOx home and, for the reflector, `bellox` as the roster command; their exit code comes back; the harness is the engine OldBlue was set up with, Codex or Claude Code, unless `BELLOX_MEMORY_HARNESS` overrides it; only Claude Code adds `--harness claude`, so Codex keeps its command line; a missing or old Python, a missing engine (named, before anything runs), Claude Code's missing `bwrap` or `socat` on Linux (named), an unsupported harness and Windows are refused with the reason. `observe --days N` dates are checked across a month end, summer time and a year end. On a Windows entry, the built `bellox memory observe` and `reflect` print that reason and exit 1, even given a wrong option. |
| `test/memory-package.test.mjs` in the Node checks | The npm package contains the two scripts, the skill text and the secret patterns, and none of the tests. |
| `src/memory/roles.test.mjs` in the Node checks | A role folder has the shape the memory jobs and the session loader read, and its role file names no Commander; existing memory is kept byte for byte; linked folders are refused; the data behind `bellox memory list` and `show`. On Linux and macOS it also runs the unchanged reflector's roster discovery on BellOx role folders. |
| `src/commands/memory.test.ts` in the Vitest suites | `bellox memory list` and `show` read the role folders, OldBlue first, and mark a file over the 64 KiB load limit; on Linux and macOS, `observe` and `reflect` run the shipped scripts through a fake Python, with this installation's `bellox` as the reflector's roster command, and return their exit code; both run on the engine saved for OldBlue, Codex or Claude Code, and a missing engine stops them with its name before Python starts; `observe` starts nothing without a saved role session and otherwise runs on a private copy holding that role alone, removed afterwards; on every system, both refuse when told the platform is Windows, with the reason in [MEMORY.md](MEMORY.md), before reading their arguments or starting Python; a Windows entry also checks this on its own platform; wrong arguments are refused before anything runs; the help names no Commander. |
| `src/agentContext/roleMemoryScope.test.ts` in the Vitest suites, on every OS/Node matrix entry | The scope test, on the session loader imported unchanged: a project manager's session loads its own Project's working and long-term memory, not another Project's or OldBlue's; OldBlue's session loads only OldBlue's; a session without a role, as a worker or reviewer starts, loads none. Observations (L1) are never loaded. |
| `src/daemon/run.resume.test.ts`, test `starts a fresh … side chat of a role session without the role` | The daemon starts a side chat made with `--context fresh` without its parent's role, so the loader gives it no memory; a side chat that inherits keeps the role. For Claude and Codex parents. |
| `src/commands/automationRole.test.ts` in the Vitest suites | `bellox automation create` and `update` take `--role` for the role a schedule belongs to; `--commander` stays as a hidden alias; the help names no Commander. |

The job sets `TMPDIR` to the runner's own temp folder. The test fixtures build
paths from the temp folder, and the reflector rejects paths through a symbolic
link; macOS's default temp folder is reached through one. Run the same tests
locally from `packages/bellox/memory/`:

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
cd commander-memory-cleanup && python3 -m unittest discover -s tests -p 'test_*.py'
```

## Hub jobs

The comment watcher ships in `packages/bellox/hub/scripts/watch_comments.py`.
[Its guide](HUB-WATCH.md#legacy-per-tab-helper) covers its cadence, retained
state and author checks. `bellox hub watch` no longer runs it or
`watch_runtime.py`; the native watcher is in row f. Native Hub watch. The tests
below remain the evidence for the helper.
Its existing tests use synthetic names and IDs. Timeout cleanup reaps an exited
child before signalling its group so macOS does not report a zombie group as
a permission failure; regressions also verify live group members are killed
and real permission failures remain errors. The separate `hub-jobs` job uses the memory job's
Python matrix: 3.10/latest on Linux and 3.9/latest on macOS. Windows is left
out because the watcher uses POSIX locks, alarms and process groups.

The watcher runs `gwscli people get_user_profile` to check the selected account,
then `gwscli docs read_doc --documentId=… --commentsIncluded` and reads its
`content` object. The 84 tests cover both command boundaries: Google failures
cannot dispatch, and routing, roster lookup and delivery invoke `bellox`.
They also cover the OldBlue label and the separate default state folder,
README author checks and accepted person mentions, denied thread context,
pending suggestions, and retry identity after an author is removed.
The exact-message test checks that delivery points to the `bellox-project-manager`
skill, whose receiving session is responsible for posting the thread reply.

The suite covers routing by anchor, remembering moved or removed anchors,
once-only delivery, start boundaries, shared state, deterministic retry IDs,
agent-label filtering, time limits, locks, dry runs and private error output.
The commands use injected fakes; two tests run local fixture children only.
`test/hub-package.test.mjs` checks that npm ships the script without tests or
Python caches on every OS/Node matrix entry. Run the Python suite locally:

```sh
cd packages/bellox/hub
python3 -m unittest discover -s tests -p 'test_*.py' -v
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
| `CI required` | All 8 OS/Node combinations (including both Ubuntu/Node 20 jobs), the 3 clean-install jobs, the Linux/Node 24 end-to-end journey, the 4 memory-job combinations, the 4 Hub-job combinations and the pinned actionlint workflow linter. The aggregate fails if any dependency fails, is cancelled or is skipped. |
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
missing files and mode changes.

### Import manifest order

Keep every path list in `scripts/upstream-import.json` in UTF-8 byte order:
`mappings` by `target`, object entries by `path`, and `packages` and
`supportPaths` by their string values. Each list must have unique keys.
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
   `v0.1.0-next.1`. Pushing the tag starts publication.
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

A release made while `NPM_TOKEN` was unset exists only on GitHub. To publish the
same version to npm later:

1. Add the `NPM_TOKEN` secret.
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
