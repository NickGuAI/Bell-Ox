# Hub template

The Hub is one Google Doc with tabs: the user gives work by commenting on it, and each Project's PM keeps its own page there. This folder holds the template the first run copies for each user, and the text OldBlue gives the user with the link.

```text
 hub/template/1-3 ──► bellox hub ensure ──► "BellOx Hub": a Google Doc in the BellOx
                      copies once, fills     Drive folder, tabs README · Projects ·
                      the placeholders       Global Rules
                      (not built yet)          │ bellox hub show: its link
                                               ▼
 hub/HANDOVER.md ─────────────────────────► OldBlue fills it in ──► the user

 hub/template/4-project-page ──► bellox pm create (not built yet) ──► one page per Project
 hub/template/pm-doc ──────────► the PM, at setup ─────────────────► one PM Doc per Project
```

| File | Becomes | When |
| --- | --- | --- |
| [template/1-readme.md](template/1-readme.md) | Tab "README": how to give work, who may trigger agents, the tabs, files and folders | First run |
| [template/2-projects.md](template/2-projects.md) | Tab "Projects": the Projects and their PMs, and an Inbox for Projects without a PM | First run |
| [template/3-global-rules.md](template/3-global-rules.md) | Tab "Global Rules": the rules every agent follows | First run |
| [template/4-project-page.md](template/4-project-page.md) | One tab per Project, the PM's page, with the four work-item groups | When a PM is created |
| [template/pm-doc.md](template/pm-doc.md) | One PM Doc per Project, the PM's working record | At the PM's setup |
| [HANDOVER.md](HANDOVER.md) | The text OldBlue gives the user with the Hub's link | End of the first run |

## Placeholders

| Placeholder | Filled with | By |
| --- | --- | --- |
| `{{OWNER}}` | The signed-in Google user, as a person mention | The copy step |
| `{{HUB_LINK}}`, `{{FOLDER_LINK}}` | The Hub's link and the BellOx Drive folder's link | OldBlue, in the handover |
| `<…>` in the page template | The Project's own values; the first line names the PM's session | The PM, at its setup: `bellox pm create` adds the page with the placeholders in place |
| `<…>` in the PM Doc template | The PM's record | The PM, at its setup |

## What the other parts rely on

These names and forms are read by agents and by BellOx. Change them only together with the skills in `skills/` and the comment watcher.

- **First line of a Project page:** `PM: <Project> PM, session <session-id>. [PM Doc](<link>)`. Comment delivery sends the comments on that tab to that session. `<Project>` has no commas or full stops.
- **Reply labels:** a PM's replies start with `<Project> PM:` and OldBlue's with `OldBlue:`. Replies are posted with the user's own Google sign-in, so the label is what tells them from the user's comments.
- **Tabs without a first PM line** (README, Projects, Global Rules, a page whose PM is gone) belong to OldBlue.
- **README, "Who may trigger agents":** one person per line. By default only the user who ran setup.
- **README, "Files and folders":** the folder and naming rules the PM skill points to.
- **Section names on a Project page:** Project Level Rules, Inbox, Message to post, Workstreams; each workstream's four parts (outcome, context, todos, work-items) and four groups (Review, In Flight, Completed, Not started), in that order.
- **Lines on the Projects tab:** under Projects, `<Project>: [page](<link>) · PM session <session-id> · [folder](<link>) · <state>`; under Inbox and Message to post, the same line forms as on a Project page.

## The copy step is open

`bellox hub ensure` (new, task point f, not built yet) needs the Google adapter of task point (e). As `docs/GOOGLE.md` lists it, the adapter copies files and uploads them unconverted, but cannot yet create or write a Google Doc: the copy step needs that operation too, and so does `bellox pm create` to add a page. What it has to do:

1. When the BellOx Drive folder has no Hub, create one Google Doc named "BellOx Hub" in it, with one tab per file `template/1-*` to `template/3-*`, in file-name order, the tab named by the file's first heading.
2. Keep headings, nested lists and their numbering, links and code blocks. The work-item lists of a Project page are numbered 1, a, i.
3. Fill `{{OWNER}}` with the signed-in user.
4. Save the Hub's ID in BellOx's local settings. When a Hub already exists, change nothing and return its link.

`bellox hub show` (new, not built yet) prints the link that OldBlue puts into the handover.

## State

| Part | State |
| --- | --- |
| Template, page layout, PM Doc layout, handover text | In this folder |
| Copying the template, printing the link: `bellox hub ensure`, `bellox hub show` | New (f), not built yet |
| Delivering comments and posting answers: `bellox hub watch` | Python watcher shipped; runtime commands, the CLI wrapper and scheduling still need wiring. The receiving session posts answers. See the [operating guide](../docs/HUB-WATCH.md) |
| Checking comment authors against the README list; adding a person by @ mention | The watcher checks display names before delivery and rereads the list each pass. `bellox access list` and `bellox access sync` are not wired; the helper needs no separate sync command. See the [limits](../docs/HUB-WATCH.md#who-may-trigger-agents) |
