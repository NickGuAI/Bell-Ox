# Hub template

[Copy the blank Hub from the release notes](https://github.com/NickGuAI/Bell-Ox/releases/tag/v0.0.0-next.2) to explore the layout. For regular use, run `bellox setup`. It creates the BellOx folder and Hub in Drive and gives you the link. See [Onboarding](../docs/ONBOARDING.md).

The Hub is one Google Doc with tabs: the user gives work by commenting on it, and each Project's PM keeps its own page there. Its layout is the Hub used with OldBlue, with the owner's projects, people, links and private rules taken out. It keeps that Hub's pages, headings, colors, borders, shading and list levels.

```text
 HUB_LAYOUT ───────► bellox hub ensure ──► "BellOx Hub": a Google Doc in the BellOx Drive folder
 src/google/         (setup runs it)        README · Post Office · Projects
 hubTemplate.ts                                                      └─ template
     │                                       │ bellox hub show: its link
     │                                       ▼
     │               hub/HANDOVER.md ──► OldBlue fills it in ──► the user
     │
     └─ template ──► OldBlue, from a Projects comment ──► one page per Project, under Projects
 hub/template/pm-doc ──► the PM, at setup ──────────────► one PM Doc per Project
```

`HUB_LAYOUT` in [`packages/bellox/src/google/hubTemplate.ts`](../packages/bellox/src/google/hubTemplate.ts) is the only copy of the Hub's text and styles, and the CLI ships with it. Setup writes the Hub from it, and BellOx writes each new Project page from its template page; nothing else holds a second copy.

| Page | What it holds | Who writes it |
| --- | --- | --- |
| README | What the Hub is for, who may trigger agents, workspace hygiene | The owner; OldBlue keeps the list in step |
| Post Office | Its rules, then Calendar, Emails and Chats: what needs the owner's review | OldBlue |
| Projects | The Global Rules, then the Projects list, and an Inbox and Message to post for Projects without a PM | OldBlue; the owner decides the rules |
| template, under Projects | The page every new Project starts from: PM line, Project Level Rules, Inbox, Message to post, Workstreams | Nobody: it is copied, never worked in |
| One page per Project, under Projects | Its rules, Inbox, drafts and workstreams | That Project's PM |
| [template/pm-doc.md](template/pm-doc.md) | One PM Doc per Project, the PM's working record | The PM, at its setup |
| [HANDOVER.md](HANDOVER.md) | The text OldBlue gives the user with the Hub's link | OldBlue, at the end of the first run |

## Placeholders

| Placeholder | Filled with | By |
| --- | --- | --- |
| `{{OWNER}}` | The signed-in Google user, as a person mention | Setup |
| `{{HUB_LINK}}`, `{{FOLDER_LINK}}` | The Hub's link and the BellOx Drive folder's link | OldBlue, in the handover |
| `<time>` on the Post Office | When OldBlue last updated the page | OldBlue |
| `<…>` on the template page | The Project's own values; the first line names the PM | BellOx and the PM, when OldBlue creates the Project from a Projects comment |
| `<…>` in the PM Doc template | The PM's record | The PM, at its setup |

## What the other parts rely on

These names and forms are read by agents and by BellOx. Change them only together with the code that reads them.

- **README, "Who may trigger agents":** that exact line, then one person per list line, by default only the owner. The list ends at the next heading.
- **First line of a Project page:** `PM: …`, from the template's first line. BellOx fills in the PM and adds the Project's ID line after it; comment delivery sends the comments on that page to that PM.
- **Reply labels:** every agent comment and reply starts with a leading `<role-name>-agent: ` marker. Role labels use dashes between words: `<Project>-PM-agent:` or `OldBlue-agent:`. The marker prevents re-dispatch; it does not authorize an author. Replies are posted with the user's own Google sign-in, so the label is what tells them from the user's comments.
- **Pages without a first PM line** (README, Post Office, Projects, template, a page whose PM is gone) belong to OldBlue. The template page is never a Project.
- **Section names on a Project page:** Project Level Rules, Inbox, Message to post, Workstreams; each workstream's four parts (outcome, context, todos, work-items) and four groups (Review, In Flight, Completed, Not started), in that order and with the colors the Global Rules list.
- **Projects tab:** the headings Projects, Inbox and Message to post, each followed by its lines, `None.` while there are none.

## Making the Hub

`bellox hub ensure` makes the Hub once the BellOx Drive folder is chosen (`bellox drive ensure --account EMAIL`); native `bellox setup` makes the same Hub itself. Until the folder is chosen it makes nothing and says so. It goes through the Google adapter of task point (e), as the checked account ([GOOGLE.md](../docs/GOOGLE.md)).

```text
Hub recorded for this account? ──yes──► a Google Doc, not in the trash? ──yes──► keep it as it is
        │ no                                   │ deleted for good      │ in the trash
        ▼                                      ▼                       ▼
search the BellOx folder: Google Docs named "BellOx Hub"        stop: restore it first
        ├─ none ──────► make the Hub, record it before writing its pages
        ├─ one ───────► record it, change nothing
        └─ two or more ► stop: list them, change nothing, ask you to keep one
```

1. The Hub is one Google Doc named "BellOx Hub" in the BellOx folder, with the tabs README, Post Office and Projects, and template under Projects.
2. Each page is written from `HUB_LAYOUT` by `hubPageRequests` in `packages/bellox/src/google/hubRender.ts`, into an empty tab.
3. `{{OWNER}}` becomes a mention of the signed-in user.
4. The Hub's ID is saved in `google/hub.json` in the BellOx home, before its pages are written. Later runs reuse it and change nothing; a run that stopped part-way, for example at a sign-in step, is finished by the next one and never made again. A damaged record stops setup with its path and is left in place.
5. A Hub made before this layout keeps its tabs, a top-level Global Rules tab and top-level Project pages included. BellOx does not rewrite it.

`bellox hub show` prints the link that OldBlue puts into the handover, from the record and without contacting Google. Until a finished Hub is recorded it exits 2 and says what to run. Other commands read the record through `readHub(home)` in `packages/bellox/src/google/hub.ts`, never the file itself.

## State

| Part | State |
| --- | --- |
| Layout of the Hub and the Project page | `HUB_LAYOUT`; PM Doc layout and handover text in this folder |
| Making the Hub, printing the link: `bellox hub ensure` (setup runs it), `bellox hub show` | Built (f) |
| Delivering comments and posting answers: `bellox hub watch` | Built (f): `--once` runs one pass; `bellox hub watch` ensures its one-minute schedule. The PM returns a correlated answer envelope and the watcher posts it once in the original thread. See the [operating guide](../docs/HUB-WATCH.md) |
| Checking comment authors against the README list; adding a person by @ mention | The watcher checks display names before delivery and rereads the list each pass. `bellox access list` prints that list by the watcher's rules; `bellox access sync` adds each person mentioned with @ on the README tab to it once, on a schedule every 5 minutes; mentions on other tabs, which agents write, never count. See the [limits](../docs/HUB-WATCH.md#who-may-trigger-agents) |
