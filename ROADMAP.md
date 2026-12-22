# BellOx roadmap

## Current delivery

The [GitHub preview](https://github.com/NickGuAI/Bell-Ox/releases/tag/v0.0.0-next.1) shipped on 21 December 2026. It supports a persistent Hub, OldBlue and project managers, and a Workspace request can wait for archive authorization across watcher cycles. Use the [install instructions](README.md#install) to choose the release asset or build this revision.

The replacement Hub template belongs to **source candidate `0.0.0-next.2`**, which is not yet published. The preview above retains its earlier layout. The public copy entry will appear in the versioned [GitHub Release notes](https://github.com/NickGuAI/Bell-Ox/releases) after public review; [hub/README.md](hub/README.md) describes the bundled template. Candidate verification and release acceptance remain pending.

| Path | In this source revision | Evidence boundary |
| --- | --- | --- |
| Hub | The existing HH Hub layout, sanitized for reuse by OldBlue and project managers; bundled native pages with no private source Doc dependency | Unreleased candidate; earlier trials do not establish acceptance of the replacement template. |
| Install and resume | A single native launcher, Google permission lookup, Codex or Claude Code and one saved engine per role | Earlier Mac trials created a project from Docs, dispatched work, replied once and resumed the same PM. |
| Remote work | Both sides must opt in to the same SSH identity, workspace, provider and existing thread. | The route has offline coverage. A live return from a second machine remains open. |
| Memory | Local Markdown, scheduled observation and reflection, Drive backup and restore | Restore ran against real Drive. The scheduler has offline coverage. |
| Private archive | An authorized Workspace request can ask, verify and reuse an answer in a private GitHub Q&A repository. | The installed archive client searched two private repositories and rejected foreign references. These were reads. Live answer acceptance and reuse remain open. |
| Desktop | Native session registration and an optional Cowork connector | Opening a registered session in the sidebar and consenting to the plugin remain user steps. |

The table below preserves the original development sequence and historical pull requests. Current commands are listed in [COMMANDS.md](docs/COMMANDS.md).

## Project memory and component coverage

The [project preference path](docs/MEMORY.md#project-preferences) adds immediate owner corrections, a one-request exception and automatic reuse by the same manager. This extension is separate from the 21 components below. Real provider delivery of a saved preference remains unverified.

| Previously exercised components | Evidence |
| --- | --- |
| 12 on macOS | Default setup, Projects tab, project tab, access and routing, OldBlue, project manager, Codex, single-thread reply, standalone entry, native resume, project and session receipts, backup and restore. |
| 2 with partial live coverage | The installed client searched two private Q&A repositories. Both searches completed with zero hits and cross-repository references were rejected. The resource guard blocked a launch above a lowered limit. |
| 7 in isolation | Scheduled comment checks, HappyHerd worker, Claude Code, remote execution, commentable artifacts, credential isolation and Markdown memory. |

These records span revisions. Full private contribution and reuse, a real scheduler firing, a second-machine return and desktop visibility still need their own evidence.

## What BellOx is

1. **Position.** BellOx is the open-source edition of OldBlue + HH Hub and runs independently of the HappyHerd app and runtime. One command line tool runs across platforms and coding agents. A Superagent, OldBlue, coordinates one project manager per project. Managers keep context and start short-lived workers. Commander personas stay in HappyHerd.
2. **Command line tool.** Install the TypeScript CLI from a [release asset or source tarball](README.md#install), then run `bellox setup`. It manages roles, sessions, memory, approved remote work, backup and restore.
3. **Native Codex.** BellOx can be set up inside a Codex environment. It creates the OldBlue session and one session per project manager, and managers start Codex sessions to carry out tasks.
4. **Google Workspace first.** Google's official Workspace CLI is the only Google route. Work is dispatched by comments in Google Docs. The Hub's README lists who may trigger an agent. By default only the owner can. Mentioning a person adds them, and a background job updates the list.
5. **Hub template.** Publish the existing HH Hub as a sanitized, copyable [template](hub/README.md), with no real project data or private Doc dependency. New Hubs have README, Post Office and Projects at the top level. Global Rules are within Projects; `template` and active Project pages are children of Projects. Existing Hubs retain their layout. `bellox setup` renders the bundled template directly into the user's Drive; OldBlue hands back the Hub link. This replacement is part of the unreleased candidate, not the published preview.
6. **Memory.** The memory system that HappyHerd Commanders use, extracted for OldBlue and project managers. Local Markdown files. Asynchronous backup to, and restore from, one BellOx folder in the user's Google Drive, with the same Google sign-in. No dependence on the user's GitHub and no FUSE mount. A private GitHub repository is an optional second store.
7. **Release.** This repository holds the tool, the onboarding instructions, the memory system, the skills with their documents, and the Hub template. A run on a clean machine, from install to a reply dispatched by a Docs comment, is required before a release. The release, README, onboarding and Hub handover are kept in step.
8. **HappyHerd.** No migration for now. HappyHerd points its users to BellOx. Usage tracking and default uploads are removed from HappyHerd, and that is stated.

## Task points

The original task breakdown is shown here for reference. Arrows indicate prerequisites.

```mermaid
flowchart LR
    R0["0 Roadmap and<br/>command list"] --> A["a CI/CD"]
    A --> B["b Runtime import<br/>BellOx name and home"]
    B --> C["c Terminal first run<br/>sign-in, pairing"]
    C --> D["d Data policy"]
    B --> E["e Google route<br/>BellOx Drive folder"]
    C --> F["f OldBlue, managers<br/>skills, Hub template"]
    E --> F
    F --> G["g Who may trigger"]
    F --> H["h Memory"]
    H --> I["i Drive backup<br/>checked restore"]
    E --> I
    B --> J["j CPU and memory<br/>guard for workers"]
    D --> K["k Clean-machine run"]
    G --> K
    I --> K
    J --> K
    K --> L["l HappyHerd side"]
    B --> M["m HTML artifacts<br/>with comments (Vercel)"]
    E --> N["n Credentials"]
    E --> O["o UWA<br/>agents' private archive"]
    F --> O
    N --> O
    I --> GITHUB["Optional GitHub<br/>as a second store"]
```

| # | Task point | Historical status | Merged change | Starts from |
| --- | --- | --- | --- | --- |
| 0 | Roadmap and command list: this file, [COMMANDS.md](docs/COMMANDS.md), [RUNTIME-REUSE.md](docs/RUNTIME-REUSE.md) | Done | [`bfea8b6`](https://github.com/NickGuAI/Bell-Ox/commit/bfea8b6e566126cb91e1a05a0c87e9d89234c53c71382684987db735ef699788) | The first roadmap's twelve steps |
| a | CI/CD in GitHub | Done | [`71fc44c`](https://github.com/NickGuAI/Bell-Ox/commit/71fc44cd21b0a6ae39be40039f5694ee43545a00a000b50fe54f86373507bc2e) | HappyHerd's CI; this repository has none |
| b | Runtime import with the BellOx name and home | In progress | [#15](https://github.com/NickGuAI/Bell-Ox/pull/15) (command line tool and daemon, the last slice; all slices in [PROVENANCE.md](docs/PROVENANCE.md)) | HappyHerd's command line tool, daemon, agent runners and sync server, under the HappyHerd name, home and hosted endpoints |
| c | Terminal first run: sign-in and machine pairing without the app | In progress | [#14](https://github.com/NickGuAI/Bell-Ox/pull/14) (approval from a terminal), [#30](https://github.com/NickGuAI/Bell-Ox/pull/30) (account identities), [#32](https://github.com/NickGuAI/Bell-Ox/pull/32) (pairing), [#54](https://github.com/NickGuAI/Bell-Ox/pull/54) (account on the bundled server), [#57](https://github.com/NickGuAI/Bell-Ox/pull/57) (`bellox setup` and `bellox machine` commands) | Sign-in, account control and pairing are approved in the HappyHerd app or web page |
| d | Data policy: default endpoints, no usage tracking, no default uploads | In progress | [#12](https://github.com/NickGuAI/Bell-Ox/pull/12) (server metrics), [#13](https://github.com/NickGuAI/Bell-Ox/pull/13) and [#35](https://github.com/NickGuAI/Bell-Ox/pull/35) (local endpoints), [#36](https://github.com/NickGuAI/Bell-Ox/pull/36) (usage reports), [#37](https://github.com/NickGuAI/Bell-Ox/pull/37) (push), [#38](https://github.com/NickGuAI/Bell-Ox/pull/38) (attachment destinations), [#39](https://github.com/NickGuAI/Bell-Ox/pull/39) (token uploads, integration choices), [#52](https://github.com/NickGuAI/Bell-Ox/pull/52) (integration list) | Hosted default endpoints; push through Expo; usage reports go to the server, and `connect` can send provider tokens there |
| e | One Google route through Google's Workspace CLI, and the managed BellOx Drive folder | In progress | [#33](https://github.com/NickGuAI/Bell-Ox/pull/33) (setup and the folder through the Google adapter), [#45](https://github.com/NickGuAI/Bell-Ox/pull/45) (`bellox drive`) | Google calls go through gog; the user names or picks the folder |
| f | Generic OldBlue and project-manager roles, the skills with their documents, the Hub template copied at setup | In progress | [#2](https://github.com/NickGuAI/Bell-Ox/pull/2) and [#18](https://github.com/NickGuAI/Bell-Ox/pull/18) (Hub comment dispatch, PM replies), [#58](https://github.com/NickGuAI/Bell-Ox/pull/58) (`bellox oldblue`), [#59](https://github.com/NickGuAI/Bell-Ox/pull/59) (PM records), [#60](https://github.com/NickGuAI/Bell-Ox/pull/60) (`bellox hub watch`), [#61](https://github.com/NickGuAI/Bell-Ox/pull/61) (`bellox hub ensure` and `show`, Hub copy at setup), [#71](https://github.com/NickGuAI/Bell-Ox/pull/71) (`bellox pm`), [#68](https://github.com/NickGuAI/Bell-Ox/pull/68) (hub watch: shared access checks, marked replies) | The skills, the comment watcher and the Hub layout exist outside the public HappyHerd repository and assume Commanders |
| g | Who may trigger: the Hub README list, adding a person by mention | Done | [#11](https://github.com/NickGuAI/Bell-Ox/pull/11) (README author gate), [#66](https://github.com/NickGuAI/Bell-Ox/pull/66) (`bellox access`), [#68](https://github.com/NickGuAI/Bell-Ox/pull/68) (shared access checks) | To check: a read of today's comment watcher found no check of who wrote a comment |
| h | Memory for OldBlue and project managers, taken from the Commander memory system: [MEMORY.md](docs/MEMORY.md) | Done | [`1f7ec51`](https://github.com/NickGuAI/Bell-Ox/commit/1f7ec51ccaa0bf185d83b0b4c5528e335781124bb50a23e92e81f6b2556eaf67), [`e0c272f`](https://github.com/NickGuAI/Bell-Ox/commit/e0c272f0479e1f48d018e557fcc06f36ab96d174373fb506257ca682ee699763), [`8f89df6`](https://github.com/NickGuAI/Bell-Ox/commit/8f89df6fe38bbfaa53a15cf76aa3838b61130ccdb4a5ea58da110ca1b48af1e8), [`86dd9f6`](https://github.com/NickGuAI/Bell-Ox/commit/86dd9f6a0db149152237fd5245d48bd341b93b5785668cd916dd70c639fd3ecf), [`73b83e7`](https://github.com/NickGuAI/Bell-Ox/commit/73b83e7c24df013a5ca75a502168635764dbbe900a2b2b35b08ab72327944fb2) | Observer, reflector and memory loading run for Commanders |
| i | Drive backup and archive, with a checked restore: [BACKUP.md](docs/BACKUP.md) | In progress | [`482046a`](https://github.com/NickGuAI/Bell-Ox/commit/482046a774ae8941dc86a781756ead6568647be5a299be0cde0e524ac96082fe) (module), [#46](https://github.com/NickGuAI/Bell-Ox/pull/46) (router), [#50](https://github.com/NickGuAI/Bell-Ox/pull/50) (upload worker), [#64](https://github.com/NickGuAI/Bell-Ox/pull/64) (archive) | Nothing for Drive yet |
| j | CPU and memory protection when workers start: [resource guard](docs/RESOURCE-GUARD.md) | In progress | [`bb1d7ab`](https://github.com/NickGuAI/Bell-Ox/commit/bb1d7ab43cfc6c27ac23facd5736b3ef568b04c2f276bc3f08dcf28ac2c75f30) (pure policy); daemon admission, typed refusals, explicit override and corrected macOS sampling implemented ([#28](https://github.com/NickGuAI/Bell-Ox/pull/28)); cross-platform CI validation pending | Previously the daemon reported CPU and memory but admitted every start; the new check covers daemon-managed launches without changing existing sessions or resumes |
| k | Clean-machine run: install, setup, one reply dispatched by a Docs comment | In progress | [#40](https://github.com/NickGuAI/Bell-Ox/pull/40) (clean installs in CI), [#67](https://github.com/NickGuAI/Bell-Ox/pull/67) (installed setup, Drive and Hub journey in CI), [#70](https://github.com/NickGuAI/Bell-Ox/pull/70) (installed: Hub comments without a manager) | Never run |
| l | HappyHerd side: pointer to BellOx, tracking removed | In progress | [#524](https://github.com/NickGuAI/HappyHerd/pull/524) (in HappyHerd, merged: tracking removed, pointer to BellOx) | No pointer yet; the app's analytics opt-out is off by default |
| m | HTML artifacts with comments (Vercel): [details below](#m-html-artifacts-with-comments-vercel) | Done | [#27](https://github.com/NickGuAI/Bell-Ox/pull/27), [#72](https://github.com/NickGuAI/Bell-Ox/pull/72) (comments keep the saved Vercel project) | Nothing in HappyHerd yet |
| n | Credentials: [details below](#n-credentials) | In progress | [#4](https://github.com/NickGuAI/Bell-Ox/pull/4) (Sheet command handler), [#26](https://github.com/NickGuAI/Bell-Ox/pull/26) (CLI registration), [#44](https://github.com/NickGuAI/Bell-Ox/pull/44) (the shared Google selection) | Saved credentials live on the sync server and are added in the app; `credentials list` and `credentials run` read them from there |
| o | UWA, the agents' private archive: [design and commands](docs/UWA.md) | Implemented; offline launch verified | [Design #20](https://github.com/NickGuAI/Bell-Ox/pull/20), [client #22](https://github.com/NickGuAI/Bell-Ox/pull/22), [public #23](https://github.com/NickGuAI/Bell-Ox/pull/23), [launch #24](https://github.com/NickGuAI/Bell-Ox/pull/24), [registration #34](https://github.com/NickGuAI/Bell-Ox/pull/34) | Workspace input/review, private verified Q&A reuse and guarded public reads; customer repository and named Google-backed credential setup remain prerequisites |
| 8 | GitHub as a second store | Implemented; offline verified | Store selection [#63](https://github.com/NickGuAI/Bell-Ox/pull/63), transfers [#69](https://github.com/NickGuAI/Bell-Ox/pull/69) | Private repository snapshots and finished-work archives, checked restore, shared retry/retention and Drive switching; [limits](docs/BACKUP.md#choose-a-store) |

Status words: Not started, In progress, In review, Done, Later. "–" means no pull request is open yet. Done means merged and, for code, proven offline in CI; live checks with real accounts wait for the clean-machine run (k).

### m. HTML artifacts with comments (Vercel)

Decided on 19 December 2026. Runs after the runtime import (b).

- An HTML artifact is deployed only when `bellox artifact publish` is run: the command deploys it as a preview in the user's own Vercel account and returns the link. Nothing is uploaded by default (d).
- The user comments on the rendered page with Vercel's built-in comments.
- The agent reads new threads, replies and resolves them with the `vercel comments` command and its JSON output. BellOx polls for new threads; it uses no webhook.
- Known limits:
  - Every commenter needs a Vercel account.
  - The free Hobby plan is for personal or non-commercial use only.
  - Inviting commenters from outside the team needs a Pro or Enterprise plan.

Built: `bellox artifact` runs it, tested offline against a stand-in for `vercel`. Not yet run against a real Vercel account; that needs a test account's token.

Sources: [Vercel Comments](https://vercel.com/docs/comments), [`vercel comments`](https://vercel.com/docs/cli/comments), [Vercel terms, Hobby plan](https://vercel.com/legal/terms). Commands: [HTML artifacts](docs/COMMANDS.md#html-artifacts-vercel). Setup, examples and limits: [docs/ARTIFACTS.md](docs/ARTIFACTS.md).

### n. Credentials

Added on 19 December 2026. Runs after the runtime import (b) and the Google route with the BellOx Drive folder (e).

- The user adds and removes credentials with the BellOx command line tool.
- The basic store is a Google Sheet named `credentials` in the BellOx Drive folder. The Sheet is for the user's own eyes only.
- `credentials run --env VAR=<name> -- <command>` puts the value in the child's environment. Child input and output pass through; BellOx's own output never prints values.
- Optional: a minimal local page to view the credentials, or a 1Password CLI backend.
- **Protection design:** values use local AES-256-GCM encryption; the key stays in the BellOx home. A direct Sheet read exposes names and ciphertext. An agent running as the same OS user can still read the key or use a value through a command; this is not an isolation boundary against that agent.

Store, handler and CLI route use the Google account and managed folder selected by setup. The Sheet is found inside that saved folder, without another folder search. Missing setup and damaged records stop before Google access with clear errors. The selection integration is merged ([#44](https://github.com/NickGuAI/Bell-Ox/pull/44)); live Google verification remains to be done. The local page and 1Password backend remain later options. Commands: [Credentials](docs/COMMANDS.md#credentials). Storage, key recovery and limits: [docs/CREDENTIALS.md](docs/CREDENTIALS.md).

### o. UWA, the agents' private archive

Approved for initial launch on 19 December 2026. Uses the Google route (e),
Hub (f) and credentials (n). The private/public libraries and offline launch
proof are implemented. After pull request 15's router import, the six
`bellox archive` commands are registered with local setup-required errors
until the customer supplies the repository settings and named credential.

```text
Workspace request → agents search / ask / answer → private Q&A accepted answer
                                                         ↓
Workspace review ← result with evidence + citation ← later job reuses answer
```

Each customer connects one dedicated private GitHub repository with a Q&A
Discussions category and customer-controlled, repository-limited credentials.
Agents share verified knowledge there; each agent retains its own memory.
People request work and review and accept results in Workspace. BellOx runs
no central knowledge service. A separate public lookup permits non-sensitive
queries and reads only, with no automatic public posting.

Delivery uses five small pull requests in order: design and CI map; private
archive client with two-repository fake tests; guarded public lookup; the
offline launch example and walkthrough; CLI registration after the router
lands. [UWA.md](docs/UWA.md) specifies the operations and acceptance proof.
Launch requires the whole Workspace-to-private-archive-to-Workspace example,
accepted-answer reuse, repository isolation and public-query refusal to pass
in CI. This is separate from original step 8, GitHub as a second file store.

### The twelve steps of the first roadmap

| Step | Task point | Note |
| --- | --- | --- |
| 1 `bellox` on npm | b | The package is built in (b) and published through the pipeline from (a), only after (k) passes. |
| 2 Command groups: projects, sessions, machine pairing | b | Pairing from the terminal comes in (c). |
| 3 Agent sessions that carry out tasks | f | The session engine comes in (b); managers start workers with the roles in (f); (j) guards each start. |
| 4 Several coding agents | b | Claude, Codex, agy, Grok, dsh and ACP agents come with the runtime. |
| 5 Who may trigger: the Hub README list, adding by mention | g | |
| 6 Memory for OldBlue and project managers | h | |
| 7 Drive storage: one BellOx folder for backup and archived artifacts | i | The folder itself comes in (e). |
| 8 GitHub as a second store | Implemented; offline verified | Private repository transfers, listing, checked restore, archives and shared retry/retention. See [backup](docs/BACKUP.md#choose-a-store). |
| 9 Skills and their documents in this repository | f | Personal details are removed first. |
| 10 Clean-machine run | k | |
| 11 Hub template copied at setup | f | |
| 12 HappyHerd side: pointer to BellOx, tracking removed | l | |

Task points m and n have no earlier step. Both were added on 19 December 2026.
Task point o also has no earlier step; its launch was approved on 19 December 2026.

### The eight requirement groups

| Group | Task points |
| --- | --- |
| 1 Position | b, c, f, j, m. Commander personas stay in HappyHerd ([commands](docs/COMMANDS.md#oldblue-project-managers-and-the-hub)). m gives the user a result to open and review. |
| 2 Command line tool | a, b, c; project managers in f, memory in h, backup and restore in i, credentials in n. |
| 3 Native Codex | b (Codex runner), c (setup inside Codex), f (OldBlue and manager sessions; managers start Codex workers). |
| 4 Google Workspace first | e; f (the comment watcher, and replies in the Docs thread); g; n (the `credentials` Sheet in the BellOx Drive folder). |
| 5 Hub template | f. |
| 6 Memory | h, i; the same Google sign-in from e; optional GitHub file storage in step 8. |
| 7 Release | 0, a, f, k, m. m gives the user a result to open and review. |
| 8 HappyHerd | l; d holds BellOx itself to the same policy. |

## Commands

[docs/COMMANDS.md](docs/COMMANDS.md) lists every command, with what it does, its usage and its state in BellOx. It has 136 command rows: 6 adapted from HappyHerd, 43 new in BellOx and 87 that stay in HappyHerd only, removed with its runtime ([count](docs/COMMANDS.md#count)). They come from the help of HappyHerd at commit [`dc23a56`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206), the commands that its help does not show, and the commands that BellOx adds.

[docs/RUNTIME-REUSE.md](docs/RUNTIME-REUSE.md) shows how BellOx relates to HappyHerd: what it still takes, what was removed with the runtime, and what BellOx built natively.
