# How BellOx is built from the HappyHerd runtime

**Short answer.** BellOx takes HappyHerd's runtime as it is: the TypeScript command line tool, the daemon, the agent runners, sessions and side chats, the sync server and the memory jobs. On top of it, BellOx adds the bot layer: OldBlue and project managers, the Hub, one Google route, who may trigger, memory for those roles, Drive backup, and a CPU and memory guard. To work without the HappyHerd interface it still needs three things: the sync server shipped and started with `bellox`, a sign-in that finishes in the terminal, and pairing confirmed in the terminal.

Back to the [roadmap](../ROADMAP.md). Every command is listed in [COMMANDS.md](COMMANDS.md).

```mermaid
flowchart TB
    subgraph GOOGLE["Google Workspace, through gws, one sign-in"]
        COMMENT["Comment in a Doc"]
        HUB["Hub Doc<br/>README: who may trigger"]
        DRIVE["BellOx folder in Drive"]
    end

    subgraph MACHINE["Your machine: bellox"]
        WATCH["Comment watcher<br/>with author check"]
        OLDBLUE["OldBlue"]
        PM["Project manager<br/>keeps context"]
        GUARD["CPU and memory guard"]
        WORKER["Worker<br/>side chat, short-lived"]
        DAEMON["Daemon and agent runners<br/>Codex, Claude, agy, Grok, dsh, ACP"]
        MEMJOBS["Memory jobs<br/>observer, reflector"]
        FILES["Memory files<br/>local"]
        BACKUP["Backup, archive,<br/>checked restore"]
        SERVER["Sync server<br/>exists, ships with bellox"]
        SIGNIN["Sign-in and pairing<br/>in the terminal"]
    end

    APP["HappyHerd app<br/>optional"]

    COMMENT --> WATCH
    HUB --> WATCH
    WATCH --> PM
    OLDBLUE -->|creates| PM
    OLDBLUE -->|copies the template| HUB
    PM -->|brief| GUARD
    GUARD --> WORKER
    OLDBLUE --> DAEMON
    PM --> DAEMON
    WORKER --> DAEMON
    DAEMON <--> SERVER
    SIGNIN --> SERVER
    APP -.-> SERVER
    DAEMON --> MEMJOBS
    MEMJOBS --> FILES
    FILES --> OLDBLUE
    FILES --> PM
    FILES --> BACKUP
    BACKUP --> DRIVE

    classDef reused fill:#dbeafe,stroke:#2563eb,color:#0f172a
    classDef added fill:#dcfce7,stroke:#16a34a,color:#0f172a
    classDef needed fill:#ffedd5,stroke:#ea580c,color:#0f172a
    classDef optional fill:#f1f5f9,stroke:#94a3b8,color:#475569,stroke-dasharray: 5 5
    class DAEMON,WORKER,MEMJOBS,FILES reused
    class WATCH,OLDBLUE,PM,GUARD,BACKUP,HUB,DRIVE added
    class SERVER,SIGNIN needed
    class APP optional
```

**Blue**: HappyHerd runtime, reused. **Green**: added or adapted by BellOx. **Orange**: still needed so that BellOx works without the HappyHerd interface. **Grey, dashed**: optional.

A task runs like this: a comment in a Doc, the author checked against the Hub README, the project manager, a worker started with a brief, the reply in the comment thread.

## Reused from HappyHerd

Paths are in the HappyHerd repository at commit [`dc23a56`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206). `cli/` stands for `server/packages/happyherd-cli/`.

