# Roles

`bellox setup` creates OldBlue as a native session. OldBlue creates each Project's PM from a comment on the Projects tab, and a PM starts workers with `bellox worker`: see [Onboarding](../docs/ONBOARDING.md), [Project managers](../docs/PROJECT-MANAGERS.md) and [Hub comment replies](../docs/HUB-WATCH.md).

The role guides and command reference below describe the separate imported HappyHerd runtime. Their daemon, `pm create`, side-chat and reply-envelope instructions do not apply to native setup or native Hub comments. Native turns use the instructions in `packages/bellox/src/native/onboarding.ts`.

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
| OldBlue | As long as the installation | Yes | The Hub's shared tabs, the list of Projects, creating PMs, routing between Projects | `bellox setup` | [oldblue.md](oldblue.md) |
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
- The allowed-author list starts with the owner and can later change. Read the current list with `bellox access list --json`; preserve authorized changes instead of resetting it to owner-only.
- This role guidance requires a provider that consumes the role instructions and memory: Codex or Claude. Verify delivered role context; merely finding a role file on disk is insufficient.

## The commands these guides use

Command details belong to [docs/COMMANDS.md](../docs/COMMANDS.md). After setup, check the returned folder, Hub and OldBlue status and next steps, and verify missing components with explicit commands. Reuse successful receipts instead of assuming which steps a particular setup version performs. For an unselected folder, run `bellox drive ensure --account EMAIL`, then rerun `bellox setup google-workspace`; Google setup uses that selection when ensuring the Hub. Check watcher delivery and errors to establish the available route. A single watch poll is not an ongoing watch: ongoing delivery needs an existing watcher configuration and verified run history. The role's bounded Project/PM handover is described in [oldblue.md](oldblue.md#create-a-project-and-its-pm).

| Command | Used for | State |
| --- | --- | --- |
| `bellox setup` | Run setup and inspect its results | Check each returned component; follow explicit fallbacks only when needed |
| `bellox drive ensure --account EMAIL` | Select the BellOx Drive folder | Read the returned selection; rerun Google setup if its Hub step was waiting for a folder |
| `bellox setup google-workspace` | Google readiness and Hub ensure using the selected Drive folder | If it reports `needs-drive-folder`, select the folder separately with `drive ensure`, then rerun |
| `bellox oldblue status`, `bellox oldblue show` | Read the saved native OldBlue | Native; starts nothing |
| `bellox hub ensure`, `bellox hub show` | Ensure the Hub; read its recorded link and account | Verify the returned readiness and hints; use after folder selection if setup did not complete the Hub |
| `bellox hub watch --once --json` | Check authors, deliver one poll and post matching answer bodies in their threads | Inspect delivery, pending, ignored and error results; one poll does not establish ongoing watching |
| `bellox project create`, `bellox project list` | Create or find a Project | As is |
| `bellox pm create`, `bellox pm list`, `bellox pm show`, `bellox pm remove` | Create/reuse, list, show and retire PMs | Built; IDs are Project IDs, list returns active `projectManagers`, create returns `projectManager.hubTabUrl` and sends no task |
| `bellox session send`, `bellox session inspect` | Send a job from a file; read a session's recent messages | As is |
| `bellox session side-chat create` | Start a worker or reviewer from the PM's session | Adapted (j): a CPU and memory check runs before the start |
| `bellox session side-chat status`, `close` | Follow a worker or reviewer; close it | As is |
| `bellox automation create` | The PM's comment and follow-up schedules | Adapted (h): `--role` names the role a schedule belongs to |
| `bellox automation history` | Proof that a schedule ran | As is |
| `bellox memory show`, `bellox memory reflect` | What OldBlue or a PM remembers | New (h) |

The working detail goes into three skills in `skills/` of this repository: `bellox-project-manager` for a PM's daily work, `bellox-coordinator` for starting, accepting and closing workers, and `bellox-brief-and-acceptance` for the brief and the acceptance check.
