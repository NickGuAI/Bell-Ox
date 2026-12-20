# Schedules: comment delivery and the follow-up job

Load when you create, change, repair or check a schedule. Do not load for ordinary work or to act on a delivered comment.

```text
 every minute, no model                      a few times a working day, an agent run
 ──────────────────────                      ───────────────────────────────────────
 bellox hub watch                            follow-up job of one Project
   reads new comments in the Hub               reads PM Doc, page, workers
   active PM record ───► that PM              something waits ─► one reminder to the PM
   unowned tabs ────────► no PM route              nothing waits ───► nothing
   watcher posts the PM reply envelope in its thread
                                             one per Project · owned by its PM
```

## Comment delivery

- `bellox hub watch --json` ensures one Hub-wide automation that runs `bellox hub watch --once` every minute. Reuse it rather than creating a schedule for each PM. Check its definition with `bellox automation list --json` and completed passes with `bellox automation history ID --json`.
- The active PM record supplies each tab's session, Hub and Google account. Only allowed-author comments are delivered. The first pass includes existing open comments it has not processed; a start time in the PM Doc does not filter them.
- The PM returns a matching `bellox-hub-reply` envelope, containing the answer body only. The watcher adds the leading `<Project>-PM-agent: ` label (dashes between role words). The watcher alone posts the answer in the original thread. Do not post to Google yourself or run `gwscli drive add_comment_reply` for that request. The watcher owns posting and retrying, preventing duplicate replies.
- Preserve the text a comment is anchored on, as [hub-page.md](hub-page.md#comments-on-the-page) says. If comment delivery is missing or failing and not yours to repair, tell OldBlue.

The legacy per-tab Python helper is separate: it says it delivers only and expects the session to post its answer with a leading `<role-name>-agent: ` label. It retains its explicit start-time boundary. Never post a second copy of an envelope response. See [Hub watch](../../../docs/HUB-WATCH.md).

## Follow-up job

- Reuse an existing job and its schedule. For a new one, pick a few runs on working days, in the user's timezone:

```text
bellox automation create --name "<Project> PM follow-up" --kind scheduled \
  --instruction "<instruction, below>" --schedule "0 9,13,17 * * 1-5" \
  --timezone <IANA timezone> --workspace <absolute path> --rail codex \
  --role <project-id> --tag pm --tag pm:<page>
```

- `<absolute path>` is your working folder, `<IANA timezone>` the user's timezone from your PM Doc, and `<page>` your page's tab name in lower case, with hyphens for spaces.
- `--role <project-id>` gives the schedule to you, the PM of that Project (task point h).
- The instruction names only the Project, the PM session it reminds (by session ID), the page, the PM Doc, and anything it tracks outside them, then says: load the skill `bellox-project-manager` and do its section "Your follow-up job".
- A job is proven by its history and the records it left, not by being in the list.

## Repair

- Repair what a run shows, not what you suppose: read the failed run with `bellox automation history ID --json` and fix the fault it shows. Report a blocker that remains to OldBlue.
- A missing or inactive PM record, or a changed Hub/account/tab/session route, prevents delivery. Inspect `bellox pm list --json` and `bellox pm show PROJECT_ID --json`; repair the PM lifecycle through its commands, not by editing the tab header or registry files.
- If comment delivery lost its record of what it already delivered, the user's comments may arrive twice or not at all. Tell OldBlue; do not reset delivery yourself.
- Never copy a secret into an instruction, a brief or a log. A schedule that needs one uses `bellox credentials run` (task point n).
