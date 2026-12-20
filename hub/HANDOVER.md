# Handover text

Bare `bellox setup` prints this text in its terminal at the end of the first run, once the Hub is copied, with the placeholders filled in. It is OldBlue's handover, and OldBlue gives the same text when the user asks for it.

- Setup prints one line for each step first: the Google account, the BellOx Drive folder, the Hub and OldBlue. When steps remain, for example while OldBlue cannot run before a coding agent is ready, setup lists them next, so the user sees what remains before this text asks for a comment. While there is no Hub, setup prints no handover.
- Setup turns on no comment watcher and installs no schedule. The text gives the user that step: `bellox hub watch --json`, once the BellOx daemon and OldBlue run ([HUB-WATCH.md](../docs/HUB-WATCH.md)).
- The CLI carries this text in `packages/bellox/src/terminalSetup/firstRun.ts`, and its test checks that it matches the text between the two rules below: change both together.

---

Your BellOx Hub is ready: {{HUB_LINK}}

It is a Google Doc in the BellOx folder of your Google Drive ({{FOLDER_LINK}}). Everything BellOx makes goes into that folder.

How it works:

1. Each Project gets a page in the Hub, kept by its own project manager (PM).
2. To give work, select some text on the Project's page and add a comment that says what you want.
3. The PM answers in the comment thread, starts the work, and shows it on the page: In Flight while it runs, Review when it waits for you, Completed with a link when it is done.
4. When you are done with a thread, resolve it. Agents never resolve your threads.

The README tab lists who may give work by comment. At first the list holds only you; to add someone, type @ and their name in that list.

Comments get answers only while the comment watcher runs, and you turn it on yourself. Once the BellOx daemon and OldBlue are running, run this in a terminal on this machine:

    bellox hub watch --json

It sets up one automation that, every minute, reads the Hub, passes on the comments of the people on the list and posts the answers in their threads. Comments you leave before that wait for its first pass.

To start, comment on the Projects tab with the first Project you want and the folder on this machine for its work, as the absolute path of a folder that exists, for example "Start a Project for the spring newsletter in /path/to/newsletter". If the path is missing, or the folder does not exist, I ask you for it before I create anything. Then I create the Project and its PM, and add its page to the Hub.

---

| Placeholder | Filled with |
| --- | --- |
| `{{HUB_LINK}}` | The Hub's link, as `bellox hub show` prints it |
| `{{FOLDER_LINK}}` | The BellOx Drive folder's link, as `bellox drive show` prints it |
