# Skills

This folder held the working instructions of the HappyHerd runtime's roles: `bellox-project-manager`, `bellox-coordinator` and `bellox-brief-and-acceptance`. They described that runtime's tracked sessions, side chats and daemon schedules, and were removed with it.

BellOx's native roles need no installed skill:

- OldBlue and each project manager run with the instructions in [`packages/bellox/src/native/onboarding.ts`](../packages/bellox/src/native/onboarding.ts). See [Roles](../roles/README.md), [Onboarding](../docs/ONBOARDING.md) and [Project managers](../docs/PROJECT-MANAGERS.md).
- PMs plan scoped tasks, choose available engines, size independent review to risk and return corrections to the original worker. They remain available during execution. A worker starts from a five-field brief; from a terminal, `bellox worker start`, `result` and `accept` do the same: see [Workers](../packages/bellox/README.md#workers).
- Comments reach the roles, and replies go back to the same thread, as [Hub comment replies](../docs/HUB-WATCH.md) describes.
