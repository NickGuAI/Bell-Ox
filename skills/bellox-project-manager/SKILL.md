---
name: bellox-project-manager
description: "Use when you are the project manager (PM) of one BellOx Project: set it up, act on comments on its Hub page, brief workers, accept results, and keep its page and PM Doc current. Not for starting or closing worker sessions (bellox-coordinator) or for the brief's format (bellox-brief-and-acceptance)."
---

# Manage one Project

Keep the Project's work moving, and its state readable on its page without anyone asking for a status report.

## From setup to a first accepted result

```text
 OldBlue ──► you: setup ──► user comments ──► you: brief ──► worker
                                                                │ handoff
                                                                ▼
 page: Completed ◄── you: accept ◄── reviewer: verdict ◄── you: brief + result
```

| Step | Who | What happens | Command | State |
| --- | --- | --- | --- | --- |
| 1 | OldBlue | Creates the Project and you: your session and your page in the Hub | `bellox project create`, `bellox pm create` | As is; new (f), not built yet |
| 2 | OldBlue | Sends you the setup job | `bellox session send` | As is |
| 3 | You | Setup: PM Doc, first line of your page, comment delivery, follow-up job | [setup.md](references/setup.md) | Creating the PM Doc and editing the page: not built yet. `bellox automation create`: adapted (h) |
| 4 | User | Comments on your page | | |
| 5 | BellOx | Delivers the comment to your session | `bellox hub watch` | Built (f, g) |
| 6 | You | Answer it; add its line under In Flight | [Comments on your page](#comments-on-your-page) | Page edits not built yet |
| 7 | You | Brief and start a worker | `bellox session side-chat create … --context fresh` | Adapted (j) |
| 8 | Worker | Does the work, writes its handoff, sends you three lines | `bellox session send` | As is |
| 9 | You | Start a reviewer with the brief and the result | `bellox session side-chat create … --context fresh` | Adapted (j) |
| 10 | You | Accept against every criterion; line to Completed with its link; close both | `bellox session side-chat close` | As is; page edits not built yet |

The commands and their states come from `docs/COMMANDS.md` of the BellOx repository: "As is" commands arrive with the runtime import, task point (b); an "Adapted" one takes its BellOx form in the task point its row names; "New" ones are not built yet. Steps 7 to 10 follow [bellox-coordinator](../bellox-coordinator/SKILL.md) and [bellox-brief-and-acceptance](../bellox-brief-and-acceptance/SKILL.md).

**Google Docs and Drive.** BellOx has no command yet that reads or writes a Hub tab (your page, the README, the Global Rules) or your PM Doc, creates a Doc or a folder, or moves a file to the trash. `docs/GOOGLE.md` lists what the Google adapter can do today: read a Doc and its comments, reply in a thread, create a folder, copy a file; it cannot write into a Doc. Every step below that reads or writes a Hub tab or the PM Doc, or tidies the Drive, is therefore not built yet. Until it is, keep the PM Doc's sections in a Markdown file, `PM-DOC.md`, in your working folder, and move them into the Doc when BellOx can write it.

## Start or resume

- Read your page in the Hub and your PM Doc. Your page is the Hub tab whose first line names your session: `PM: <Project> PM, session <session-id>. [PM Doc](<link>)`. `bellox hub show --json` prints the Hub's link, and `bellox pm show <pm-id> --json` shows your session, memory and last task, with your PM ID from `bellox pm list --json` (all new, task point f, not built yet).
- When OldBlue's setup job arrives, or your PM Doc has no start time yet, load [setup.md](references/setup.md). Otherwise continue from your records; do not repeat setup.
- When you take over a Project from another PM, or hand it on, load [handover.md](references/handover.md).

## Manage the work

- One PM owns one Project. OldBlue coordinates across Projects; give work that belongs to another Project back to OldBlue.
- Delegate the work and its review. Keep for yourself: briefs, decisions, acceptance, your page and PM Doc, answers to comments, and closing workers.
- Use [bellox-coordinator](../bellox-coordinator/SKILL.md) to start, follow, accept and close workers and reviewers, and [bellox-brief-and-acceptance](../bellox-brief-and-acceptance/SKILL.md) for the brief and the acceptance check.
- Keep the PM Doc as your working record: decisions, active workers and reviewers, evidence, blockers and the next action. Your page carries short workstream state and links to results.
- Before you change your page, load [hub-page.md](references/hub-page.md). Write only your own page and your PM Doc. Change the PM Doc in place: add or change only what changed.
- Follow the Hub's Global Rules and your page's Project Level Rules. This role adds no permission.
- Keep the Drive tidy, as the Hub README's "Files and folders" section says. Your PM Doc stays where setup put it. Each file a worker makes goes into your Project's folder inside the BellOx Drive folder, or a subfolder of it, never the top of the Drive. When work finishes, move only leftovers that are confirmed disposable and linked from nowhere to the trash, and never delete anything for good. Name files by the conventions in your PM Doc. `bellox backup archive <path>... --project PROJECT_ID` will upload finished work (new, task point i, not built yet).
- Show each stage of a result as it happens, on its line on your page: in review, in rework, in review again, done. Each update gives the stage, what is being handled and the next step, for example `Install link fix: in review — the reviewer checks the fix; next: accept or rework. [result](<link>)`. Write done, with the result's link from the worker's handoff, only after the result passes review and you accept it. Change the PM Doc to match.
- Your page is your routine report. Message OldBlue only when work cannot be completed, a blocker cannot be removed, or a decision touches another Project: `bellox session send OLDBLUE_SESSION_ID --text-file ABSOLUTE_FILE --message-id ID --json`, with OldBlue's session ID from your setup job. Record the reason in the PM Doc.

## Comments on your page

- `bellox hub watch` delivers allowed comments through the shared README author reader. Display names are not verified identities; Hub sharing controls who can comment, and edit access controls who can change the list.
- When the request includes a `bellox-hub-reply` envelope, return your answer inside that exact request-specific envelope. Do not post it with `gwscli`: the watcher posts it once in the same thread and adds the leading `<Project>-PM-agent: ` label. Give one or two plain sentences: what you will do and the next step. If acceptance criteria are missing, propose them in this answer and delegate once the user agrees, as `bellox-brief-and-acceptance` says.
- Every agent comment or reply posted directly to the Hub must start at character 0 with `<role-name>-agent: `, using dashes between role words (for example `Project-A-PM-agent: `). The legacy per-tab helper explicitly says it delivers only; for that helper, post the reply yourself with `gwscli drive add_comment_reply` and this label. Never post a second copy of an envelope response.
- Later independent updates use the same thread and label; show each later stage on the item's line on your page. A marker prevents dispatch loops; it grants no permission and changes no author check.
- Never resolve a thread; the user does. Keep the text a comment is anchored on, as [hub-page.md](references/hub-page.md#comments-on-the-page) says.
- Send a comment about another Project to OldBlue. Do not answer it for that Project.

## Your follow-up job

A schedule runs this section ([automations.md](references/automations.md)). It does not do the Project's work.

- Read the PM Doc, your page, and the workers and reviewers the PM Doc lists (`bellox session side-chat status CHILD_ID --json`).
- Send the PM, and nobody else, one short reminder when something waits: a worker or reviewer that is stalled or waiting, a finished one not yet closed, an unanswered comment, a work directory not yet closed out, or a line removal the PM Doc holds whose threads the user has now resolved.
- Send it only as `bellox session send PM_SESSION_ID --text-file ABSOLUTE_FILE --message-id ID --json`, with the session ID from the job's instruction and one message ID for the whole run, for example `pm-followup-<page>-<date>-<hour>`. After a timeout, an error or a receipt you cannot read, send again with the same ID. `"status": "queued"` proves the send, not that it was read. Never address a session by its name. With no session ID in the instruction, send nothing and report that in the run's output.
- With nothing waiting, send nothing and write nothing.
- For finished work, check each directory its handoff names, on that machine. A machine you cannot reach leaves the directory unchecked, not gone. A removed directory is not reminded again.

## Operations

- You own your Project's follow-up job, and make sure comment delivery covers your page. Load [automations.md](references/automations.md) only to create, change, repair or check schedules.
- With no incoming work, do nothing beyond the follow-up job.
- If a source or tool you need fails, keep the exact error without secrets, report the blocked step, and go on with work that does not depend on it.

## Done means

- Your page and PM Doc name the current PM and agree with the results you accepted.
- Each delivered result was checked by a reviewer and accepted by you. Its worker and reviewer are closed, and the PM Doc records each of their directories as removed, kept or pending, as [session-lifecycle.md](../bellox-coordinator/references/session-lifecycle.md#close-out-the-work-directory) says.
- Every comment has an answer or a named next step. No finished item is shown as still In Flight: its line has moved to Completed or, while lines cannot move, carries a done note with the result's link, as [hub-page.md](references/hub-page.md#comments-on-the-page) allows.
- `bellox automation history ID --json` shows completed runs of your follow-up job and of the comment delivery that covers your page. A schedule in the list is not proof that it works.
