# Terminal first run and machine pairing

This guide covers the older, service-backed path, which `bellox setup --legacy` selects. The default `bellox setup` is native and needs no server: see [Onboarding](ONBOARDING.md).

BellOx account setup, account approval and machine pairing run in the terminal.
This guide describes the commands in this source revision. The npm command below
is the installation interface for a published package containing these commands;
this guide does not establish that such a package has been published or tested.

## First machine

With that package available, install and start setup:

```sh
npm install -g bellox
bellox setup --legacy
```

Legacy setup defaults to the bundled server at `http://127.0.0.1:3005`. If it starts
that server, leave the terminal open and use a second terminal for commands.
If the server is already running, setup reuses it. To select an existing server,
use `bellox setup --server URL`. Both the account and later commands use that
server. Use `bellox setup --help` to see account and integration setup options.

Setup creates the account, saves separate account-control and machine
credentials, and prints the recovery-file location. BellOx keeps its local state
in `~/.bellox`, or the home selected by `BELLOX_HOME_DIR`. Copy the recovery file
to a safe private location. Its contents grant full account access: do not paste
them into chat, command arguments or version control.

Install and sign in to the chosen agent harness separately. For example, after
Codex is ready, use an existing absolute workspace path:

```sh
bellox daemon start
bellox project create --name "Example project" --json
bellox session create --local --path ABSOLUTE_WORKSPACE --provider codex --project PROJECT_ID --json
bellox session send SESSION_ID --text-file ABSOLUTE_PROMPT_FILE --message-id first-message --json
bellox session inspect SESSION_ID --limit 20 --json
bellox resume SESSION_ID
bellox session archive SESSION_ID --json
```

Replace uppercase placeholders with your paths or the preceding command's IDs;
quote paths that contain spaces. Leave the resumed provider when finished before
archiving. Inspect again to see the agent's response: acceptance of a send is not
evidence that the agent completed the task. Reuse the same message ID if retrying
an uncertain send. Resume retains the original machine and provider state;
account recovery alone does not recover a provider thread or local session files.

Stop the daemon with `bellox daemon stop`, then stop a setup-owned server with
Ctrl+C in its terminal. Restart that local server with `bellox server` when you
need it again.

## Existing or second machine

Both machines must use the same reachable server. A server bound to the first
machine's loopback is not reachable from a physical second machine. Provision a
reachable endpoint using the existing server/deployment tools before linking.
A fresh first machine selects it with `bellox setup --server URL`. A home already
using another server is refused; use a fresh BellOx home for the selected server.

On the fresh second machine:

```sh
bellox setup --server URL --link-account
```

On the first terminal holding that account and using the same server, approve
the complete public key shown by the second terminal:

```sh
bellox machine auth approve PUBLIC_KEY
```

Approval grants account-wide control, so confirm which terminal requested it.
The second terminal finishes setup and saves its own machine key. If interrupted
after approval, run `bellox setup --server URL` to finish using the saved account
key; omit `--link-account` because the home is no longer fresh. On that machine:

```sh
bellox daemon start
bellox machine pair
```

On the first machine, review the exact identity and then confirm it:

```sh
bellox machine pair check CODE --json
bellox machine pair confirm CODE --machine MACHINE_ID --host HOST --request-id pairing-attempt-1 --json
```

Use the machine ID and host returned by check. Codes last two minutes. Expired
codes and a second confirmation with a new request ID are refused; another
account's machines are excluded from the account catalog. Reuse the original
request ID only to recover the same confirmation receipt after a lost response.
`bellox machine pair cancel` cancels a pending code on its originating machine.
Pairing identifies an already enrolled machine; it never transfers account
credentials.

For an existing home whose account control needs linking again, run:

```sh
bellox machine auth login
```

Approve its public key with `bellox machine auth approve PUBLIC_KEY` on another
terminal that already holds the account. Check the link with
`bellox machine auth status`.

## Restore

On a fresh home using the original server:

```sh
bellox setup --server URL --recovery-file ABSOLUTE_RECOVERY_FILE
```

The recovery file restores account ownership. Preserve or back up the server's
own database as well: an account key cannot recreate deleted Projects or session
history. Setup refuses to replace an existing home's different account or server.

## Connect other tools

Account setup does not select a Google account, connect GitHub or TickTick, or
choose a task tracker. Their explicit setup commands remain available:

```sh
bellox setup google-workspace
bellox drive ensure --account ACCOUNT_EMAIL --json
bellox drive show --json
bellox setup github
bellox setup ticktick
bellox integration list --json
```

Google setup uses gwscli's own sign-in. If it needs your OAuth client file, use
`bellox setup google-workspace --credentials FILE`. `bellox drive ensure` finds
or creates BellOx's managed folder for the selected account; `bellox drive show`
reads the recorded selection without contacting Google.

Use `bellox setup --all` to explicitly select all integrations. To choose GitHub
as the account's task tracker and record one Project's repository:

```sh
bellox setup --tracker github
bellox setup --project PROJECT_ID --place OWNER/REPO
bellox tracker show --json
```

Tracker and Project-place options alone do not select integrations. For TickTick,
choose `--tracker ticktick` and supply the list identifier as `--place`. Integration
setup may install a missing tool and asks before its sign-in. With `--json`, it
starts no sign-in and prints the state and next steps instead. Each external tool
keeps its own authentication. Use `bellox setup google-workspace --help`,
`bellox integration --help`, `bellox tracker --help` and `bellox drive --help` for
their full options.

## What has been checked

The source-built launcher runs bare setup through server readiness and account
enrollment in a fresh home with process and HTTP stand-ins. Help routes are
checked in isolated homes. Offline fixtures
exercise account setup and the Project/session lifecycle with fake server,
daemon, approval and provider boundaries; two synthetic machines also exercise
real daemon pairing state. Those checks do not qualify a packed or npm-installed
BellOx package, a live server/provider workflow, or two physical machines. This
slice makes no claim that those runs were performed.
