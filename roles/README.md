# Roles

BellOx runs three kinds of agent session. Two of them remember; the third starts blank every time.

```text
                 You
                  │  Projects-tab onboarding
                  ▼
 ┌────────────────────────────┐   creates, routes,    ┌────────────────────────────┐
 │ OldBlue                    │   gives jobs, accepts │ Project manager (PM)       │
 │ one per installation       │ ────────────────────► │ one per Project            │
 │ remembers                  │ ◄──────────────────── │ remembers                  │
 └────────────────────────────┘   blockers and        └─────────────┬──────────────┘
                                  cross-Project needs        brief  │  ▲  handoff
                                                                    ▼  │
                                                      ┌────────────────────────────┐
                                                      │ Worker or reviewer         │
                                                      │ one per task               │
                                                      │ remembers nothing          │
                                                      └────────────────────────────┘
```

| Role | Lives | Memory | Owns | Started with | Guide |
| --- | --- | --- | --- | --- | --- |
| OldBlue | As long as the installation | Yes | The Hub's shared tabs, the list of Projects, creating PMs, routing between Projects | `bellox oldblue ensure`, after account and daemon setup | [oldblue.md](oldblue.md) |
| Project manager | As long as its Project | Yes | One Project: its Hub page, its record, its briefs, reviews and acceptance | `bellox pm create` | [project-manager.md](project-manager.md) |
| Worker | One task | No | The work its brief describes, nothing else | `bellox session side-chat create … --context fresh`, by the PM | Its brief |
| Reviewer | One check | No | An independent check of one result against its brief | The same command, by the PM | Its brief |

## Elephant and goldfish

A PM is the elephant: it keeps its memory and its record for the life of the Project. A worker is the goldfish: it starts with `--context fresh`, so it sees no earlier conversation and loads no memory. That split is the point of the design.

```text
 PM: remembers                                Worker: blank each time
 ─────────────                                ───────────────────────
 memory, record, page ──► brief, six parts ──► reads only the brief and what it links
                                               does the work
 accepts ◄── reviewer checks ◄── handoff ◄──── writes a handoff file, sends three lines
 records what was learned, updates the page, closes the worker
```

- Everything a worker needs is in its brief or linked from it. What is not in the brief, the worker does not know.
- Everything worth keeping comes back in the handoff. The PM keeps it; the worker is closed and forgotten.
- A worker that needs a decision says so in its handoff. It does not guess, and it does not ask the user.
- A reviewer gets the brief and the result, not the worker's conversation, so its check is independent.

## What is not here

- Commander personas stay in HappyHerd: no persona names, personalities or persona files. A role has duties, not a character.
- Each posted Hub reply has one leading role label, `OldBlue-agent: ` or `<Project>-PM-agent: `. For watcher-delivered requests, the role returns a matching body-only `bellox-hub-reply` envelope; the watcher alone posts it and adds the label. Roles must not also post directly. Human text stays unmarked, including interior mentions of agent labels.
- The OldBlue watcher route uses only the actual unique top-level Projects tab and an existing OldBlue session. Delivery uses `hub-<token>` as its message ID; the envelope uses the exact supplied token alone and at most 1900 body characters, with no label. The watcher adds `OldBlue-agent: ` and handles deduplication. Other shared tabs and unowned pages are future routing coverage.
- A role adds no permission. Every role follows the Hub's Global Rules and the user's authorized scope. A start-Project request permits its Project/PM handover, not unrelated tasks, schedules or permission changes.

## The commands these guides use

Command details belong to [docs/COMMANDS.md](../docs/COMMANDS.md). Available commands do not by themselves prove automatic onboarding: OldBlue's Projects-tab route and setup handover must also be connected and tested. The role's bounded Project/PM handover is described in [oldblue.md](oldblue.md#create-a-project-and-its-pm).

| Command | Used for | State |
| --- | --- | --- |
| `bellox setup` | Terminal account setup | Built; bare setup alone does not copy the Hub or prove automatic OldBlue handover |
| `bellox setup google-workspace` | Google setup and BellOx Drive folder selection, then Hub copy | Built; runs Hub ensure after the folder is selected |
| `bellox oldblue ensure` | Start OldBlue, or reuse its session | Built; requires the local daemon and a ready provider |
| `bellox hub ensure`, `bellox hub show` | Copy the Hub template once; print the Hub link | Built; `bellox setup google-workspace` runs ensure after folder selection |
| `bellox hub watch --once --json` | Check authors, deliver one poll and post matching answer bodies in their threads | Built for PM tabs; Projects-to-OldBlue routing is a separate dependency |
| `bellox project create`, `bellox project list` | Create or find a Project | As is |
| `bellox pm create`, `bellox pm list`, `bellox pm show`, `bellox pm remove` | Create/reuse, list, show and retire PMs | Built; IDs are Project IDs, list returns active `projectManagers`, create returns `projectManager.hubTabUrl` and sends no task |
| `bellox session send`, `bellox session inspect` | Send a job from a file; read a session's recent messages | As is |
| `bellox session side-chat create` | Start a worker or reviewer from the PM's session | Adapted (j): a CPU and memory check runs before the start |
| `bellox session side-chat status`, `close` | Follow a worker or reviewer; close it | As is |
| `bellox automation create` | The PM's comment and follow-up schedules | Adapted (h): `--role` names the role a schedule belongs to |
| `bellox automation history` | Proof that a schedule ran | As is |
| `bellox memory show`, `bellox memory reflect` | What OldBlue or a PM remembers | New (h) |

The working detail goes into three skills in `skills/` of this repository: `bellox-project-manager` for a PM's daily work, `bellox-coordinator` for starting, accepting and closing workers, and `bellox-brief-and-acceptance` for the brief and the acceptance check.
