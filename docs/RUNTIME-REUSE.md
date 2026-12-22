# How OxBell relates to HappyHerd

```text
 HappyHerd dc23a56                      OxBell before                     OxBell now
 ─────────────────                      ─────────────                     ──────────
 sync server, database, Redis,   ─────► imported, built, not shipped ───► removed
   voice, push, account control
 daemon, agent runners, sessions, ─────► imported, callable with a ─────► removed
   side chats, sign-in, schedules        HappyHerd server you run
 memory observation and cleanup  ─────► shipped as Python jobs ─────────► observer + skills
                                                                         one reflection agent
 an installed HappyHerd          ◄───── oxbell worker --via happyherd ──  unchanged: used from outside
```

**Short answer.** OxBell began as HappyHerd's runtime with a bot layer on top. Its native default path replaced the runtime, and the runtime has now been removed: OxBell installs once, as one npm package with three runtime dependencies, and runs Codex or Claude Code sessions directly, with Google's Workspace CLI and one cron entry. No HappyHerd server, daemon, account or app takes part. What OxBell still takes from HappyHerd is its adapted observer and memory file layout, and, only for one worker route, a HappyHerd you installed yourself.

Back to the [roadmap](../ROADMAP.md). Every command is listed in [COMMANDS.md](COMMANDS.md); [PROVENANCE.md](PROVENANCE.md) records what was imported and what was removed.

```mermaid
flowchart TB
    subgraph GOOGLE["Google Workspace, through gwscli, one sign-in"]
        HUB["Hub Doc<br/>README: who may trigger"]
        COMMENT["Comment on a tab"]
        REPLY["Reply in the<br/>comment thread"]
        DRIVE["OxBell folder in Drive<br/>backups, credentials Sheet"]
    end

    subgraph MACHINE["Your machine: oxbell"]
        CRON["cron: oxbell hub watch --once<br/>every minute"]
        WATCH["Native Hub check<br/>author check"]
        OLDBLUE["OldBlue<br/>Codex or Claude Code"]
        PM["Project manager<br/>Codex or Claude Code"]
        GUARD["CPU and memory guard"]
        WORKER["Worker<br/>codex, claude, ssh, happyherd"]
        FILES["Role memory<br/>local Markdown"]
        MEMJOBS["Memory jobs<br/>observer + skill-driven reflection"]
        BACKUP["Backup, archive,<br/>checked restore"]
    end

    HH["Installed HappyHerd<br/>optional, separate"]

    CRON --> WATCH
    COMMENT --> WATCH
    HUB --> WATCH
    WATCH --> OLDBLUE
    WATCH --> PM
    OLDBLUE -->|creates| PM
    PM -->|brief| GUARD
    GUARD --> WORKER
    WORKER -->|result| PM
    PM -->|answer| REPLY
    WORKER -.->|--via happyherd| HH
    FILES --> OLDBLUE
    FILES --> PM
    MEMJOBS --> FILES
    FILES --> BACKUP
    BACKUP --> DRIVE

    classDef reused fill:#dbeafe,stroke:#2563eb,color:#0f172a
    classDef native fill:#dcfce7,stroke:#16a34a,color:#0f172a
    classDef optional fill:#f1f5f9,stroke:#94a3b8,color:#475569,stroke-dasharray: 5 5
    class MEMJOBS reused
    class CRON,WATCH,OLDBLUE,PM,GUARD,WORKER,FILES,BACKUP,HUB,COMMENT,REPLY,DRIVE native
    class HH optional
```

**Blue**: memory jobs, with an adapted observer and skill-driven reflection. **Green**: OxBell's own native code. **Grey, dashed**: optional, outside OxBell.

## What OxBell still takes from HappyHerd

| Part | How | Where |
| --- | --- | --- |
| Memory observer | Adapted in `packages/oxbell/memory/`; `oxbell memory observe` runs it with the OxBell home. Reflection now uses one agent following cleanup and distillation skills: repeated rules go to OldBlue’s `RULE_CANDIDATES.md` for the owner’s Hub Global Rules decision. It checks against command-owned baselines; distill edits no seat memory or page. | [MEMORY.md](MEMORY.md) |
| Role folder layout | `commanders/<role>/COMMANDER.md` and its three memory files, so memory stays in place. Reflection uses the same local seat roster exposed by `oxbell commander list --json`. | [MEMORY.md](MEMORY.md) |
| An installed HappyHerd | `oxbell worker --via happyherd` runs the installed `happyherd` command to start, follow and archive one worker session. OxBell bundles none of it and never reads `~/.happyherd`. | [packages/oxbell/README.md](../packages/oxbell/README.md#workers) |

## What was removed

All of it came from HappyHerd at commit [`dc23a56`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206) and was removed in one change, once the native path had replaced it.

| Removed | What it was | What OxBell does instead |
| --- | --- | --- |
| Sync server and its self-host launcher | Accounts, machines, Projects and session history, on a Prisma/PGlite database, with Redis, ElevenLabs voice, Expo push and MinIO storage | Records stay in the OxBell home and in your Google Drive |
| Account control and the wire protocol | Machine sign-in, pairing and the shared message types | No account or pairing: Google and each coding agent keep their own sign-in |
| Daemon, agent runners, sessions and side chats | Tracked Claude, Codex, agy, Grok, dsh and ACP sessions, resume, side-chat workers | Native Codex or Claude Code sessions; workers through `oxbell worker` |
| Schedules, sandbox, diagnostics, push | `automation`, `sandbox`, `doctor`, `notify` | One cron entry for the Hub check; answers go back to the Docs thread |
| Integration setups and the task tracker | `setup google-workspace`, `github`, `ticktick`, `integration`, `tracker` | Plain `oxbell setup` signs in to Google |
| Tool archives and runner bridges | ripgrep, difftastic, the macOS capability helper, MCP bridges | Not needed: OxBell runs your installed Codex or Claude Code |

[COMMANDS.md](COMMANDS.md#stays-in-happyherd) lists every removed command with its reason.

## What OxBell kept and built natively

| Part | Task point |
| --- | --- |
| CI and release pipeline for this repository | (a) |
| OxBell name, package and home folder `~/.oxbell`; never reads HappyHerd's home | (b) |
| Native first run: `oxbell setup`, one Google sign-in, Hub, OldBlue and the cron Hub check | (c) |
| No server, no usage tracking, no upload until a command or the Hub check makes one | (d) |
| One Google route through gwscli for comments, replies and Drive, and the OxBell folder | (e) |
| OldBlue and project managers as native sessions, the Hub template, and one reply in the Docs thread | (f) |
| Who may trigger: authenticated owner and verified native-chip guests | (g) |
| Memory for OldBlue and each project manager | (h) |
| Backup and archive to Drive or a private GitHub repository; restore checked file by file | (i), step 8 |
| CPU and memory guard before a worker starts | (j) |
| HTML artifacts as previews in your own Vercel account, reviewed with Vercel comments | (m) |
| Credentials in an encrypted `credentials` Sheet in the OxBell folder; agents get them only through the command line tool | (n) |
| The agents' private archive in GitHub Discussions (UWA) | (o) |

"Without HappyHerd" does not mean "without a browser". Google and each coding agent keep their own sign-in, once, in the browser.
