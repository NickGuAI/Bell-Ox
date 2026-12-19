# BellOx roadmap

Status as of 19 December 2026. This file is the plan of record. It is written before the code, development follows it, and each step's status is kept here.

## What BellOx is

1. **Position.** HappyHerd is the interface layer. BellOx is the bot layer and works without the HappyHerd interface. One command line tool runs across platforms and coding agents. A Superagent, OldBlue, coordinates one project manager per project. Managers keep context and start short-lived workers. Commander personas stay in HappyHerd.
2. **Command line tool.** TypeScript. It installs and feels like the Codex CLI: `npm install -g bellox`, then `bellox setup`. It manages projects, project managers, sessions, memory, machine pairing, and backup and restore.
3. **Native Codex.** BellOx can be set up inside a Codex environment. It creates the OldBlue session and one session per project manager, and managers start Codex sessions to carry out tasks.
4. **Google Workspace first.** Google's official Workspace CLI is the only Google route. Work is dispatched by comments in Google Docs. The Hub's README lists who may trigger an agent. By default only the owner can. Mentioning a person adds them, and a background job updates the list.
5. **Hub template.** Based on the Hub used with HappyHerd. A template that anyone can copy. After setup, OldBlue copies it and hands the user the link.
6. **Memory.** The memory system that HappyHerd Commanders use, extracted for OldBlue and project managers. Local Markdown files. Asynchronous backup to, and restore from, one BellOx folder in the user's Google Drive, with the same Google sign-in. No dependence on the user's GitHub and no FUSE mount. GitHub as a second store comes later.
7. **Release.** This repository holds the tool, the onboarding instructions, the memory system, the skills with their documents, and the Hub template. A run on a clean machine, from install to a reply dispatched by a Docs comment, is required before a release. The release, README, onboarding and Hub handover are kept in step.
8. **HappyHerd.** No migration for now. HappyHerd points its users to BellOx. Usage tracking and default uploads are removed from HappyHerd, and that is stated.

## Steps

| # | Step | Status | Note |
| --- | --- | --- | --- |
| 1 | `bellox` on npm | In progress | Built from HappyHerd's TypeScript command line tool. The first task is a map of what to lift and what ties it to the HappyHerd server. |
| 2 | Command groups: projects, sessions, machine pairing | Exists in HappyHerd | To carry over. |
| 3 | Agent sessions that carry out tasks | Exists in HappyHerd | Project managers already start working sessions. |
| 4 | Several coding agents | Exists in HappyHerd | Claude, Codex, agy, Grok, dsh and ACP agents. |
| 5 | Who may trigger: the Hub README list, adding by mention | To check | The comment watcher reads the README. Adding by mention is not confirmed. |
| 6 | Memory for OldBlue and project managers | Not started | It runs for Commanders today. |
| 7 | Drive storage: one BellOx folder for backup and archived artifacts | Not started | |
| 8 | GitHub as a second store | Later | Roadmap only. |
| 9 | Skills and their documents in this repository | Not started | Personal details are removed first. |
| 10 | Clean-machine run: install, setup, one reply dispatched by a Docs comment | Not started | |
| 11 | Hub template copied at setup | Not started | The template exists. |
| 12 | HappyHerd side: pointer to BellOx, tracking removed | Not started | |

## Commands

The full command list, with usage and the state of each command, is added here from the map in step 1 before any code lands.
