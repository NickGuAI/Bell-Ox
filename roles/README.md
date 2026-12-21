# Roles

The default, native `bellox setup` creates OldBlue itself; `bellox oldblue ensure` belongs to the service-backed path. See [Onboarding](../docs/ONBOARDING.md).

BellOx runs three kinds of agent session. Two of them remember; the third starts blank every time.

```text
                 You
                  │  comments in the Hub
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
| OldBlue | As long as the installation | Yes | The Hub's shared tabs, the list of Projects, creating PMs, routing between Projects | `bellox setup`, then `bellox oldblue ensure` | [oldblue.md](oldblue.md) |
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
- Each role signs its replies in the Hub with a role label, `OldBlue-agent:` or `<Project>-PM-agent:`, because every reply is posted with the user's own Google sign-in.
- A role adds no permission. Every role follows the Hub's Global Rules, and anything other people will see, or that is hard to undo, waits for the user's yes.

## The commands these guides use

State words are those of [docs/COMMANDS.md](../docs/COMMANDS.md). No command works yet: the runtime import, task point (b) in the [roadmap](../ROADMAP.md), brings the commands marked "As is" and the HappyHerd form of those marked "Adapted"; an "Adapted" command takes its BellOx form in the task point its row names, and the commands marked "New" are not built yet.

| Command | Used for | State |
| --- | --- | --- |
| `bellox setup` | First run: sign-in, Google, the BellOx Drive folder, OldBlue, the Hub | Adapted (c, e, f) |
| `bellox oldblue ensure` | Start OldBlue, or reuse its session | Adapted (f) |
| `bellox hub ensure`, `bellox hub show` | Copy the Hub template once; print the Hub link | New (f), built; `bellox setup` runs ensure once the BellOx Drive folder is chosen |
| `bellox hub watch` | Deliver comments to the PM that owns the page, post answers in the thread | New (f), not built yet; the author check comes in (g) |
| `bellox project create`, `bellox project list` | Create or find a Project | As is |
| `bellox pm create`, `bellox pm list`, `bellox pm show`, `bellox pm remove` | Create, list, show and retire PMs | New (f), not built yet |
| `bellox session send`, `bellox session inspect` | Send a job from a file; read a session's recent messages | As is |
| `bellox session side-chat create` | Start a worker or reviewer from the PM's session | Adapted (j): a CPU and memory check runs before the start |
| `bellox session side-chat status`, `close` | Follow a worker or reviewer; close it | As is |
| `bellox automation create` | The PM's comment and follow-up schedules | Adapted (h): `--role` names the role a schedule belongs to |
| `bellox automation history` | Proof that a schedule ran | As is |
| `bellox memory show`, `bellox memory reflect` | What OldBlue or a PM remembers | New (h) |

The working detail goes into three skills in `skills/` of this repository: `bellox-project-manager` for a PM's daily work, `bellox-coordinator` for starting, accepting and closing workers, and `bellox-brief-and-acceptance` for the brief and the acceptance check.
