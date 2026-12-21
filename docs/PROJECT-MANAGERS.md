# Project managers

This page covers the service-backed managers (`pm create`, `pm remove`, and `pm list` or `pm show` with `--legacy`). Native managers come from Hub comments or `setup --independent`: see [Hub comment replies](HUB-WATCH.md) and [Onboarding](ONBOARDING.md).

```text
Project → pm create → persistent local session + Project memory + Hub tab
                         │                         │
                    pm show/list              Hub comments
                         │                         │
                    pm remove                 hub watch
                         ↓
              session archived · tab routing off
              memory + discussion + record kept
```

Create the Project with `bellox project create`, select the Hub with
`bellox hub ensure`, and start the daemon with `bellox daemon start` first.
The existing session commands require account-control sign-in for Project
assignment and archival (`bellox machine auth login`). The selected provider
must be installed and signed in on this machine. PM creation supports `codex`
(default) and `claude`: both deliver role instructions and memory. Other
providers are refused before writing PM state or calling account, daemon or
Google APIs. Ordinary session provider capabilities are unchanged.

```sh
bellox pm create --project PROJECT_ID --path /srv/example-project --provider codex --json
bellox pm list --json
bellox pm show PROJECT_ID --json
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

`show` returns the saved record, working and long-term memory, and live session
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
write. A failed operation stays visible through `show`; run `remove` to clean
it up before creating a replacement. Removal errors retain the `removing`
record for another explicit attempt. No operation deletes memory or silently
replaces damaged records. A storage failure that prevents saving a newly
created session reports its exact session ID and archive command.

Lifecycle commands hold an exclusive per-PM lock. An abandoned lock is not
silently reclaimed: verify no command is running before removing the lock
path reported by the error.

Tests use temporary homes, a stand-in session/provider boundary, and gwscli
stand-ins. They do not establish live Google Workspace acceptance.
