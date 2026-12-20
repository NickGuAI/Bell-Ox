# Schedules: comment delivery and the follow-up job

Load when you create, change, repair or check a schedule. Do not load for ordinary work or to act on a delivered comment.

```text
 every minute, no model                      a few times a working day, an agent run
 ──────────────────────                      ───────────────────────────────────────
 bellox hub watch --once                     follow-up job of one Project
   reads new comments in the Hub               reads PM Doc, page, workers
   tab with an active PM record ─► that PM     something waits ─► one reminder to the PM
   other tabs ─► reported, no dispatch         nothing waits ───► nothing
   watcher posts the correlated answer in the thread
                                             one per Project · owned by its PM
```

## Comment delivery

- `bellox hub watch` ensures one exec automation that runs `bellox hub watch --once` every minute. Each pass reads allowed authors and active PM records, then routes each allowed comment to its tab's recorded session. Tabs without an active PM are reported without dispatch.
- The PM returns its answer in the request-specific `bellox-hub-reply` envelope, and the watcher posts it once in the original thread with a leading `<Project>-PM-agent: ` label. Do not also post that response with `gwscli`. Existing open comments are included on the first pass; the reply journal prevents duplicates.
- The legacy per-tab Python helper is separate: it says it delivers only and expects the session to post its answer with a leading `<role-name>-agent: ` label, using dashes between role words. It retains its explicit start-time boundary. See [Hub watch](../../../docs/HUB-WATCH.md).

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
- A missing first line on your page stops delivery to you: put the line back as [hub-page.md](hub-page.md) says.
- If comment delivery lost its record of what it already delivered, the user's comments may arrive twice or not at all. Tell OldBlue; do not reset delivery yourself.
- Never copy a secret into an instruction, a brief or a log. A schedule that needs one uses `bellox credentials run` (task point n).
