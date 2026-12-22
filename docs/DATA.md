# Data policy

```text
                       ┌─► Google Workspace (your sign-in, through gwscli): Hub, comments, replies, Drive, Sheets
 your machine          ├─► your coding agent (Codex or Claude Code, your account): role turns, workers and opted-in memory maintenance
 ~/.bellox  ── bellox ─┼─► GitHub (a named credential): private backup store, UWA archive    ← only when chosen
 records stay here     ├─► Vercel (your account, through vercel): HTML artifacts             ← only on publish
                       └─► another machine (SSH) or an installed HappyHerd: one worker brief  ← only on that route
```

BellOx keeps its records in the BellOx home, `BELLOX_HOME_DIR` or by default
`~/.bellox`, and never reads a HappyHerd home. It has no BellOx account or
server and sends no usage reports, push notifications, voice requests or
remote logs: those belonged to HappyHerd's runtime and were removed with it
([RUNTIME-REUSE.md](RUNTIME-REUSE.md)). Data leaves the machine only through
the tools below, each with its own sign-in.

| Destination | What is sent | When | How to stop it |
| --- | --- | --- | --- |
| Google Workspace, through Google's Workspace CLI | Reads of the Hub Doc and its comments; replies in comment threads; the BellOx Drive folder, the Hub copy, its tabs and bound private PM Docs; Drive backup snapshots and archives; the encrypted `credentials` Sheet | `bellox setup`; each Hub check pass; `drive`, `hub`, `access`, `credentials`, and `backup` with Drive selected | Remove the crontab block ([HUB-WATCH.md](HUB-WATCH.md)); do not run the commands |
| npm registry | A request for Google's Workspace CLI | `bellox setup`, only when gwscli is missing | Install gwscli yourself |
| Your coding agent: Codex or Claude Code | Each turn's prompt: the comment, current global/project rules, authorized thread context, bound PM Doc, brief and role memory; opted-in archive sends seat L2/L3 lines, cleanup sends authorized topic pages, and seats may read their local page copies on demand | Role turns and workers; manual or weekly `memory archive` / `memory cleanup` | Stop the Hub check; remove `archive.json`'s `memory` section to stop topic maintenance; do not run these commands |
| GitHub, with a named credential from the `credentials` Sheet | Backup snapshots; UWA questions, answers and acceptance; explicitly opted-in exact seat memory lines and topic pages in the configured private Discussions repository; separate public read-only lookups | Backups, archive commands and owner-authorized UWA delivery; manual or weekly memory archive/cleanup; controller refresh of indexed local copies when missing or stale | Select `backup store drive`; revoke the credential; `archive revoke` for native UWA delivery; remove the `memory` section of `archive.json` and stop memory topic commands to stop the new memory flow |
| Vercel, through the `vercel` CLI in your account | The artifact's files; replies and resolutions on its comments | `bellox artifact publish`, `reply`, `resolve`; `comments` reads | Do not publish |
| Another machine over OpenSSH | One worker brief and its result | `bellox worker --via ssh`, with both machines named in `native/remote.json` | Remove the entry |
| An installed HappyHerd | One worker brief | `bellox worker --via happyherd` | Use another route |

Archive and cleanup keep old activity-block text local, including damaged or
hand-edited blocks; those lines are never offered to their agents or copied to pages.
Memory opt-in names one repository and its allowed labels. Removing it stops new
archive, cleanup and cache-refresh access; existing remote pages, local page copies
and private maintenance journals remain. Journals include copies of seat memory;
the newest ten are retained, with only archived-point proof kept separately.
A manager with existing page indexes needs the matching authorization
for each turn. Removing the memory setting blocks those turns. A cache
older than 24 hours also needs a successful refresh. See [UWA.md](UWA.md)
for recovery and cache behavior.

Archive commands always print their diagnostics locally, and their JSON output
stays one document, even with the old remote-logging variables set. Nothing in
this table runs at install time: the package has no install script. The
Cowork connector speaks only to Cowork on the same machine, and only after you
confirm a send.

Tests use offline fakes for every destination; they do not record a live
network round. See row d in [CI.md](CI.md).
