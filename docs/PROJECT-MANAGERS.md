# Project managers

The default PM runs directly in Codex or Claude Code. It needs no BellOx account, server or daemon.

```text
bellox setup → Projects comment → OldBlue → Project tab + native PM
Project comment → same PM → answer, or tasks → review ↔ correction → PM acceptance → reply
```

After setup, ask OldBlue to create a Project in a comment on the Hub's Projects tab. BellOx creates or reuses its PM and replies with the Project tab's link. New Hubs put Project pages under Projects, using the [shared template](../hub/README.md); legacy Hubs keep their existing placement. The controller binds or creates one private PM Doc in the managed folder, confirms its project identity, and links it on the page. The Project page tracks progress by source. The PM reads its private Doc for short, linked action notices of up to 50 characters. To use an existing local workspace, register it first:

```sh
bellox setup --independent --project example --path /absolute/workspace
bellox pm list --json
bellox pm show example --json
bellox pm send --project example --json < message.txt
```

`--independent` prepares sessions only; it creates no Hub or schedule. After `bellox setup`, a Projects comment naming that exact Project ID attaches the registered PM and workspace. New PMs inherit OldBlue's engine unless explicitly selected; existing PMs keep theirs. `pm list` and `pm show` read saved native records, not live process state. See [Hub comment replies](HUB-WATCH.md) for routing and recovery and [Onboarding](ONBOARDING.md) for the full setup.

## Records and recovery

A native PM's record is `native/pm-<project-id>.json` in the BellOx home, beside
OldBlue's; `bellox pm list` and `pm show` read these records without starting a
provider or reading a conversation. [Hub comment replies](HUB-WATCH.md) covers
the state the Hub check keeps, how to stop it and how to recover a route from a
trusted backup.

The runtime PMs of HappyHerd (`bellox pm create`, `pm remove`, `pm list --legacy`
and `pm show --legacy`) were removed with that runtime; see
[Stays in HappyHerd](COMMANDS.md#stays-in-happyherd).
