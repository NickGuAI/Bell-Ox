/**
 * The Hub template's first three tabs, as hub/template/1-3 hold them: the CLI
 * ships without that folder, so its text is kept here. hub.test.mjs checks
 * that both stay the same; change them together. The tab of 1-readme.md is
 * named README, because the comment watcher reads its list of who may trigger
 * agents from the tab of that name; the others are named by their first heading.
 */
export interface HubTab {
  /** The file in hub/template. */
  file: string;
  title: string;
  markdown: string;
}

export const HUB_TABS: readonly [HubTab, HubTab, HubTab] = [
  {
    file: '1-readme.md',
    title: 'README',
    markdown: `# BellOx Hub

This Doc is where you give work to your agents and watch it move. Each Project has a page here, kept by its project manager (PM). OldBlue looks after this README, the Projects tab and the Global Rules.

\`\`\`text
 you comment on a Project's page ──► its PM answers in the thread and starts the work
                                     │
 the item's line on the page moves:  ▼
 Not started ──► In Flight ──► Completed, with a link
                     └───► Review, when it waits for you
\`\`\`

## Give work

1. Open the Project's page in the tabs on the left.
2. Select some text, such as a workstream's name or an item, and add a comment that says what you want, in your own words.
3. The PM answers in the thread. Every agent comment and reply starts with a role marker: \`<Project>-PM-agent: \` or \`OldBlue-agent: \`, with dashes between role words. Your comments need no marker.
4. The work shows on the item's line. What waits for you is under Review, or in the page's Inbox.
5. Resolve the thread when you are done with it. Agents never resolve your threads.

For anything that is not about one Project, such as a new Project or a question across Projects, comment on the Projects tab. OldBlue answers there.

## Who may trigger agents

Only the people on this list can give work by comment. Comments from anyone else reach no agent and receive no answer. The default is your signed-in Google profile's name.

BellOx matches display names exactly, including case, after trimming surrounding spaces. A display name is not a verified identity: another person can choose the same name. This Doc's sharing controls who can comment at all; its edit access controls who can change this list.

- {{OWNER}}

Pending suggestions do not add names; accept the edit first. An empty list stops all comment dispatch.

To add someone, type @ and their name on a new line of this list, and pick them. BellOx adds them to its list on its next run. Someone you mention with @ elsewhere on this tab is added to the list once, within a few minutes; a mention on another tab adds nobody, since agents write those pages. To remove someone, delete their line; BellOx does not add them back.

## Tabs

| Tab | What it holds | Who writes it |
| --- | --- | --- |
| README | This guide and the list of who may trigger agents | You; OldBlue keeps the list in step |
| Projects | Every Project, its PM and its page; an Inbox for Projects without a PM | OldBlue |
| Global Rules | The rules every agent follows | You; agents may propose, you decide |
| One page per Project | Its rules, Inbox, drafts and workstreams | That Project's PM |

## Files and folders

- Everything BellOx makes lives in the BellOx folder of your Google Drive: this Hub, one folder per Project, each Project's PM Doc and finished work, and backups.
- Agents never leave a file at the top of your Drive.
- Agents move a leftover to the trash only when nothing needs it and nothing links to it. They never delete anything for good.
- File names start with the date, then say what the file is, for example \`2026-01-31 Launch checklist\`. A Project may agree its own convention; its PM Doc records it.
`,
  },
  {
    file: '2-projects.md',
    title: 'Projects',
    markdown: `# Projects

One line per Project. OldBlue keeps this list in step with the project managers BellOx runs. To start a Project, comment here with what it is for.

Inbox holds what needs your decision for a Project that has no PM yet, and Message to post holds drafts for such a Project; a Project with a PM keeps both on its own page.

### Projects

- None.

### Inbox

- None.

### Message to post

- None.
`,
  },
  {
    file: '3-global-rules.md',
    title: 'Global Rules',
    markdown: `# Global Rules

Every agent follows these rules. Add your own under "Your rules". A rule for one Project only goes on its page, under Project Level Rules.

### Rules

1. Nothing leaves without your yes. Messages, e-mails and posts stay drafts, under "Message to post", until you say send. Sharing, publishing, deleting and anything else that is hard to undo also wait for your yes.
2. Only you resolve your comment threads. Agents answer in the thread and leave it open.
3. Agents keep the text your comments are anchored on. To move or remove commented text, they ask you first.
4. One Project, one PM. A PM works only on its own Project and writes only its own page; OldBlue handles what crosses Projects.
5. Workers start fresh and work only from their brief. A result counts as done only after a review and the PM's acceptance.
6. Files go into the Project's folder in the BellOx Drive folder, never the top of your Drive. Nothing is deleted for good.
7. No secret goes into a Doc, a comment, a brief or a log. Agents use saved credentials only through \`bellox credentials run\`.
8. Plain words and short lines. Detail goes into the PM Doc or the source a line links to.
9. Every agent comment and reply in the Hub starts with \`<role-name>-agent: \`, with dashes between role words, such as \`OldBlue-agent: \`. Human comments need no marker; the marker grants no permission.

### Your rules

- None.
`,
  },
];