| Part | What it does | Where |
| --- | --- | --- |
| Command line tool | TypeScript on Node. Every command in [COMMANDS.md](COMMANDS.md). | [`cli/`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli) |
| Daemon | Starts, tracks and stops sessions; runs schedules. | [`cli/src/daemon`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/daemon), [`cli/src/automations`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/automations) |
| Agent runners | Codex, Claude, agy, Grok, dsh and any ACP agent. | [`cli/src/codex`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/codex), [`cli/src/claude`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/claude), [`cli/src/agy`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/agy), [`cli/src/agent`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/agent) |
| Sessions and side chats | Create, send, inspect, resume, archive. A side chat is a child session with a six-part brief: the worker. | [`cli/src/commands/machine.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/commands/machine.ts), [`cli/src/commands/sideChat.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/commands/sideChat.ts) |
| Projects | Account Projects that sessions belong to. | [`cli/src/commands/project.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/commands/project.ts) |
| Sync server | Accounts, machines, Projects and encrypted session history. | [`server/packages/happyherd-server`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-server), started by [`cli/src/commands/server.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/commands/server.ts) |
| Account control | Lists and drives the account's machines. | [`server/packages/happyherd-control-agent`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-control-agent) |
| Pairing code | A two-minute code that names a running machine. | [`cli/src/daemon/devicePairing.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/daemon/devicePairing.ts) |
| Memory jobs | The observer records evidence from sessions; the reflector folds it into working and long-term memory, which are loaded into the next session. | [`server/scripts/memory-observer.py`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/scripts/memory-observer.py), [`memory-reflector.py`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/.dev/skills/commander-memory-cleanup/scripts/memory-reflector.py), [`cli/src/agentContext/commanderContext.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/agentContext/commanderContext.ts) |
| CPU and memory readings | Taken when a side chat starts and by `machine list`. Nothing acts on them yet. | [`cli/src/daemon/hostResourceUsage.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/daemon/hostResourceUsage.ts) |
| Drive folder | Finds or creates one folder at the top of My Drive. | [`cli/src/commands/contextFolder.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/commands/contextFolder.ts) |
| CI | Quality gates, contract suite, release builds. | [`.github/workflows`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206/.github/workflows) |

How: one import of these packages, pinned to a HappyHerd commit, in task point (b). Not a wrapper around an installed `happyherd`, and not a rewrite.

## Added by BellOx

| Part | Task point |
| --- | --- |
| CI and release pipeline for this repository | (a) |
| BellOx name, package and home folder (proposed `~/.bellox`); never reads HappyHerd's home | (b) |
| Terminal first run: `bellox setup`, sign-in, account control, pairing | (c) |
| Data policy: local default endpoints, no usage tracking, no default uploads | (d) |
| One Google route through gws, and the BellOx folder in Drive | (e) |
| OldBlue and project-manager roles, their skills and documents, the Hub template | (f) |
| Who may trigger: the Hub README list, adding a person by @ mention | (g) |
| Memory for OldBlue and for each project manager | (h) |
| Drive backup and archive; restore checked file by file | (i) |
| CPU and memory guard before a worker starts | (j) |

## Working without the HappyHerd interface

| Need | Today in HappyHerd | In BellOx | Task point |
| --- | --- | --- | --- |
| **Sync server** | Exists and runs locally with `happyherd server`, but the npm package does not include it. With nothing set, the tool uses hosted endpoints ([`configuration.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/configuration.ts)). | Ships with `bellox`, API only. `bellox setup` starts it, and it is the default endpoint. | (b), (c), (d) |
| **Terminal sign-in** | `auth login` waits for approval from the mobile app (QR code) or the web page ([`ui/auth.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/ui/auth.ts)). The account's master secret stays there; each machine gets only a derived key. | Sign-in finishes in the terminal. The terminal creates the account secret and shows its backup code, which today only the app can show. | (c) |
| Account control | `machine auth login` is approved in the app. | Approved from a terminal that is already signed in. | (c) |
| **Pairing in the terminal** | `machine pair` shows a code, and the app confirms it ([device pairing](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/docs/device-pairing.md)). | `bellox machine pair confirm <code>` on a machine with account control. | (c) |
| Replies | Push notifications to the app, sent through Expo ([`pushNotifications.ts`](https://github.com/NickGuAI/HappyHerd/blob/dc23a567f14af0d3bca765f29104b3738ba6f206/server/packages/happyherd-cli/src/api/pushNotifications.ts)). | The reply goes to the Docs comment thread. Push is off. | (d) |

"Without the HappyHerd interface" does not mean "without a browser". Google and each coding agent keep their own sign-in, once, in the browser.

## Open points for the task points

- The memory jobs are Python scripts, and BellOx installs with npm. Either BellOx requires Python 3, or (h) rewrites the jobs in TypeScript.
- Observations are kept as JSON lines; working and long-term memory are Markdown. All stay local files, and Drive holds copies.
- The project-manager skills, the comment watcher and the Hub layout are not in the public HappyHerd repository. (f) brings them here after personal details are removed.
