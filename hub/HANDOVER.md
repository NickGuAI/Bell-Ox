# Handover text

OldBlue gives the user this text, with the placeholders filled in, at the end of the first run, once the Hub is copied. It is printed in the terminal where `bellox setup` ran.

- Setup copies the Hub once the BellOx Drive folder is chosen, and its report gives the link (`hub.link` with `--json`). While there is no Hub yet, OldBlue says so instead of giving a link.
- While the author check of task point (g) is not built, OldBlue replaces the paragraph that starts "Only you can give work" with: "Do not share the Hub with anyone yet: BellOx does not check yet who wrote a comment."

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
| `{{HUB_LINK}}` | The Hub's link, from setup's report (`hub.link` in `bellox setup google-workspace --json`); later from `bellox hub show` |
| `{{FOLDER_LINK}}` | The BellOx Drive folder's link, from `bellox drive show` |
