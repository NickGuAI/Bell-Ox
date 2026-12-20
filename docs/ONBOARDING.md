# Onboarding: from install to your first reply

The path of a new user, from installing BellOx to the first reply that a comment in a Google Doc brings back. Each step links the document that owns it and says whether it is built. Back to the [README](../README.md).

**You cannot follow this path yet: there is no release to install (step 1), and Projects with their managers (steps 10 to 12) are not built.** Task point (k) of the [roadmap](../ROADMAP.md#task-points), the clean-machine run, has to pass the whole path before a release.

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
| 1 | Install Node.js, then BellOx: `npm install --global bellox --foreground-scripts`. Use the flag from the first install so engine-download errors and recovery instructions reach the terminal. | [Status](../README.md#status) | Not built yet (k): `main` packs the whole command line tool, and CI installs the tarball on Linux, macOS and Windows; there is no release until the clean-machine run (k) passes |
| 2 | Install Codex, or another coding agent such as Claude Code, and sign in to it | [Start an agent session](COMMANDS.md#start-an-agent-session) | Built (b): the runtime import brought the coding-agent runners; you install the agent and sign in to it yourself |
| 3 | Sign in to Google once, with Google's Workspace CLI | [GOOGLE.md](GOOGLE.md#how-you-sign-in) | Built (e): `bellox setup google-workspace` installs gwscli; you run its sign-in once, and it serves the Hub, comments and Drive |
| 4 | Run `bellox setup` (Adapted (c, e, f)). It does steps 5 to 8 | [Setup and integrations](COMMANDS.md#setup-and-integrations) | Not built yet (e, f): bare `bellox setup` does step 5 (c), and `bellox setup google-workspace` does step 8 once step 6 has chosen the folder; steps 6 and 7 are not in setup yet |
| 5 | The local sync server starts, and this machine signs in from the terminal: bare `bellox setup` (Adapted (c)) | [Terminal first run](terminal-first-run.md), [working without the HappyHerd interface](RUNTIME-REUSE.md#working-without-the-happyherd-interface) | Built (c): setup starts or reuses the bundled server and creates or restores the account; a second machine links with `bellox setup --server URL --link-account` and is approved with `bellox machine auth approve`. Not yet run on two physical machines |
| 6 | The BellOx folder in your Google Drive is found or created: `bellox drive ensure` (Adapted (e)) | [The BellOx folder](GOOGLE.md#the-bellox-folder) | Built (e): `bellox drive ensure` finds or creates the folder; `bellox setup` does not run it yet |
| 7 | OldBlue starts: `bellox oldblue ensure` (Adapted (f)) | [OldBlue, first run](../roles/oldblue.md#first-run) | Built (f): `bellox oldblue ensure` starts OldBlue through the local daemon, once, with its role and memory folder. `bellox setup` does not run it yet |
| 8 | Setup copies your Hub, and OldBlue gives you its link: `bellox hub ensure`, `bellox hub show` (New (f)) | [The copy step](../hub/README.md#the-copy-step), [handover text](../hub/HANDOVER.md) | Built (f): setup runs `bellox hub ensure` once the BellOx Drive folder is chosen. OldBlue's handover is not built yet |
| 9 | BellOx reads new comments in your Hub and passes on only those from people on its list, by default only you: `bellox hub watch` (New (f)), `bellox access list` (New (g)) | [Who may trigger agents](../hub/template/1-readme.md#who-may-trigger-agents), [watcher operating guide](HUB-WATCH.md) | Built: `bellox hub watch` and its schedule (f), and `bellox access list` and `bellox access sync` (g), on the Python watcher's README author rules. Display names are not verified identities; the Doc's sharing controls who can comment |
| 10 | You comment on the Projects tab to start a Project. OldBlue creates it and its manager, and replies in the thread: `bellox project create` (As is), `bellox pm create` (New (f)) | [Create a Project and its PM](../roles/oldblue.md#create-a-project-and-its-pm) | Not built yet (f): `bellox project create` is in `main` (b); `bellox pm create` is not |
| 11 | You comment on the Project's page, and its manager takes the comment | [Give work](../hub/template/1-readme.md#give-work) | Not built yet (f): `bellox hub watch` passes an allowed comment to its Project's manager, but no command creates a manager yet (step 10) |
| 12 | The manager replies in the same comment thread, before it starts the work | [One job, from comment to accepted result](../roles/project-manager.md#one-job-from-comment-to-accepted-result) | Not built yet (f): `bellox hub watch` posts a manager's answer in the same thread; managers come with step 10 |
| 13 | The manager starts a worker from a brief, once the CPU and memory guard admits the start: `bellox session side-chat create` (Adapted (j)) | [RESOURCE-GUARD.md](RESOURCE-GUARD.md) | Built (b, j): the daemon starts a worker only when its CPU and memory guard admits it; managers that start workers come with step 10 |
| 14 | OldBlue and the manager keep what they learned for their next session: `bellox memory show` (New (h)) | [MEMORY.md](MEMORY.md), [what the memory jobs need](MEMORY.md#what-the-memory-jobs-need) | Built (h): `bellox memory` lists and shows each role's memory and runs the two memory jobs on the BellOx home; the jobs do not run on Windows |
| Optional | A result that is an HTML page becomes a preview in your Vercel account, and you comment on the page: `bellox artifact publish` (New (m)) | [ARTIFACTS.md](ARTIFACTS.md) | Built (m): `bellox artifact` is in `main` and comes with the install (1). Not yet run against a real Vercel account |
