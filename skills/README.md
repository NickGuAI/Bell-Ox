# Skills

The working instructions of the BellOx roles. Each folder is one skill: a `SKILL.md`, read when the skill is used, and `references/` that the skill loads only when a step needs them.

These guides describe the optional imported HappyHerd runtime, including its session and automation commands. For default BellOx setup and PMs, use [Onboarding](../docs/ONBOARDING.md), [Project managers](../docs/PROJECT-MANAGERS.md) and [Hub comment replies](../docs/HUB-WATCH.md). Native setup does not install these skills or require the runtime's services.

```text
 bellox-project-manager ───── uses ─────► bellox-coordinator ───── uses ─────► bellox-brief-and-acceptance
 a PM's daily work                         start, follow, accept, close         the brief, the handoff,
 setup · hub page · handover · schedules   workers and reviewers                and the acceptance check
```

| Skill | Who uses it | For |
| --- | --- | --- |
| [bellox-project-manager](bellox-project-manager/SKILL.md) | A project manager | Setup, comments on its page, the page and PM Doc, handover, its schedules |
| [bellox-coordinator](bellox-coordinator/SKILL.md) | OldBlue and project managers | Starting, following, accepting and closing workers and reviewers; OldBlue's jobs for project managers |
| [bellox-brief-and-acceptance](bellox-brief-and-acceptance/SKILL.md) | Every role | The six-part brief, the worker's handoff, the acceptance check |

- Commands are named as in [docs/COMMANDS.md](../docs/COMMANDS.md). A step that has no BellOx command yet says so.
- `bellox setup` is meant to install these skills into each coding agent's skills folder (task point f). That is not built yet.
- The skills add no permission to any role. Each role follows the Hub's Global Rules.
