# Handover text

Bare `bellox setup` prints this text in its terminal at the end of the first run, once the Hub is copied, with the placeholders filled in. It is OldBlue's handover, and OldBlue gives the same text when the user asks for it.

- Setup prints it after one line for each step: the Google account, the BellOx Drive folder, the Hub and OldBlue. While there is no Hub, setup prints no handover and names the next steps instead.
- The text is the same while OldBlue cannot run yet, for example before a coding agent is ready; setup's next steps then say what OldBlue needs.
- The CLI carries this text in `packages/bellox/src/terminalSetup/firstRun.ts`, and its test checks that it matches the text between the two rules below: change both together.

---

Your BellOx Hub is ready: {{HUB_LINK}}

It is a Google Doc in the BellOx folder of your Google Drive ({{FOLDER_LINK}}). Everything BellOx makes goes into that folder.

How it works:

1. Each Project gets a page in the Hub, kept by its own project manager (PM).
2. To give work, select some text on the Project's page and add a comment that says what you want.
3. The PM answers in the comment thread, starts the work, and shows it on the page: In Flight while it runs, Review when it waits for you, Completed with a link when it is done.
4. When you are done with a thread, resolve it. Agents never resolve your threads.

Only you can give work by comment. The README tab lists who may; to add someone, type @ and their name in that list.

To start, comment on the Projects tab with the first Project you want, for example "Start a Project for the spring newsletter". I will create it and its PM, and add its page to the Hub.

---

| Placeholder | Filled with |
| --- | --- |
| `{{HUB_LINK}}` | The Hub's link, as `bellox hub show` prints it |
| `{{FOLDER_LINK}}` | The BellOx Drive folder's link, as `bellox drive show` prints it |
