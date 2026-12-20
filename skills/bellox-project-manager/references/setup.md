# PM setup

```text
Project → pm create → persistent session + memory role + recorded Hub tab
                   → pm show / hub show → verify → local PM record + schedules
```

Load for a newly created PM or an incomplete setup. Use [handover.md](handover.md) when replacing a PM. A normal turn continues from the existing record.

## What you need

OldBlue's setup job supplies these. If an identifier is missing, ask OldBlue with `bellox session send OLDBLUE_SESSION_ID --text-file ABSOLUTE_FILE --message-id ID --json`; do not guess or create a second Project.

| Input | Where it comes from | State |
| --- | --- | --- |
| The Project's ID and exact name | `bellox project list --json` | Implemented |
| Your PM ID, session, workspace and Hub tab | `bellox pm list --json`; `bellox pm show <project-id> --json` | Implemented; PM ID equals Project ID |
| OldBlue's session ID and the user's timezone | The setup job | Required for contact and follow-up scheduling |
| The Hub's link | `bellox hub show --json` | Implemented |
| The BellOx Drive folder | `bellox drive show --json` | Implemented |
| The Global Rules | The Hub's Global Rules tab | Read before acting |

## Order

1. **Verify creation.** OldBlue creates the manager with `bellox pm create --project PROJECT_ID --path ABSOLUTE_PATH --provider codex --json`. Read its active record with `bellox pm show PROJECT_ID --json`. The record and memory use that Project ID; the session has its own recorded ID; the role display name is `<projectName> PM` and its posted reply label is `<Project>-PM-agent: `, with dashes between role words. Re-running create with the same settings reuses the active PM. Do not create a replacement merely because setup is unfinished.
2. **Record.** Reuse the Project's PM Doc if one exists. Otherwise keep `PM-DOC.md` in the working folder with Conventions, Schedules, Workers and reviewers, Decisions, Evidence, Blockers, Next action and Pending removals. Record the setup time in UTC and the user's timezone. The time is audit metadata, not a comment-delivery cutoff: the watcher may deliver older open comments it has not processed.
3. **Hub tab.** Creation already adds `PM: <projectName> PM, session <session-id>.` as the tab's first line, plus a short introduction. Verify the saved tab link and read the tab. The watcher uses the active PM record's Hub/account/tab/session route. Do not edit the header to transfer routing. `pm create` does not create a full Project-page template, a Google PM Doc or a Project Drive folder; record these separately as missing until they are actually created. Keep existing discussion and anchors intact.
4. **Schedules.** `bellox hub watch --json` ensures one comment-delivery automation for the Hub; `bellox hub watch --once --json` runs a pass. Reuse that Hub-wide job, and create or check this Project's follow-up job as [automations.md](automations.md) says. Give follow-up setup to a worker with a brief and have the result reviewed.
5. **Conventions.** Record the existing Project folder and file naming rules, following the Hub README. Where the folder or Google PM Doc does not yet exist, name that gap in the local record. Do not invent links or claim creation. Ask OldBlue only where the README leaves a choice open.
6. **Check.** Read back `bellox pm show PROJECT_ID --json`, the Hub tab, schedule definitions with `bellox automation list --json`, and completed runs with `bellox automation history ID --json`. For a delivered comment, return its matching `bellox-hub-reply` envelope containing the answer body only; the watcher alone adds `<Project>-PM-agent: ` and posts it. Record IDs, links and any incomplete steps in the PM record.

## Setup succeeds when

- The active PM record names the intended Project, persistent session and Hub tab, and the tab's header agrees with that record.
- The PM Doc or local `PM-DOC.md` records setup time, timezone, conventions, schedules and missing resources truthfully.
- Exactly one comment-delivery automation covers the Hub and one follow-up job covers this Project, with a completed run of each.
- The setup worker and reviewer are accepted and closed, as [bellox-coordinator](../../bellox-coordinator/SKILL.md) says.
