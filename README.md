# BellOx

BellOx is an agent layer that you run from a terminal and from comments in Google Docs. It was built from the runtime of [HappyHerd](https://github.com/NickGuAI/HappyHerd) and now runs without it: no HappyHerd app, sync server or daemon.

- **OldBlue, the super agent.** One per installation: it answers on your Hub, a Google Doc, creates a manager for each Project and routes work between them.
- **A manager per Project.** It keeps the Project's context, takes your comments on the Project's page and answers in the same thread.
- **Short-lived workers.** A manager starts one per task, from a written brief. A worker starts blank, runs once and is accepted explicitly.
- **A memory that carries over.** OldBlue and each manager keep their own memory in local Markdown files. The Hub check backs it up to your Google Drive.

**Pre-release candidate.** The default CLI has been built, unit-tested and packed, and target acceptance has begun. The complete real-user journey and desktop integration are not yet proved; public installation awaits a linked release. See [Status](#status).

## How the pieces fit

```text
 Where you work   Terminal                   Google Docs: your Hub
                  bellox setup               a comment on a       the answer, in
                       │                     Project's page       the same thread
                       │                          │                     ▲
                       ▼                          ▼                     │
 Agents           OldBlue ──── creates ────► project manager ───────────┘
                  super agent,               one per Project
                  one per installation         │ brief    ▲ result
                                               ▼          │
                                             worker: one task, starts blank

 Memory           OldBlue and each manager: local Markdown files, carried into
                  each turn and kept up by a daily and a weekly job; the Hub
                  check backs them up to your Google Drive

 Underneath       Codex or Claude Code sessions on your machine, Google's
                  Workspace CLI, and cron: the Hub check every minute, the
                  memory jobs daily and weekly. No BellOx account, server or
                  daemon.
```

BellOx carries no HappyHerd runtime: no sync server, daemon, tracked sessions or account commands. One worker route can use a HappyHerd you install separately. [docs/RUNTIME-REUSE.md](docs/RUNTIME-REUSE.md) describes what BellOx took from HappyHerd and what was removed.

## Status

```text
 install  ──→  bellox setup  ──→  comment  ──→  OldBlue / manager  ──→  worker  ──→  reply in the thread
 candidate     └──────── implemented; targeted tests run; full journey acceptance in progress ──────────┘
```

Task point states, as of 20 December 2026, from the [roadmap](ROADMAP.md#task-points):

| State | Task points |
| --- | --- |
| Done | 0 Roadmap and command list · a CI/CD · g Who may trigger · h Memory · m HTML artifacts with comments |
| In progress | b Runtime import, BellOx name and home · c Terminal first run · d Data policy · e Google route, BellOx Drive folder · f OldBlue, managers, skills, Hub template · i Drive backup, checked restore · j CPU and memory guard for workers · k Clean-machine run · l HappyHerd side · n Credentials |
| Implemented; offline verified | 8 GitHub as a second store |
| Implemented; offline launch verified | o UWA, the agents' private archive |

What that means today:

- **Candidate available for acceptance.** Public installation awaits a release linked from this repository. Use Node.js 24 (recommended); Linux requires Node.js 20.8 or later, and macOS supports Node.js 20 or later. After a release, the first run is `npm install --global bellox --foreground-scripts`, then `bellox setup`. Do not install any package named `bellox` until a release in this repository links it.
- **The default path: implemented; acceptance in progress.** `bellox setup` signs you in through Google's Workspace CLI, makes the BellOx Drive folder and your Hub, starts OldBlue as a Codex or Claude Code session and adds the one-minute Hub check. A comment on the Projects tab reaches OldBlue, which answers or creates a Project with its manager and tab. A comment on a Project's tab reaches its manager, which answers or runs one read-only worker, accepts the result and replies once in the same thread. The npm package contains no server. [ONBOARDING.md](docs/ONBOARDING.md) gives each step's state and limits.
- **Also in this repository:** CI and the release pipeline; the Hub template; and the `memory`, `backup`, `credentials`, `artifact` and `archive` (UWA) command groups. [COMMANDS.md](docs/COMMANDS.md) gives every command's state, and [PROVENANCE.md](docs/PROVENANCE.md) says what was imported from HappyHerd and removed.
- **Open before a release:** complete verification of the delivery candidate, including the clean-install and end-to-end jobs for the server-free package ([CI.md](docs/CI.md#k-clean-machine-run)) and the full clean-machine journey (k). Targeted unit runs and candidate packing do not prove real desktop behavior or public installation.

## Documents

| Document | What it covers |
| --- | --- |
| [docs/ONBOARDING.md](docs/ONBOARDING.md) | From install to your first reply, step by step, with the state and limits of each step |
| [docs/HUB-WATCH.md](docs/HUB-WATCH.md) | How Hub comments reach OldBlue and the managers, the state it keeps, and how to stop or recover it |
| [ROADMAP.md](ROADMAP.md) | The plan of record: requirements, task points and their state |
| [docs/COMMANDS.md](docs/COMMANDS.md) | Every command: what it does, its usage, its state in BellOx |
| [docs/RUNTIME-REUSE.md](docs/RUNTIME-REUSE.md) | What BellOx took from HappyHerd, and what was removed |
| [docs/PROVENANCE.md](docs/PROVENANCE.md) | What was imported from HappyHerd and removed, and how to verify it |
| [docs/GOOGLE.md](docs/GOOGLE.md) | Google through Google's Workspace CLI: sign-in, the BellOx folder, calls, limits |
| [docs/MEMORY.md](docs/MEMORY.md) | The memory of OldBlue and the managers: its layers, files and jobs |
| [docs/ARTIFACTS.md](docs/ARTIFACTS.md) | HTML artifacts as previews in your Vercel account, with comments |
| [docs/RESOURCE-GUARD.md](docs/RESOURCE-GUARD.md) | The CPU and memory guard for worker starts |
| [roles/README.md](roles/README.md) | OldBlue, project managers and workers |
| [skills/README.md](skills/README.md) | Why the runtime's role skills were removed, and where the native roles' instructions are |
| [hub/README.md](hub/README.md) | The Hub template and how it is copied |
| [docs/CI.md](docs/CI.md) | What CI proves for each task point, the guards on every change, and releases |

## License

MIT. See [LICENSE](LICENSE).
