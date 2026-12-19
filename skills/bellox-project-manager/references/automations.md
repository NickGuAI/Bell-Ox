# Schedules: comment delivery and the follow-up job

Load when you create, change, repair or check a schedule. Do not load for ordinary work or to act on a delivered comment.

```text
 every minute, no model                      a few times a working day, an agent run
 ──────────────────────                      ───────────────────────────────────────
 bellox hub watch                            follow-up job of one Project
   reads new comments in the Hub               reads PM Doc, page, workers
   page with a PM line ─► that PM              something waits ─► one reminder to the PM
   other tabs ──────────► OldBlue              nothing waits ───► nothing
   receiving session replies in the thread
                                             one per Project · owned by its PM
```

## Comment delivery

- A schedule runs `bellox hub watch` every minute, as an exec schedule (`--rail exec`) that starts no agent. `--rail exec` and `--tag` are options of `automation create` in the HappyHerd command it is carried over from; `docs/COMMANDS.md` shows only its short form. `bellox hub watch` is new, task point f, and not built yet. It is the comment watcher used with HappyHerd, carried over; whether one schedule serves the whole Hub or each page has its own, and how a page's start time is passed to it, are settled when it is built.
- It delivers each new comment on a page to the session named on that page's first line, and comments on the other tabs to OldBlue. Only comments from people on the README's list are delivered (task point g). The receiving session posts its answer in the comment's thread with `gwscli`, starting with its name and a colon (`<Project> PM:` or `OldBlue:`). Comments made before your start time, in the PM Doc, are not delivered to you.
- Make sure that delivery covers your page: when each page has its own schedule, create yours with your start time; when one schedule serves the Hub, check that it exists. Either way, check with `bellox automation list --json`, and that it ran with `bellox automation history ID --json`. If it is missing or failing and is not yours, tell OldBlue.
- It finds a comment's page from the comment's anchor, so the text a comment is anchored on must stay, as [hub-page.md](hub-page.md#comments-on-the-page) says.

## Follow-up job

- Reuse an existing job and its schedule. For a new one, pick a few runs on working days, in the user's timezone:

```text
bellox automation create --name "<Project> PM follow-up" --kind scheduled \
  --instruction "<instruction, below>" --schedule "0 9,13,17 * * 1-5" \
  --timezone <IANA timezone> --workspace <absolute path> --rail codex \
  --tag pm --tag pm:<page>
```

- `<absolute path>` is your working folder, `<IANA timezone>` the user's timezone from your PM Doc, and `<page>` your page's tab name in lower case, with hyphens for spaces.
- `automation create` is adapted in task point h: the schedule belongs to a role, this PM, in place of a Commander. The name of the option for that is not settled yet.
- The instruction names only the Project, the PM session it reminds (by session ID), the page, the PM Doc, and anything it tracks outside them, then says: load the skill `bellox-project-manager` and do its section "Your follow-up job".
- A job is proven by its history and the records it left, not by being in the list.

## Repair

- Repair what a run shows, not what you suppose: read the failed run with `bellox automation history ID --json` and fix the fault it shows. Report a blocker that remains to OldBlue.
- A missing first line on your page stops delivery to you: put the line back as [hub-page.md](hub-page.md) says.
- If comment delivery lost its record of what it already delivered, the user's comments may arrive twice or not at all. Tell OldBlue; do not reset delivery yourself.
- Never copy a secret into an instruction, a brief or a log. A schedule that needs one uses `bellox credentials run` (task point n).
