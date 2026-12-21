# Credentials

```text
Your terminal ──value──► BellOx ──encrypted row──► BellOx / credentials (Google Sheet)
                           ▲
                 local credentials.key
                           │
                           └──decrypted value──► chosen command's environment
                                                 stdin / stdout / stderr inherited
```

The Sheet contains names and encrypted values. BellOx creates it on first use,
including `list`, inside the managed Drive folder saved by Google setup. It
uses that folder ID without searching for or adopting another folder. It
requires the folder and Sheet to have only the signed-in user as owner; shared or unrecognized
permissions stop the operation. BellOx does not change sharing settings.

## Where things live

| Item | Location | Contents |
| --- | --- | --- |
| Sheet | Managed BellOx Drive folder, named `credentials` | Names and authenticated encrypted records |
| Key | `~/.bellox/credentials.key`, or `credentials.key` in `BELLOX_HOME_DIR` | Random 32-byte local encryption key |
| Value during use | BellOx memory, then the chosen child's environment | Decrypted during an operation |

Each value is encrypted using Node's built-in AES-256-GCM with a fresh random
nonce. BellOx generates the key locally and never sends it to Google. On macOS
and Linux the key file is owner-only; Windows protection depends on the user
profile's filesystem permissions. Keep the key out of Drive sync and backups
uploaded to Google. Keep a separate secure offline copy for recovery: losing
it makes the stored credentials unusable. BellOx does not replace a missing
key for an existing store, and JavaScript memory is not guaranteed to be
securely erased after use.

## Protection limit

Someone with only access to the Sheet can see names and ciphertext, but cannot
read the stored values without the local key. An agent running as your OS user
can read that key or launch a command that uses or exports a value, so this is
not an isolation boundary against that agent.

## What to type

The CLI uses the Google account and managed BellOx folder selected by
`bellox drive ensure --account EMAIL`. Without that selection,
operations return `setup-required` before any Google call or value input. A
damaged selection returns `failed` with a recovery instruction and leaves the
record in place. Help works without setup.

Follow [Google setup](GOOGLE.md#how-you-sign-in). Its one sign-in, which
`bellox setup` runs for you, includes `drive get_file_permissions`, the command
that checks the folder's and the Sheet's sharing. If you signed in before that
command joined the list, run the `gwscli auth login` line from
[Google setup](GOOGLE.md#how-you-sign-in) once more, in your own terminal,
before your first `bellox credentials` command; rerunning `bellox setup` does
not repeat a sign-in that still works. The credentials handler never starts a
sign-in flow itself.

```sh
bellox setup google-workspace
bellox drive ensure --account you@example.com
bellox credentials add service-token
bellox credentials list
bellox credentials list --json
bellox credentials run --env SERVICE_TOKEN=service-token -- your-tool
bellox credentials run --json --env SERVICE_TOKEN=service-token -- your-tool
bellox credentials remove service-token
```

`add` reads a hidden terminal prompt or piped standard input. Never put the
value after the name or in a shell command: arguments can enter history and
process listings. Piped input preserves spaces and interior newlines, removing
one final line ending. The prompt accepts one line; use stdin for values with
newlines or tabs.

Names are visible metadata; keep them free of secret content. They start with
an ASCII letter and contain up to 128 ASCII letters, numbers, dots, underscores
or hyphens. Values must be nonempty, contain at most 8192 UTF-8 bytes and have no
NUL character; the store supports up to 1000 entries. Adding an existing name
fails; remove it first to replace its value.

`run` accepts repeated `--env VARIABLE=name` mappings. It starts the executable
directly, without a shell, and puts values only in that child's environment;
it does not change BellOx's parent environment. The child inherits stdin,
stdout and stderr, so terminal interaction and normal tool output work. BellOx
returns the child's exit status. Child programs can still write files, print
values or send network requests; choose commands you trust.

`--json` goes before `--` on `run`. When the child writes output, stdout contains
that output followed by BellOx's single status object after the child finishes.
BellOx's own results and errors contain names, status or fixed messages, never
credential values; the child's output passes through unchanged.

| Command with `--json` | BellOx output |
| --- | --- |
| `add` | `{"added":true}` |
| `list` | `{"names":["service-token"]}` (or an empty names array) |
| `remove` | `{"removed":true}` |
| `run` | `{"exitCode":0}` (with the actual child exit code) |
| BellOx error | `{"error":"...","code":"..."}`; no raw error or supplied value |

There is no reveal command. Wrong or missing keys fail closed, including on
`list` and `remove`. Removal clears the active entry; Google revision history
may retain its encrypted former value, and removal does not revoke the
credential at its provider.

An operation holds `credentials.key.lock`, including while a child is running;
other operations using that key fail with `busy`. An interrupted process may
leave that lock behind: remove it only after verifying no credential operation
is running. Writes from multiple machines are not coordinated; use one machine
for mutations.

A minimal local viewing page and a 1Password CLI backend are later options.
