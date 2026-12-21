# Hub template

The default `bellox setup` creates the BellOx Drive folder and copies this template itself: see [Onboarding](../docs/ONBOARDING.md).

The Hub is one Google Doc with tabs: the user gives work by commenting on it, and each Project's PM keeps its own page there. This folder holds the template the first run copies for each user, and the text OldBlue gives the user with the link.

```text
 hub/template/1-3 ──► bellox hub ensure ──► "BellOx Hub": a Google Doc in the BellOx
                      (setup runs it):      Drive folder, tabs README · Projects ·
                      copies once, when the Global Rules
                      Drive folder is chosen  │ bellox hub show: its link
                                              ▼
 hub/HANDOVER.md ───────────────────────────► OldBlue fills it in ──► the user

 hub/template/4-project-page ──► bellox pm create ──────────────────► one page per Project
 hub/template/pm-doc ──────────► the PM, at setup ─────────────────► one PM Doc per Project
```

| File | Becomes | When |
| --- | --- | --- |
| [template/1-readme.md](template/1-readme.md) | Tab "README": how to give work, who may trigger agents, the tabs, files and folders | Setup, once the BellOx Drive folder is chosen |
| [template/2-projects.md](template/2-projects.md) | Tab "Projects": the Projects and their PMs, and an Inbox for Projects without a PM | Setup, as above |
| [template/3-global-rules.md](template/3-global-rules.md) | Tab "Global Rules": the rules every agent follows | Setup, as above |
| [template/4-project-page.md](template/4-project-page.md) | One tab per Project, the PM's page, with the four work-item groups | When a PM is created |
| [template/pm-doc.md](template/pm-doc.md) | One PM Doc per Project, the PM's working record | At the PM's setup |
| [HANDOVER.md](HANDOVER.md) | The text OldBlue gives the user with the Hub's link | End of the first run |

## Placeholders

| Placeholder | Filled with | By |
| --- | --- | --- |
| `{{OWNER}}` | The signed-in Google user, as a person mention. When Google gives no display name it stays, and the comment watcher reads it as the owner | The copy step |
| `{{HUB_LINK}}`, `{{FOLDER_LINK}}` | The Hub's link and the BellOx Drive folder's link | OldBlue, in the handover |
| `<…>` in the page template | The Project's own values; the first line names the PM's session | The PM, at its setup: `bellox pm create` adds the page with the placeholders in place |
| `<…>` in the PM Doc template | The PM's record | The PM, at its setup |

## What the other parts rely on

These names and forms are read by agents and by BellOx. Change them only together with the skills in `skills/` and the comment watcher.

- **First line of a Project page:** `PM: <Project> PM, session <session-id>. [PM Doc](<link>)`. Comment delivery sends the comments on that tab to that session. `<Project>` has no commas or full stops.
- **Reply labels:** every agent comment and reply starts with a leading `<role-name>-agent: ` marker. Role labels use dashes between words: `<Project>-PM-agent:` or `OldBlue-agent:`. The marker prevents re-dispatch; it does not authorize an author. Replies are posted with the user's own Google sign-in, so the label is what tells them from the user's comments.
- **Tabs without a first PM line** (README, Projects, Global Rules, a page whose PM is gone) belong to OldBlue.
- **README, "Who may trigger agents":** one person per line. By default only the user who ran setup.
- **README, "Files and folders":** the folder and naming rules the PM skill points to.
- **Section names on a Project page:** Project Level Rules, Inbox, Message to post, Workstreams; each workstream's four parts (outcome, context, todos, work-items) and four groups (Review, In Flight, Completed, Not started), in that order.
- **Lines on the Projects tab:** under Projects, `<Project>: [page](<link>) · PM session <session-id> · [folder](<link>) · <state>`; under Inbox and Message to post, the same line forms as on a Project page.

## The copy step

`bellox hub ensure` copies the template once the BellOx Drive folder is chosen (`bellox drive ensure --account EMAIL`); `bellox setup google-workspace`, or `bellox setup --all`, runs it once Google Workspace is ready. Until the folder is chosen it copies nothing and says so. It goes through the Google adapter of task point (e), as the checked account ([GOOGLE.md](../docs/GOOGLE.md)).

```text
Hub recorded for this account? ──yes──► a Google Doc, not in the trash? ──yes──► keep it as it is
        │ no                                   │ deleted for good      │ in the trash
        ▼                                      ▼                       ▼
search the BellOx folder: Google Docs named "BellOx Hub"        stop: restore it first
        ├─ none ──────► copy the template, record it before filling in its tabs
        ├─ one ───────► record it, change nothing
        └─ two or more ► stop: list them, change nothing, ask you to keep one
```

1. The copy is one Google Doc named "BellOx Hub" in the BellOx folder. Drive converts `template/1-readme.md` into its first tab, named README, the name the comment watcher reads; the tabs Projects and Global Rules follow from `template/2-*` and `template/3-*`, each named by its first heading.
2. Headings, lists and their numbering, inline code, and the README's table and code block are kept. The later tabs are written with Docs requests, which take headings, bulleted and numbered lists, inline code and links; a template that needs more fails BellOx's tests before it ships.
3. `{{OWNER}}` becomes a mention of the signed-in user.
4. The Hub's ID is saved in `google/hub.json` in the BellOx home, before its tabs are filled in. Later runs reuse it and change nothing; a run that stopped part-way, for example at a sign-in step, is finished by the next one and never copied again. A damaged record stops setup with its path and is left in place.

The CLI carries the template's text in `packages/bellox/src/google/hubTemplate.ts`, and its tests check that it matches these files: change both together. Nested lists, which a Project page uses, come with `bellox pm create`.

`bellox hub show` prints the link that OldBlue puts into the handover, from the record and without contacting Google. Until a finished Hub is recorded it exits 2 and says what to run. Other commands read the record through `readHub(home)` in `packages/bellox/src/google/hub.ts`, never the file itself.

## State

| Part | State |
| --- | --- |
| Template, page layout, PM Doc layout, handover text | In this folder |
| Copying the template, printing the link: `bellox hub ensure` (setup runs it), `bellox hub show` | Built (f) |
| Delivering comments and posting answers: `bellox hub watch` | Built (f): `--once` runs one pass; `bellox hub watch` ensures its one-minute schedule. The PM returns a correlated answer envelope and the watcher posts it once in the original thread. See the [operating guide](../docs/HUB-WATCH.md) |
| Checking comment authors against the README list; adding a person by @ mention | The watcher checks display names before delivery and rereads the list each pass. `bellox access list` prints that list by the watcher's rules; `bellox access sync` adds each person mentioned with @ on the README tab to it once, on a schedule every 5 minutes; mentions on other tabs, which agents write, never count. See the [limits](../docs/HUB-WATCH.md#who-may-trigger-agents) |
