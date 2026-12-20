# Roles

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
- For watcher requests, each role returns the matching answer-body envelope. The watcher alone adds `OldBlue-agent: ` or the dashed `<Project>-PM-agent: ` label and posts once. The role does not post a second copy; human comments stay unchanged.
- A role adds no permission. Every role follows the Hub's Global Rules, and anything other people will see, or that is hard to undo, waits for the user's yes.

## The commands these guides use

[docs/COMMANDS.md](../docs/COMMANDS.md) owns command status. The role guides describe how to use commands and their receipts; they are not proof of live onboarding. The Projects-tab route to OldBlue and setup/Hub handover must also be connected before a new user's complete first run can succeed.

The bounded OldBlue tests deliver a synthetic authorized request to a scripted provider, which follows the role's Project/PM procedure through the built CLI. They prove creation/reuse, failure handling and a URL in the body-only envelope without Google posting. They do not prove that a real model follows the guide or that setup and the Projects watcher delivered the request. Installed journey coverage is separate; directly creating a Project/PM is not first-run acceptance.

| Command | Used for | State |
| --- | --- | --- |
| `bellox setup` | First run: sign-in, Google, the BellOx Drive folder, OldBlue, the Hub | Adapted (c, e, f) |
| `bellox oldblue ensure` | Start OldBlue, or reuse its session | Adapted (f) |
| `bellox hub ensure`, `bellox hub show` | Copy the Hub template once; print the Hub link | New (f), built; `bellox setup` runs ensure once the BellOx Drive folder is chosen |
| `bellox hub watch` | Deliver comments to the PM that owns the page, post answers in the thread | New (f, g); shared author checks and matching reply envelopes |
| `bellox project create`, `bellox project list` | Create or find a Project | As is |
| `bellox pm create`, `bellox pm list`, `bellox pm show`, `bellox pm remove` | Create, list, show and retire PMs | New (f); active records, verified Hub tabs and retained memory |
| `bellox session send`, `bellox session inspect` | Send a job from a file; read a session's recent messages | As is |
| `bellox session side-chat create` | Start a worker or reviewer from the PM's session | Adapted (j): a CPU and memory check runs before the start |
| `bellox session side-chat status`, `close` | Follow a worker or reviewer; close it | As is |
| `bellox automation create` | Authorized follow-up schedules; comment delivery uses one Hub-wide watcher | Adapted (h): `--role` names the role a schedule belongs to |
| `bellox automation history` | Proof that a schedule ran | As is |
| `bellox memory show`, `bellox memory reflect` | What OldBlue or a PM remembers | New (h) |

The working detail goes into three skills in `skills/` of this repository: `bellox-project-manager` for a PM's daily work, `bellox-coordinator` for starting, accepting and closing workers, and `bellox-brief-and-acceptance` for the brief and the acceptance check.
