# Onboarding: from install to your first reply

The path of a new user, from installing BellOx to the first reply that a comment in a Google Doc brings back. Each step links the document that owns it and says whether it is built. Back to the [README](../README.md).

**You cannot follow this path yet: no step is built, starting with the install.** Task point (k) of the [roadmap](../ROADMAP.md#task-points), the clean-machine run, has to pass the whole path before a release.

```text
 Before setup           bellox setup                After setup
 ────────────           ────────────                ───────────
 1 Node.js and BellOx   4 run it                    9  comments read, authors checked
 2 a coding agent       5 this machine signed in    10 first Project: OldBlue replies
 3 Google sign-in       6 BellOx folder in Drive    11 your comment on its page
                        7 OldBlue started           12 the manager replies in the thread
                        8 your Hub and its link     13 a worker, if the guard admits it
                                                    14 kept in memory
```

**Built** means the step works with `main` as it is. **Not built yet** names the [task point](../ROADMAP.md#task-points) that builds it, and says which part, if any, is already in `main`. A command's state in brackets, such as Adapted (c), is the one in [COMMANDS.md](COMMANDS.md#how-to-read-this).

| # | Step | Owner | State |
| --- | --- | --- | --- |
| 1 | Install Node.js, then BellOx: `npm install --global bellox --foreground-scripts`. Use the flag from the first install so engine-download errors and recovery instructions reach the terminal. | [Status](../README.md#status) | Not built yet (b, k): the package in `main` is a skeleton, and there is no release until the clean-machine run (k) passes |
| 2 | Install Codex, or another coding agent such as Claude Code, and sign in to it | [Start an agent session](COMMANDS.md#start-an-agent-session) | Not built yet (b): the agent runners come with the runtime import |
| 3 | Sign in to Google once, with Google's Workspace CLI | [GOOGLE.md](GOOGLE.md#how-you-sign-in) | Not built yet (e): the Google adapter is in `main`; no command calls it |
| 4 | Run `bellox setup` (Adapted (c, e, f)). It does steps 5 to 8 | [Setup and integrations](COMMANDS.md#setup-and-integrations) | Not built yet (c, e, f) |
| 5 | The local sync server starts, and this machine signs in from the terminal: `bellox auth login` (Adapted (c)) | [Working without the HappyHerd interface](RUNTIME-REUSE.md#working-without-the-happyherd-interface) | Not built yet (b, c) |
| 6 | The BellOx folder in your Google Drive is found or created: `bellox drive ensure` (Adapted (e)) | [The BellOx folder](GOOGLE.md#the-bellox-folder) | Not built yet (e): the code that finds or creates the folder is in `main`; no command calls it |
| 7 | OldBlue starts: `bellox oldblue ensure` (Adapted (f)) | [OldBlue, first run](../roles/oldblue.md#first-run) | Built (f): `bellox oldblue ensure` starts OldBlue through the local daemon, once, with its role and memory folder. `bellox setup` does not run it yet |
| 8 | Setup copies your Hub, and OldBlue gives you its link: `bellox hub ensure`, `bellox hub show` (New (f)) | [The copy step](../hub/README.md#the-copy-step), [handover text](../hub/HANDOVER.md) | Built (f): setup runs `bellox hub ensure` once the BellOx Drive folder is chosen. OldBlue's handover is not built yet |
| 9 | BellOx reads new comments in your Hub and passes on only those from people on its list, by default only you: `bellox hub watch` (New (f)), `bellox access list` (New (g)) | [Who may trigger agents](../hub/template/1-readme.md#who-may-trigger-agents), [watcher operating guide](HUB-WATCH.md) | Built: `bellox hub watch` and its schedule (f), and `bellox access list` and `bellox access sync` (g), on the Python watcher's README author rules. Display names are not verified identities; the Doc's sharing controls who can comment |
| 10 | You comment on the Projects tab to start a Project. OldBlue creates it and its manager, and replies in the thread: `bellox project create` (As is), `bellox pm create` (New (f)) | [Create a Project and its PM](../roles/oldblue.md#create-a-project-and-its-pm) | Not built yet (b, f) |
| 11 | You comment on the Project's page, and its manager takes the comment | [Give work](../hub/template/1-readme.md#give-work) | Not built yet (f) |
| 12 | The manager replies in the same comment thread, before it starts the work | [One job, from comment to accepted result](../roles/project-manager.md#one-job-from-comment-to-accepted-result) | Not built yet (f): the Google adapter's reply call is in `main`; nothing posts a reply yet |
| 13 | The manager starts a worker from a brief, once the CPU and memory guard admits the start: `bellox session side-chat create` (Adapted (j)) | [RESOURCE-GUARD.md](RESOURCE-GUARD.md) | Not built yet (b, j): the guard's policy is in `main`; no worker start calls it |
| 14 | OldBlue and the manager keep what they learned for their next session: `bellox memory show` (New (h)) | [MEMORY.md](MEMORY.md), [what the memory jobs need](MEMORY.md#what-the-memory-jobs-need) | Not built yet (h): the design, HappyHerd's memory jobs and the role-folder code are in `main`; no command runs them |
| Optional | A result that is an HTML page becomes a preview in your Vercel account, and you comment on the page: `bellox artifact publish` (New (m)) | [ARTIFACTS.md](ARTIFACTS.md) | Built (m): `bellox artifact` is in `main` and comes with the install (1). Not yet run against a real Vercel account |
