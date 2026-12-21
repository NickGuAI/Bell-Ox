# BellOx

BellOx is an agent layer that you run from a terminal and from comments in Google Docs. It is built from the runtime of [HappyHerd](https://github.com/NickGuAI/HappyHerd), and its default path works without HappyHerd's app, sync server or daemon.

- **OldBlue, the super agent.** One per installation: it answers on your Hub, a Google Doc, creates a manager for each Project and routes work between them.
- **A manager per Project.** It keeps the Project's context, takes your comments on the Project's page and answers in the same thread.
- **Short-lived workers.** A manager starts one per task, from a written brief. A worker starts blank, runs once and is accepted explicitly.
- **A memory that carries over.** OldBlue and each manager keep their own memory in local Markdown files. `bellox backup now` copies it to your Google Drive.

**Pre-release: there is nothing to install yet.** The default path, from `bellox setup` to a reply in your Hub, is implemented and untested: its tests are written and have not run, and the clean-machine run has not been done. See [Status](#status).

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
                  each turn; bellox backup now copies them to your Google Drive

 Underneath       Codex or Claude Code sessions on your machine, Google's
                  Workspace CLI, and one cron entry that checks the Hub every
                  minute. No BellOx account, server or daemon.
```

HappyHerd's daemon, sync server and session commands remain available as an older, service-backed path; [docs/RUNTIME-REUSE.md](docs/RUNTIME-REUSE.md) describes what it reuses.

## Status

```text
 install  ──→  bellox setup  ──→  comment  ──→  OldBlue / manager  ──→  worker  ──→  reply in the thread
 no release    └─────────────── implemented; tests written, not run; no clean-machine run ───────────────┘
```

Task point states, as of 20 December 2026, from the [roadmap](ROADMAP.md#task-points):

| State | Task points |
| --- | --- |
| Done | 0 Roadmap and command list · a CI/CD · g Who may trigger · h Memory · m HTML artifacts with comments |
| In progress | b Runtime import, BellOx name and home · c Terminal first run · d Data policy · e Google route, BellOx Drive folder · f OldBlue, managers, skills, Hub template · i Drive backup, checked restore · j CPU and memory guard for workers · k Clean-machine run · l HappyHerd side · n Credentials |
| Implemented; offline verified | 8 GitHub as a second store |
| Implemented; offline launch verified | o UWA, the agents' private archive |

What that means today:

- **Nothing to install.** There is no release and no `bellox` package on npm. The intended first run is `npm install --global bellox --foreground-scripts`, then `bellox setup`. Do not install any package named `bellox` until a release in this repository links it.
- **The default path: implemented, untested.** `bellox setup` signs you in through Google's Workspace CLI, makes the BellOx Drive folder and your Hub, starts OldBlue as a Codex or Claude Code session and adds the one-minute Hub check. A comment on the Projects tab reaches OldBlue, which answers or creates a Project with its manager and tab. A comment on a Project's tab reaches its manager, which answers or runs one read-only Codex worker, accepts the result and replies once in the same thread. A manager in Claude Code cannot receive a worker's result yet, so keep managers that use workers on Codex. The npm package contains no server. [ONBOARDING.md](docs/ONBOARDING.md) gives each step's state and limits.
- **Also in this repository:** CI and the release pipeline; the Hub template, the role guides and their skills; the `memory`, `backup`, `credentials`, `artifact` and `archive` (UWA) command groups; and HappyHerd's runtime under the BellOx name, as the older service-backed path. [COMMANDS.md](docs/COMMANDS.md) gives every command's state, and [PROVENANCE.md](docs/PROVENANCE.md) says what was imported from HappyHerd.
- **Open before a release:** run the tests; adapt the clean-install and end-to-end CI jobs, which still expect a bundled server ([CI.md](docs/CI.md#k-clean-machine-run)); then the clean-machine run (k).

## Documents

| Document | What it covers |
| --- | --- |
| [docs/ONBOARDING.md](docs/ONBOARDING.md) | From install to your first reply, step by step, with the state and limits of each step |
| [docs/HUB-WATCH.md](docs/HUB-WATCH.md) | How Hub comments reach OldBlue and the managers, the state it keeps, and how to stop or recover it |
| [ROADMAP.md](ROADMAP.md) | The plan of record: requirements, task points and their state |
| [docs/COMMANDS.md](docs/COMMANDS.md) | Every command: what it does, its usage, its state in BellOx |
| [docs/RUNTIME-REUSE.md](docs/RUNTIME-REUSE.md) | What the older service-backed path reuses from HappyHerd |
| [docs/PROVENANCE.md](docs/PROVENANCE.md) | Where the imported runtime slices come from, and how to verify them |
| [docs/GOOGLE.md](docs/GOOGLE.md) | Google through Google's Workspace CLI: sign-in, the BellOx folder, calls, limits |
| [docs/MEMORY.md](docs/MEMORY.md) | The memory of OldBlue and the managers: its layers, files and jobs |
| [docs/ARTIFACTS.md](docs/ARTIFACTS.md) | HTML artifacts as previews in your Vercel account, with comments |
| [docs/RESOURCE-GUARD.md](docs/RESOURCE-GUARD.md) | The CPU and memory guard for worker starts |
| [roles/README.md](roles/README.md) | OldBlue, project managers and workers |
| [skills/README.md](skills/README.md) | The skills the roles work by |
| [hub/README.md](hub/README.md) | The Hub template and how it is copied |
| [docs/CI.md](docs/CI.md) | What CI proves for each task point, the guards on every change, and releases |

## License

MIT. See [LICENSE](LICENSE).
