# BellOx

```text
bellox             → start a Claude session; bellox codex, agy, grok, dsh or acp for other agents
bellox session     → create, send to, inspect and resume sessions and side chats
bellox daemon      → background service that starts and tracks sessions
bellox server      → local sync server, API only, data in ~/.bellox/server-data
bellox doctor      → configuration, sign-in and process diagnostics
bellox --help      → every command
```

The BellOx command line tool is HappyHerd's runtime, imported unchanged from
one pinned commit and then given its own name, executable and home folder.
[docs/PROVENANCE.md](https://github.com/NickGuAI/Bell-Ox/blob/main/docs/PROVENANCE.md)
says what was imported and how to verify it.

- **Home folder.** `~/.bellox`, or the folder in `BELLOX_HOME_DIR`. BellOx never
  reads, adopts or migrates `~/.happyherd` or older homes.
- **Service defaults.** Sign-in and sync default to `http://127.0.0.1:3005`.
  `bellox server` runs the sync server on this machine. An explicitly selected
  server or web authentication URL takes precedence; see
  [endpoint settings](../../docs/DATA.md#endpoint-defaults).
- **Pre-release.** Only install a published package when a release in the
  [BellOx repository](https://github.com/NickGuAI/Bell-Ox) links to it.

It requires Node.js 20 or later.

## Local worker for an independent PM

```text
                         ┌→ HappyHerd (--provider ENGINE) ─┐
independent PM → start ───┤                                ├→ result to same PM → explicit accept
                         └→ direct Codex (read-only, once) ┘
```

After `bellox setup --independent --project example --path /absolute/workspace`,
use the local CLI controller to run one task through an installed HappyHerd:

```sh
bellox worker start --via happyherd --project example --task task-001 --provider codex --json < brief.txt
bellox worker result --via happyherd --project example --task task-001 --json
bellox worker accept --via happyherd --project example --task task-001 --json
```

Keep the task ID and `--via` route stable across retries and these three actions;
an existing task cannot switch routes. `--via` is required for every action.
Start reads a non-empty text brief from stdin (up to 64 KiB); the workspace comes from the saved
independent PM record. `--provider` selects HappyHerd's engine, not a direct
provider integration. HappyHerd is used only when explicitly selected; setup
and independent PM commands keep their existing behavior.

The local HappyHerd worker session must have permission to write its private
result to the specified state path under your BellOx home (`BELLOX_HOME_DIR`,
default `~/.bellox`); workspace-only access may prevent this. HappyHerd session
archival also requires existing account-control access.

`result` delivers the task's private result to the same PM and prints its answer.
If the PM is busy, retry `result` with the same IDs. Inspect that answer before
running `accept`: acceptance is explicit approval after delivery and archives
only the owned worker. Neither command reads stdin or takes `--provider`.
The read-only PM does not dispatch workers or approve them automatically.
Run `bellox worker --help` for usage. This path is covered by simulated tests;
real provider/session verification is separate.

For a direct **Codex worker: read-only, one-shot**, use the same independent PM
with a new task ID and an installed Codex executable:

```sh
bellox worker start --via codex --project example --task task-002 --json < brief.txt
bellox worker result --via codex --project example --task task-002 --json
bellox worker accept --via codex --project example --task task-002 --json
```

| Route | Execution | Provider option | Acceptance |
| --- | --- | --- | --- |
| `--via happyherd --provider codex` | Codex inside local HappyHerd | Required on start only | Archives the owned HappyHerd worker |
| `--via codex` | New direct Codex thread, read-only, one-shot | Rejected for all actions | Records explicit acceptance |

The direct worker reads the saved PM workspace. The controller captures its
final answer and saves the result after it exits; the read-only worker does not
write the result file. The JSON `sessionId` is the new Codex provider thread ID.

```text
worker exits + result saved → ready → result to PM → delivered → explicit accept → accepted
```

Repeated commands return the current state. `result` and `accept` remain separate;
the PM stays read-only and never starts workers or approves results automatically.
This increment has no worker resume or rework. Missing route selection or an
unavailable selected executable fails explicitly; neither route falls back to
the other. Direct Codex CLI routing is covered by mocked tests; real execution
remains a separate acceptance step.

Once a release in this repository links its npm package, install with:

```sh
npm install --global bellox --foreground-scripts
```

Use `--foreground-scripts` from the first install. It makes npm share install
scripts' output with your terminal, including engine-download errors and the
recovery command. Without it, Windows npm can show only a debug-log path when
installation fails. See [npm's foreground-scripts setting](https://docs.npmjs.com/cli/v11/using-npm/config/#foreground-scripts).

The local server needs a native Prisma engine. Preparation retries three times;
if the engine remains unavailable, installation fails. Restore network/proxy
access to `binaries.prisma.sh` or your configured `PRISMA_ENGINES_MIRROR`, then
repeat your original install command with `--foreground-scripts`, keeping the
same version or tarball and any `--prefix` option. Do not rely on running
`bellox` to diagnose a failed install: npm may have removed its command.
