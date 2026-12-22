# Google in BellOx

The default `bellox setup` installs gwscli when it is missing and runs its sign-in itself: see [Onboarding](ONBOARDING.md), step 5.

```text
BellOx code ──► packages/bellox/src/google ──► gwscli ──► Google's Workspace services
               (one module, typed results)    (Google's     Drive · Docs · Sheets · People
                                               official CLI)
                       │                          │
                       │ checks the account       └─ keeps the one sign-in of this OS user
                       └─ before its first call
```

Every Google call in BellOx goes through one module, [`packages/bellox/src/google`](../packages/bellox/src/google), which runs Google's official Workspace CLI as a subprocess. Nothing else in BellOx talks to Google.

## Which tool

| | |
| --- | --- |
| Tool | `gwscli`, Google's official Google Workspace CLI ([guide](https://developers.google.com/workspace/guides/workspace-cli)) |
| Install | `npm install -g @googleworkspace/gwscli` (Node.js 22 or later), or Google's install script from the guide |
| Built against | `gwscli version` → `1.0.24.1047115588`, npm launcher `1.0.0` |
| Not used | `gws`, from [googleworkspace/cli](https://github.com/googleworkspace/cli): a community project that its README says is not an officially supported Google product. `gog`, the tool HappyHerd uses. |

The npm launcher downloads the gwscli program from `dl.google.com` and updates it at most once a day. gwscli reads its command list from Google's servers. A newer gwscli can change a command, so BellOx's tests pin the command lines that 1.0.24 accepts.

## How you sign in

You do this once, in your own terminal. `bellox setup` does steps 2 and 3 for you: it installs gwscli when it is missing (`npm install --global @googleworkspace/gwscli`), runs `gwscli auth setup` when you give `--credentials FILE`, and then the sign-in below, unless a sign-in for the same account already works. The sign-in opens a browser and waits, so it cannot run unattended; with `--json`, its prompts go to standard error and the result to standard output.

1. Create an OAuth client in Google Cloud, as the [guide](https://developers.google.com/workspace/guides/workspace-cli) shows: application type "Desktop app", with "Use this client for an AI-powered agent" selected, and the Drive, Docs, Sheets and People services turned on.
2. `gwscli auth setup --oauth_client_file=/path/to/client_secret.json`, or `bellox setup --credentials /path/to/client_secret.json`
3. Sign in for exactly the commands BellOx runs:

   ```sh
   gwscli auth login "people get_user_profile" "drive search_files" "drive get_file_metadata" "drive get_file_permissions" "drive create_file" "drive download_file_content" "drive copy_file" "drive trash_file" "drive read_file_content" "drive add_comment_reply" "docs read_doc" "docs update_doc" "sheets get_values" "sheets update_values"
   ```

   This asks for these scopes (from `gwscli auth login ... --print-scope-only`): `documents.readonly`, `drive.file`, `drive.metadata.readonly`, `drive.readonly`, `spreadsheets`, `spreadsheets.readonly`, `userinfo.profile`, and `documents` for `docs update_doc` (the scope its `--show-scopes` recommends besides `drive.file`), which setup uses to fill in the Hub. If you signed in before `docs update_doc` joined the list, sign in again with the line above: until you do, copying the Hub stops at a sign-in step, and the next setup run finishes it.

   `drive get_file_permissions` lets [credentials](CREDENTIALS.md) check that their folder and Sheet are yours alone. It adds no scope: the list asks for the same scopes with it as without it (gwscli 1.0.24, `--print-scope-only`). If you signed in before it joined the list, run the line above once more, in your own terminal, before your first `bellox credentials` command. Rerunning `bellox setup` does not do this for you while your earlier sign-in still works.

gwscli keeps one signed-in Google account per OS user and has no `--account` flag. So BellOx checks the account instead of choosing it: before its first call, it asks gwscli who is signed in (`people get_user_profile`). If that is not the account BellOx uses, BellOx runs nothing and says so. If BellOx has no account selected, it runs nothing at all. You select it once, with `bellox drive ensure --account EMAIL`, and BellOx saves it with its folder. `bellox setup` counts Google Workspace as ready when gwscli names the signed-in account.

## The BellOx folder

BellOx keeps its files in one folder named `BellOx` at the top of your My Drive. You do not choose it. `bellox drive ensure --account EMAIL` finds or creates it and saves it; `bellox drive show` prints the saved folder without calling Google.

```text
saved folder for this account? ──yes──► still a folder, not in the trash? ──yes──► use it (no search)
        │ no                                      │ deleted or in the trash
        ▼                                         ▼
search the top of My Drive: folders named "BellOx" that you own, not in the trash
        ├─ none ──────► create it ──┐
        ├─ one ───────► use it ─────┴──► save { account, id, name }
        └─ two or more ► stop: list them, change nothing, ask you to keep one
```

Running it again finds the saved folder by ID and changes nothing, even after you rename or move it. If checking the saved folder fails for another reason (no access, a rate limit, sign-in), BellOx stops and keeps it.

## What BellOx stores

In `google/drive-folder.json` in the BellOx home (`~/.bellox`), a file only you can read: the Google account BellOx uses and the BellOx folder's ID and name, for example `{ "account": "you@example.com", "id": "1AbC…", "name": "BellOx" }`. Other BellOx commands read this selection only through `readGoogleSelection(home)` in [`managedFolder.ts`](../packages/bellox/src/google/managedFolder.ts): the account and the folder, or `not-set-up` until `bellox drive ensure --account EMAIL` has saved them, or `failed` for a damaged file, which BellOx reports and never replaces.

In `google/hub.json`, also readable only by you: the Hub that setup copied into the BellOx folder, with its account, ID and whether its tabs are filled in, for example `{ "account": "you@example.com", "id": "1XyZ…", "filled": true }`. `bellox hub ensure`, which setup runs, reuses it on every later run, and stops with its path when it is damaged ([the copy step](../hub/README.md#the-copy-step)). Other commands read it through `readHub(home)` in [`hub.ts`](../packages/bellox/src/google/hub.ts). In `google/access-sync.json`, also yours alone: the Hub and the email addresses of the people `bellox access sync` has seen mentioned on the README tab, so it adds each person once. No Google token or password: gwscli keeps the sign-in. BellOx does not change gwscli's own settings, including its usage reports to Google, which are on by default (`gwscli logging off` turns them off).

## What each operation runs

| BellOx | gwscli command | What BellOx reads back |
| --- | --- | --- |
| `drive.find`, `drive.list` | `drive search_files --query=… --excludeContentSnippets` | `files[]`, every page |
| `drive.get` | `drive get_file_metadata` | the file |
| `drive.createFolder` | `drive create_file --contentMimeType=application/vnd.google-apps.folder` | the folder |
| `drive.upload` | `drive create_file --filePath=… --disableConversionToGoogleType` | the file |
| `drive.download` | `drive download_file_content --destinationPath=…` | the saved path |
| `drive.copy` | `drive copy_file` | the copy |
| `drive.createDocument` | `drive create_file --textContent=… --contentMimeType=text/markdown`: Drive converts the Markdown | the Google Doc |
| `drive.trash` | `drive trash_file --fileId=…` | empty success, returned by the adapter as `{ id }` |
| `docs.read` | `docs read_doc` | `content` |
| `docs.update` | `docs update_doc`, one `--requests` per `documents.batchUpdate` request | the replies |
| `docs.listComments` | `drive read_file_content --includeComments` | `commentThreads[]` |
| `docs.reply` | `drive add_comment_reply` | the reply |
| `sheets.read`, `sheets.write` | `sheets get_values`, `sheets update_values` (one `--values` per row) | `values`, the update result |

Failures come back as one of: `no-account`, `not-installed`, `not-signed-in`, `wrong-account`, `no-access`, `rate-limited`, `not-found`, `needs-approval` (gwscli asked for a confirmation; BellOx closes its input and never answers one), or `failed`. gwscli exits with 1 for every failure, so BellOx reads the kind from its error text.

The trash operation moves a file to Drive’s trash; it does not permanently delete it.
Its input and empty response follow Google’s [trash_file reference](https://developers.google.com/workspace/drive/api/reference/mcp/tools_list/trash_file).
The adapter preserves permission, rate-limit and approval failures. It never answers an approval prompt.

## Who wrote a comment

```text
New Hub: bellox setup → one BellOx-agent: comment on README
                     → signed-in Google write response → private owner identity receipt
Each pass: current README access list + comment author → allow or skip
Older Hub: bellox access bind-owner [--json] → the same binding step, explicitly
```

Setup binds the owner's stable Google user ID from that write response, never
from an existing comment or its display name. The private receipt,
`google/owner-identity.json` in the BellOx home, ties the account and Hub to that
user ID and the setup comment's IDs. A saved binding is reused. The watcher
never creates or repairs this binding. Rerunning setup does not retrofit older
Hubs: run `bellox access bind-owner [--json]` explicitly. This also applies when
the first setup bind failed before issuing its Google write and left no receipt;
a successful setup rerun can still leave that Hub unbound.

Use a real, private BellOx home, with no symlink in its path or any parent
directory. A symlinked path can fail receipt reads even when no receipt exists;
use the resolved path to the same home, keeping its state in place.

On `owner-identity-uncertain`, preserve the pending receipt and inspect the
README setup comment directly to reconcile whether the write happened. This
version has no supported recovery for a pending binding. Seeing a comment
cannot prove the owner identity or promote the receipt. Do not hand-edit or
delete it, guess an identity, or retry the write; setup and the watcher cannot
recover it automatically.

The README's **Who may trigger agents** list stays authoritative. Binding
requires an explicit, active list containing the signed-in profile's name,
including when the entry is a person mention; an email alone is not enough.
An exact `{{OWNER}}` entry in a found, copied or legacy Hub is read as the
selected owner's profile name, under the same identity protections. An
explicitly empty list grants nobody access. The profile must have a display
name, and the owner must remain on the active list.
A comment with the bound user ID can match the listed owner even when its
display name differs from the profile's
name; contradictory account metadata is refused. A different Google user ID
cannot use the owner's name to gain that access.

Other collaborators still match display names exactly, including case, after
trimming surrounding spaces. Without a bound user match, name-based access
retains this limit: **a display name is not a verified identity.** The Doc's
sharing controls who can comment, and edit access controls who can change the
list. Pending suggestions add nobody; an empty list permits nobody. A missing
README or section defaults to the profile's owner name only on an unbound
Hub, and cannot establish a binding. A bound Hub fails with `no-list` until
its active README list is restored. Missing or anonymous authors and denied
posts are excluded from delivery and forwarded history. List changes take effect on the next pass;
removal cannot retract a message already queued.

## Live verification scope

Real macOS setup evidence on a private Hub covers the signed-in profile,
folders, Hub Doc filling including a person mention with email, tab reading
and a real comment. The profile name matched the listed README person mention.
These checks do not establish live owner-binding acceptance or the complete
comment-to-reply journey. Sheets writes, the full Drive comment output, live
error cases and sign-in reuse across every command are outside that evidence.
