# Data policy

```text
                       ┌─► Google Workspace (your sign-in, through gwscli): Hub, comments, replies, Drive, Sheets
 your machine          ├─► your coding agent (Codex or Claude Code, your account): role turns and workers
 ~/.bellox  ── bellox ─┼─► GitHub (a named credential): private backup store, UWA archive    ← only when chosen
 records stay here     ├─► Vercel (your account, through vercel): HTML artifacts             ← only on publish
                       └─► another machine (SSH) or an installed HappyHerd: one worker brief  ← only on that route
```

BellOx keeps its records in the BellOx home, `BELLOX_HOME_DIR` or by default
`~/.bellox`, and never reads a HappyHerd home. It has no BellOx account or
server and sends no usage reports, push notifications, voice requests or
remote logs: those belonged to HappyHerd's runtime and were removed with it
([RUNTIME-REUSE.md](RUNTIME-REUSE.md)). Data leaves the machine only through
the tools below, each with its own sign-in.

| Destination | What is sent | When | How to stop it |
| --- | --- | --- | --- |
| Google Workspace, through Google's Workspace CLI | Reads of the Hub Doc and its comments; replies in comment threads; the BellOx Drive folder, the Hub copy and its tabs; Drive backup snapshots and archives; the encrypted `credentials` Sheet | `bellox setup`; each Hub check pass; `drive`, `hub`, `access`, `credentials`, and `backup` with Drive selected | Remove the crontab block ([HUB-WATCH.md](HUB-WATCH.md)); do not run the commands |
| npm registry | A request for Google's Workspace CLI | `bellox setup`, only when gwscli is missing | Install gwscli yourself |
| Your coding agent: Codex or Claude Code | Each turn's prompt: the comment, the thread's allowed text, the brief, and the role's memory | OldBlue and PM turns, and workers through `--via codex` or `--via claude` | Stop the Hub check; do not send |
| GitHub, with a named credential from the `credentials` Sheet | Backup snapshots and archives to one private repository; UWA questions, answers and acceptance in a private Discussions repository; public read-only lookups with a separate credential | `bellox backup store github` and later backups; `bellox archive`; owner-authorized UWA delivery | Select `backup store drive`; revoke the credential; `archive revoke` |
| Vercel, through the `vercel` CLI in your account | The artifact's files; replies and resolutions on its comments | `bellox artifact publish`, `reply`, `resolve`; `comments` reads | Do not publish |
| Another machine over OpenSSH | One worker brief and its result | `bellox worker --via ssh`, with both machines named in `native/remote.json` | Remove the entry |
| An installed HappyHerd | One worker brief | `bellox worker --via happyherd` | Use another route |

Archive commands always print their diagnostics locally, and their JSON output
stays one document, even with the old remote-logging variables set. Nothing in
this table runs at install time: the package has no install script. The
Cowork connector speaks only to Cowork on the same machine, and only after you
confirm a send.

Tests use offline fakes for every destination; they do not record a live
network round. See row d in [CI.md](CI.md).
