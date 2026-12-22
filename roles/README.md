# Roles

```text
 You ── Projects comment ──► OldBlue ── creates ──► project manager (PM) ── brief ──► worker
                             one per installation    one per Project                  one task, starts fresh
                             remembers               remembers         ◄── result ──  continues for corrections
                                                      replies once in your comment thread
```

`bellox setup` creates OldBlue as a native Codex or Claude Code session. A comment on the Hub's Projects tab reaches OldBlue, which answers or creates a Project with its PM and a page from the [Hub template](../hub/README.md). A comment on a Project's tab reaches its PM, which answers or assigns scoped tasks with risk-sized review, returns corrections to their original workers, accepts verified results and replies once in the same thread.

| Role | Lives | Memory | Started by | How it works |
| --- | --- | --- | --- | --- |
| OldBlue | As long as the installation | Yes | `bellox setup` | [Onboarding](../docs/ONBOARDING.md) |
| Project manager | As long as its Project | Yes | OldBlue, from a Projects comment, or `bellox setup --independent --project ID --path ABSOLUTE_PATH` | [Project managers](../docs/PROJECT-MANAGERS.md) |
| Worker | One task, including corrections | Original task session | Its PM, from a Project comment; or `bellox worker start` in a terminal | [Workers](../packages/bellox/README.md#workers) |

- Native turns use the instructions in [`packages/bellox/src/native/onboarding.ts`](../packages/bellox/src/native/onboarding.ts); [Hub comment replies](../docs/HUB-WATCH.md) covers routing, the reply in the thread and recovery.
- Each role keeps its own memory in local Markdown files: see [Memory](../docs/MEMORY.md).
- A role adds no permission. Every role follows Global Rules within the Hub's Projects tab, and work comes from the authenticated owner or verified guests on the current native-chip grant line.

The role guides of the HappyHerd runtime (`oldblue.md`, `project-manager.md`) and the skills they used were removed with that runtime: BellOx no longer has its tracked sessions, side chats or daemon schedules.
