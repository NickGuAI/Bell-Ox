# Google in BellOx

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

You do this once, in your own terminal. BellOx never runs a sign-in: it opens a browser and waits, so it cannot run unattended.

1. Create an OAuth client in Google Cloud, as the [guide](https://developers.google.com/workspace/guides/workspace-cli) shows: application type "Desktop app", with "Use this client for an AI-powered agent" selected, and the Drive, Docs, Sheets and People services turned on.
2. `gwscli auth setup --oauth_client_file=/path/to/client_secret.json`
3. Sign in for exactly the commands BellOx runs:

   ```sh
   gwscli auth login "people get_user_profile" "drive search_files" "drive get_file_metadata" "drive create_file" "drive download_file_content" "drive copy_file" "drive read_file_content" "drive add_comment_reply" "docs read_doc" "sheets get_values" "sheets update_values"
   ```

   This asks for these scopes (from `gwscli auth login ... --print-scope-only`): `documents.readonly`, `drive.file`, `drive.metadata.readonly`, `drive.readonly`, `spreadsheets`, `spreadsheets.readonly`, `userinfo.profile`.

gwscli keeps one signed-in Google account per OS user and has no `--account` flag. So BellOx checks the account instead of choosing it: before its first call, it asks gwscli who is signed in (`people get_user_profile`). If that is not the account BellOx uses, BellOx runs nothing and says so. If BellOx has no account selected, it runs nothing at all.

## What BellOx stores

No Google token or password. gwscli keeps the sign-in. BellOx does not change gwscli's own settings, including its usage reports to Google, which are on by default (`gwscli logging off` turns them off).

## What each operation runs

| BellOx | gwscli command | What BellOx reads back |
| --- | --- | --- |
| `drive.find`, `drive.list` | `drive search_files --query=… --excludeContentSnippets` | `files[]`, every page |
| `drive.get` | `drive get_file_metadata` | the file |
| `drive.createFolder` | `drive create_file --contentMimeType=application/vnd.google-apps.folder` | the folder |
| `drive.upload` | `drive create_file --filePath=… --disableConversionToGoogleType` | the file |
| `drive.download` | `drive download_file_content --destinationPath=…` | the saved path |
| `drive.copy` | `drive copy_file` | the copy |
| `docs.read` | `docs read_doc` | `content` |
| `docs.listComments` | `drive read_file_content --includeComments` | `commentThreads[]` |
| `docs.reply` | `drive add_comment_reply` | the reply |
| `sheets.read`, `sheets.write` | `sheets get_values`, `sheets update_values` (one `--values` per row) | `values`, the update result |

Failures come back as one of: `no-account`, `not-installed`, `not-signed-in`, `wrong-account`, `no-access`, `rate-limited`, `not-found`, `needs-approval` (gwscli asked for a confirmation; BellOx closes its input and never answers one), or `failed`. gwscli exits with 1 for every failure, so BellOx reads the kind from its error text.

## Who wrote a comment

gwscli names a comment's author only by display name: `commentThreads[].headPost.authorName` and `commentThreads[].replies[].authorName`. Its output has no email address or account ID for an author, and anyone can choose the same display name. So BellOx does not treat `authorName` as an identity, and the check of who may trigger an agent cannot rest on it.

## Not checked against live Google

No sign-in and no call to Google was made to build this. The command lines and output shapes come from gwscli 1.0.24's `--help` and `--schema`, Google's reference pages, and gwscli's own error messages. A live check, which needs your consent, is still to do. It should confirm:

- that `create_file` makes a folder from `--contentMimeType`;
- that `update_values` takes one JSON row per `--values`;
- that `read_file_content --includeComments` prints JSON with `commentThreads`;
- the error text Google returns for no access, not found and rate limits;
- that `people get_user_profile` returns `emailAddress` with the scopes above.
