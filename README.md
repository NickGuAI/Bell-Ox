# OxBell

OxBell is the open-source edition of OldBlue and HH Hub: a super agent, project managers and a Google Docs Hub. It uses the existing Hub layout as a reusable [Hub template](hub/README.md), with no real project data. It runs independently of HappyHerd and needs no private source Doc.

- **OldBlue, the super agent.** One per installation: it answers on your Hub, a Google Doc, creates a manager for each Project and routes work between them.
- **A manager per Project.** It keeps the Project's context, takes your comments on the Project's page and answers in the same thread.
- **Short-lived workers.** A manager starts one per task, from a written brief. A worker starts fresh, continues on the same task for corrections, and is accepted explicitly by its original manager.
- **Project preferences.** Tell the manager “From now on, include sources.” It applies the preference to the current request and future owner requests on that Project. [See how to change it or make a one-time exception.](docs/MEMORY.md#project-preferences)
- **A memory that carries over.** OldBlue and each manager keep their own memory in local Markdown files. The Hub check backs it up to your Google Drive.

## Install

Use Node.js 24 on macOS or Linux. Install [OxBell v0.0.1](https://github.com/NickGuAI/OxBell/releases/tag/v0.0.1) from GitHub Releases.

```sh
npm install --global --foreground-scripts https://github.com/NickGuAI/OxBell/releases/download/v0.0.1/oxbell-0.0.1.tgz && oxbell setup
```

The [earlier preview's release notes](https://github.com/NickGuAI/OxBell/releases/tag/v0.0.0-next.2) include a link to copy the blank Hub. Setup creates a Hub for you, so you can skip the manual copy.

<details>
<summary>Install from npm when published, or build from source</summary>

From npm, if v0.0.1 has also been published there

```sh
npm install --global oxbell@0.0.1 && oxbell setup
```

From a clean checkout at the repository root

```sh
npm ci
npm pack --workspace oxbell
npm install --global --foreground-scripts ./oxbell-0.0.1.tgz && oxbell setup
```

</details>

The install command continues into setup in the same terminal. Setup guides your engine installation and sign-in, connects Google, creates the Hub and OldBlue, and schedules comment checks and memory maintenance. It then offers private GitHub archive setup and asks separately whether to upload memory. You can skip that archive step and keep local memory with Drive backup.

Open the Hub link and leave your first request on **Projects**. To continue an interrupted installation, run `oxbell setup` again. See [onboarding](docs/ONBOARDING.md) for the complete flow.

## Optional UWA and scheduled maintenance

OxBell uses Google Workspace, an OxBell Hub, and Drive backup by default. Interactive `oxbell setup` asks separately whether to configure UWA for a private GitHub repository and whether to allow ongoing memory uploads. When enabled, uploads go only to the selected private repository for the chosen labels.

After setup, Observer runs daily at 12:30 local time, and weekly maintenance runs on Monday at 16:30 local time. After reflection, weekly maintenance archives only the saved UWA repository and allowed labels if explicitly opted in for ongoing uploads, then cleans up memory, and backs up to Drive if a Google account is saved. Drive backup runs whenever a Google account is saved, independent of UWA.

## How the pieces fit

```text
 Where you work   Terminal                   Google Docs: your Hub
                  oxbell setup               a comment on a       the answer, in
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
                  memory jobs daily and weekly. No OxBell account, server or
                  daemon.
```

OxBell carries no HappyHerd runtime: no sync server, daemon, tracked sessions or account commands. One worker route can use a HappyHerd you install separately. [docs/RUNTIME-REUSE.md](docs/RUNTIME-REUSE.md) describes what OxBell took from HappyHerd and what was removed.

## Status

OxBell [v0.0.1](https://github.com/NickGuAI/OxBell/releases/tag/v0.0.1) uses the same [HH Hub template](hub/README.md) for setup and new project pages. Existing Hubs keep their layout.

The template was rendered in Google Docs. The [packaged journey](https://github.com/NickGuAI/OxBell/actions/runs/50937821076/job/157246083303) used simulated services. The [roadmap](ROADMAP.md#current-delivery) distinguishes that evidence from the earlier Mac trials and lists the remaining live work.

[**BEAM-128K results**](docs/BEAM.md) · OxBell used **83.2% fewer tokens per answer** than the same Claude model reading the full history. With the original rubric, Pass@3 rose from 24 to 25 of 40 questions and the number answered perfectly all three times rose from 20 to 21. The report includes both original and revised scoring.

## Documents

| Document | What it covers |
| --- | --- |
| [docs/ONBOARDING.md](docs/ONBOARDING.md) | From install to your first reply, step by step, with the state and limits of each step |
| [docs/HUB-WATCH.md](docs/HUB-WATCH.md) | How Hub comments reach OldBlue and the managers, the state it keeps, and how to stop or recover it |
| [ROADMAP.md](ROADMAP.md) | The plan of record: requirements, task points and their state |
| [docs/COMMANDS.md](docs/COMMANDS.md) | Every command: what it does, its usage, its state in OxBell |
| [docs/RUNTIME-REUSE.md](docs/RUNTIME-REUSE.md) | What OxBell took from HappyHerd, and what was removed |
| [docs/PROVENANCE.md](docs/PROVENANCE.md) | What was imported from HappyHerd and removed, and how to verify it |
| [docs/GOOGLE.md](docs/GOOGLE.md) | Google through Google's Workspace CLI: sign-in, the OxBell folder, calls, limits |
| [docs/MEMORY.md](docs/MEMORY.md) | The memory of OldBlue and the managers: its layers, files and jobs |
| [docs/ARTIFACTS.md](docs/ARTIFACTS.md) | HTML artifacts as previews in your Vercel account, with comments |
| [docs/RESOURCE-GUARD.md](docs/RESOURCE-GUARD.md) | The CPU and memory guard for worker starts |
| [roles/README.md](roles/README.md) | OldBlue, project managers and workers |
| [skills/README.md](skills/README.md) | Why the runtime's role skills were removed, and where the native roles' instructions are |
| [hub/README.md](hub/README.md) | The Hub template and how it is copied |
| [docs/CI.md](docs/CI.md) | What CI proves for each task point, the guards on every change, and releases |

## License

MIT. See [LICENSE](LICENSE).
