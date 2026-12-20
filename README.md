# BellOx

BellOx is an agent layer that you run from a terminal and from comments in Google Docs. It is being built from the runtime of [HappyHerd](https://github.com/NickGuAI/HappyHerd) and is meant to work without the HappyHerd app.

- **OldBlue, the super agent.** One per installation: it sets up your Hub, a Google Doc, creates a manager for each Project and routes work between them.
- **A manager per Project.** It keeps the Project's context, takes your comments on the Project's page and answers in the same thread.
- **Short-lived workers.** A manager starts one per task, from a written brief. A worker starts blank and is closed once its result is accepted.
- **A memory that carries over.** OldBlue and each manager remember from one session to the next, in local Markdown files backed up to your Google Drive.

**Pre-release: there is nothing to install yet.** Built from this repository, most commands run and are tested offline with stand-ins, but the first run from install to a first reply is not finished, and live checks with real accounts wait for the clean-machine run. See [Status](#status).

## How the pieces fit

```text
 Where you work   Terminal                   Google Docs: your Hub
                  bellox setup               a comment on a       the answer, in
                       │                     Project's page       the same thread
                       │                          │                     ▲
                       ▼                          ▼                     │
 Agents           OldBlue ──── creates ────► project manager ───────────┘
                  super agent,               one per Project
                  one per installation         │ brief    ▲ handoff
                                               ▼          │
                                             worker: one task, starts blank

 Memory           OldBlue and each manager: local Markdown files, carried into
                  the next session, backed up to your Google Drive

 Underneath       HappyHerd's daemon, agent runners and sync server, under the
                  BellOx name, running Codex, Claude Code and other coding agents
```

The full picture, with what BellOx reuses from HappyHerd and what it adds: [docs/RUNTIME-REUSE.md](docs/RUNTIME-REUSE.md).

## Status

As of 20 December 2026, read from the [roadmap](ROADMAP.md#task-points), which keeps the state of every task point.

| State | Task points |
| --- | --- |
| Done | 0 Roadmap and command list · a CI/CD · g Who may trigger · h Memory · m HTML artifacts with comments |
| In progress | b Runtime import, BellOx name and home · c Terminal first run · d Data policy · e Google route, BellOx Drive folder · f OldBlue, managers, skills, Hub template · i Drive backup, checked restore · j CPU and memory guard for workers · k Clean-machine run · l HappyHerd side · n Credentials |
| Implemented; offline verified | 8 GitHub as a second store |
| Implemented; offline launch verified | o UWA, the agents' private archive |

What that means today:

- **Nothing to install.** There is no release and no `bellox` package on npm. The intended first run is `npm install --global bellox --foreground-scripts`, then `bellox setup` (adapted in task points c, e and f, see [COMMANDS.md](docs/COMMANDS.md#setup-and-integrations)). The install flag keeps engine-download errors and recovery instructions visible; use it from the first install. The install does not work yet, as there is no package; from a build of this repository, `bellox setup` runs, with the gaps that [ONBOARDING.md](docs/ONBOARDING.md) lists. Do not install any package named `bellox` until a release in this repository links it.
- **In `main`:** the plan and the design documents; CI and the release pipeline; the Hub template, the role guides and their skills; and the runtime imported from HappyHerd under the BellOx name and home, whose last slice ([#15](https://github.com/NickGuAI/Bell-Ox/pull/15)) brought the `bellox` command line tool and daemon: HappyHerd's commands and coding-agent adapters, with the sync server, the control agent and the wire package. Command groups added since: `bellox artifact` (m); `bellox backup` (i), which backs up to Drive or, since step 8, to a private GitHub repository, restores with checks and archives finished work (a GitHub selection saved before transfers existed needs one successful online repository check before backups can be captured offline; after that, failed uploads stay queued); `bellox memory` (h); `bellox drive`, which replaces `context-folder` (e); `bellox archive` for UWA (o); `bellox oldblue` (f); `bellox pm`, which creates, lists, shows and removes project managers (f); `bellox hub`, whose `hub watch` relays comments from allowed people to their project managers (f, g); and `bellox access`, which shows who may trigger agents and adds people mentioned on the Hub's README tab (g). `bellox setup` creates or restores an account from the terminal, and `bellox machine` approves terminals and pairs machines there (c). `bellox credentials` uses the encrypted Google Sheet (n), and the daemon refuses new sessions above its CPU or memory limits (j). A required CI job installs the packed package, runs setup, the Drive folder and the Hub copy against a stand-in for Google, and checks that hub watch sends nothing for a comment without a manager or from an unlisted author (k). [What CI proves](docs/CI.md#what-ci-proves) lists the code by task point.
- **Next:** OldBlue's handover with the Hub's link, and comments on the Projects tab reaching OldBlue (f); then the clean-machine run (k), which a release needs; the roadmap lists what else is open in each task point; [docs/COMMANDS.md](docs/COMMANDS.md) gives each command's state, and [docs/PROVENANCE.md](docs/PROVENANCE.md) says what was imported from HappyHerd. The path from install to a first reply, step by step, with what is built of it: [docs/ONBOARDING.md](docs/ONBOARDING.md).

## Documents

| Document | What it covers |
| --- | --- |
| [docs/ONBOARDING.md](docs/ONBOARDING.md) | From install to your first reply, step by step, and what is built of each step |
| [ROADMAP.md](ROADMAP.md) | The plan of record: requirements, task points and their state |
| [docs/COMMANDS.md](docs/COMMANDS.md) | Every command: what it does, its usage, its state in BellOx |
| [docs/RUNTIME-REUSE.md](docs/RUNTIME-REUSE.md) | What BellOx reuses from HappyHerd and what it adds |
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
