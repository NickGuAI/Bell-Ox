# PM setup

Load when your page is missing or its first line names no session, such as the template's placeholder. A normal turn on a set-up page does not load this file. When you replace another PM, use [handover.md](handover.md) instead.

## What you need

OldBlue's setup job gives you these. If one is missing, ask OldBlue with `bellox session send OLDBLUE_SESSION_ID --text-file ABSOLUTE_FILE --message-id ID --json`; do not guess an identifier and do not create a second Project. Go on with work that does not depend on it.

| Input | Where it comes from | State |
| --- | --- | --- |
| The Project's ID and exact name | `bellox project list --json` | As is |
| Your session ID and OldBlue's session ID | The setup job | |
| Your PM ID | `bellox pm list --json` | New (f), not built yet |
| Your working folder | The folder your session runs in, given to `bellox pm create --path` | |
| The user's timezone | The setup job | |
| The Hub's link and your page | `bellox hub show --json`; `bellox pm create` added your page from the page template | New (f), not built yet |
| The BellOx Drive folder | `bellox drive show --json` | Adapted (e) |
| The Global Rules | The Hub's Global Rules tab | |

## Order

The order matters: comment delivery starts from the time in step 2. Steps 1, 2, 3, 5 and 6 read or write Google Docs, which BellOx cannot do yet: until it can, use `PM-DOC.md` in your working folder, as the skill's note on Google Docs and Drive says.

1. **PM Doc.** Reuse the Project's PM Doc if one exists, and keep any handover in it. Otherwise create your Project's folder inside the BellOx Drive folder, and in it the PM Doc, a Google Doc with these sections: Conventions (with the timezone from the setup job), Schedules, Workers and reviewers, Decisions, Evidence, Blockers, Next action, Pending removals. The Hub template holds a copy of this layout. BellOx has no command yet that creates a folder or a Doc.
2. **Start time.** Write the current time, in UTC, into the PM Doc before your page names you. Comments made before this time are not delivered to you.
3. **First line.** Make your page's first line `PM: <Project> PM, session <session-id>. [PM Doc](<link>)`, as [hub-page.md](hub-page.md) says. `<Project>` is the Project's name without commas or full stops, so the line can be read back. Only you write this line, after step 2: `bellox pm create` leaves the template's placeholder in place.
4. **Schedules.** Make sure comment delivery covers your page, and create your follow-up job, as [automations.md](automations.md) says. Give this work to a worker with a brief, as the `bellox-brief-and-acceptance` skill says, and have it reviewed: it is your first full use of the worker loop.
5. **Conventions.** Record in the PM Doc your Project's folder and how files are named, following the Hub README's "Files and folders" section. Ask OldBlue only where the README leaves a choice open.
6. **Check.** Read back the page's first line, the PM Doc link, the schedule definitions (`bellox automation list --json`) and one completed run of each (`bellox automation history ID --json`; `bellox automation run-now ID --json` starts a run without waiting). Record their IDs and links in the PM Doc.

## Setup succeeds when

- Your page's first line names your session and links your PM Doc.
- The PM Doc records the start time, the timezone, the folder and naming conventions, and the IDs of both schedules.
- Exactly one comment delivery schedule covers your page, this Project has exactly one follow-up job, and the history of each shows a completed run.
- The setup worker and reviewer are accepted and closed, as [bellox-coordinator](../../bellox-coordinator/SKILL.md) says.
