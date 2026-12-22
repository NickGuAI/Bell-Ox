# Handover text

This is OldBlue's handover: the Hub link and how to give work, with the placeholders filled in. `bellox setup` prints the Hub link, the Drive folder and OldBlue's session at the end of each run; OldBlue gives the text below when the user asks for it.

- Setup installs the one-minute Hub check itself, as an entry in this machine's crontab. It needs no BellOx server or daemon ([HUB-WATCH.md](../docs/HUB-WATCH.md)).
- A Project's PM is created from a comment on the Projects tab and works in its own private folder in the BellOx home; a comment cannot choose a folder.

---

Your BellOx Hub is ready: {{HUB_LINK}}

It is a Google Doc in the BellOx folder of your Google Drive ({{FOLDER_LINK}}). Everything BellOx makes goes into that folder.

How it works:

1. Each Project gets a page in the Hub, under the Projects tab, kept by its own project manager (PM). The Global Rules every agent follows are at the top of the Projects tab.
2. To give work, select some text on the Project's page and add a comment that says what you want.
3. The PM answers in the comment thread. For larger work it assigns scoped tasks, reviews the evidence, returns corrections to the original workers and posts the verified result in the same thread.
4. When you are done with a thread, resolve it. Agents never resolve your threads.

The README tab lists who may give work by comment. You remain enabled as the authenticated owner. Add guests as native people chips on the single owner-bearing grant line; BellOx also requires verified Google profile identity.

A check runs every minute on this machine, from its crontab: it reads the Hub, passes on the comments of the people on the list and posts the answers in their threads. Keep this machine on with cron running. Comments you leave while it is off wait for its next pass.

To start, comment on the Projects tab with the first Project you want, for example "Start a Project for the spring newsletter". I create the Project and its PM, add its page to the Hub and reply with the link.

---

| Placeholder | Filled with |
| --- | --- |
| `{{HUB_LINK}}` | The Hub's link, as `bellox hub show` prints it |
| `{{FOLDER_LINK}}` | The BellOx Drive folder's link, as `bellox drive show` prints it |
