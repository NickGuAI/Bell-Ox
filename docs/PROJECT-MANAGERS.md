# Project managers

The default PM runs directly in Codex or Claude Code. It needs no BellOx account, server or daemon.

```text
bellox setup → Projects comment → OldBlue → Project tab + native PM
Project comment → same PM → answer, or worker → PM acceptance → reply
```

After setup, ask OldBlue to create a Project in a comment on the Hub's Projects tab. BellOx creates or reuses its PM and replies with the Project tab's link. To use an existing local workspace, register it first:

```sh
bellox setup --independent --project example --path /absolute/workspace
bellox pm list --json
bellox pm show example --json
bellox pm send --project example --json < message.txt
```

`--independent` prepares sessions only; it creates no Hub or schedule. After `bellox setup`, a Projects comment naming that exact Project ID attaches the registered PM and workspace. New PMs inherit OldBlue's engine unless explicitly selected; existing PMs keep theirs. `pm list` and `pm show` read saved native records, not live process state. See [Hub comment replies](HUB-WATCH.md) for routing and recovery and [Onboarding](ONBOARDING.md) for the full setup.

## Optional HappyHerd runtime PMs

The remaining reference describes the separate imported runtime's `bellox pm create` and `pm remove`. They do not create or remove native PMs. Use this section only with an already configured HappyHerd server, daemon and account-control sign-in. Its watcher records and reply envelopes belong to the imported runtime; native `bellox hub watch` uses the separate native routes described above.

```text
Project → pm create → persistent local session + Project memory + Hub tab
                         │                         │
                 pm show/list --legacy        Hub tab
                         │                         │
                    pm remove                 retained
                         ↓
              session archived · tab routing off
              memory + discussion + record kept
```

The runtime Project and Hub must already exist. Runtime session commands
require account-control sign-in for Project assignment and archival.
The selected provider must be installed and signed in on this machine. PM creation supports `codex`
(default) and `claude`: both deliver role instructions and memory. Other
providers are refused before writing PM state or calling account, daemon or
Google APIs. Ordinary session provider capabilities are unchanged.

```sh
bellox pm create --project PROJECT_ID --path /srv/example-project --provider codex --json
bellox pm list --legacy --json
bellox pm show PROJECT_ID --legacy --json
bellox pm remove PROJECT_ID --json
```

There is one active PM per Project on this machine. Its PM ID and memory role
ID are the Project ID. The role's display name, Hub tab title and first-line
label all use `<projectName> PM`. Posted replies start with one dashed `<Project>-PM-agent: ` token at character
0, for example `Project-A-PM-agent: answer`. Display names remain unchanged.
Unicode letters/numbers, dots, dashes and underscores are retained; other runs
become dashes. A name containing no retained characters falls back to its
Project ID. Human text, including interior quotes or mentions, is unchanged. The Project name is resolved before
starting the session; the record keeps the original `projectName` field.
`create` uses the existing session command with a local,
persistent session and that role. The role embeds the checked-in
`roles/project-manager.md` guide; a drift test keeps the shipped text equal to
the guide. It creates the Hub tab through `gwscli docs
update_doc` and verifies the routing header by reading it back. Run the Google
sign-in command printed by `bellox setup google-workspace` again if an older
sign-in does not grant Docs editing. No task is sent during creation; send one
with `bellox session send`, or comment on the tab once the Hub watcher is set up.
For a watcher request, the PM returns the matching `bellox-hub-reply` envelope;
its envelope contains the answer body only and the watcher adds the marker
and posts it once. The PM must not also call Google to post that reply.

Repeating `create` with the same active PM, workspace and provider reuses its
record. Different settings require removal first. The role file and memory
are preserved, including on recreation. To change the workspace, update the
workspace field in the retained role file before recreating; BellOx refuses
to launch with a workspace that disagrees with that file. The retained role's
name must also match `<projectName> PM`; a mismatch is reported before launch
so the roster and reply label stay consistent.
After a Project rename, update the retained role's reply label as well as its
name before recreating the PM; BellOx keeps user-edited instructions unchanged.

`show --legacy` returns the saved runtime record, working and long-term memory, and live session
details when the local daemon is available. The last task is the latest user
text among the session's 100 most recent messages. A null last task means none
was found in that window or the session could not be inspected; it does not
claim that the session has never had work. The JSON receipt reports an
inspection failure without hiding the retained local record and memory.

`remove` first excludes the PM from the watcher's active roster, then uses the
existing session archive command to close its workers and stop and archive
the session. It marks the Hub tab's routing line and title archived, preserving
the tab's text and discussion. It keeps all Project memory, the session's
history, and the local record. Repeating removal is safe.

## Shared record and recovery

The shared reader is `readProjectManagers(home)` from `src/pm/records.ts`.
The built module is `dist/pm/records.js`. It returns only `active` records, in
Project ID order. `hub watch` consumes this roster; it must not route a
`creating`, `removing` or `removed` record. `readProjectManager(home, id)` also
reads those states for inspection and cleanup.

Records are written atomically to `pm/<project-id>.json` under the BellOx home.
Each has `schemaVersion: 1`, `id`, `projectId`, `projectName`, `sessionId`,
`provider`, `path`, `memoryRoleId`, `hubAccount`, `hubDocumentId`, `hubTabId`,
`hubTabUrl`, `status`, `createdAt` and `updatedAt`. Session and Hub fields can
be null in incomplete or removed records. Active records require all fields.
The Hub account and document are retained so removal targets the original tab
even if the home's current Hub selection changes.

The shared Hub owner supplies `readHub(home)` with `{ account, id, filled }`.
PM creation maps `id` to `hubDocumentId` and `account` to `hubAccount`.
A missing record or `filled: false` refuses creation before any session or
Google call. A damaged record keeps its `damaged-record` error and recovery
hint; the PM command never repairs or replaces the Hub owner's file.

Creation saves the session and planned tab ID before attempting the Google
write. A failed operation stays visible through `show --legacy`; run `remove` to clean
it up before creating a replacement. Removal errors retain the `removing`
record for another explicit attempt. No operation deletes memory or silently
replaces damaged records. A storage failure that prevents saving a newly
created session reports its exact session ID and archive command.

Lifecycle commands hold an exclusive per-PM lock. An abandoned lock is not
silently reclaimed: verify no command is running before removing the lock
path reported by the error.

Tests use temporary homes, a stand-in session/provider boundary, and gwscli
stand-ins. They do not establish live Google Workspace acceptance.
