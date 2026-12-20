---
name: bellox-google-workspace
description: Use Google Drive, Docs and Sheets through gwscli, Google's official Workspace CLI, on this machine. Use when a task finds, reads, creates or changes Drive files, documents, spreadsheets or their comments.
---

# Google Workspace through gwscli

`bellox setup google-workspace` installed this skill with `gwscli`, Google's
official Workspace CLI. The sign-in belongs to `gwscli` on this machine;
BellOx stores no Google token.

## Before the first call

1. Run `bellox integration check google-workspace --json`.
2. When `state` is not `ready`, stop and give the User the `nextSteps` from that
   output. The sign-in runs in the User's own terminal and browser, never in
   this conversation.
3. gwscli is signed in as one Google account. `gwscli people get_user_profile`
   prints it as `emailAddress`; `bellox drive show --json` prints the
   `account` BellOx uses. When they differ, stop and tell the User.
4. Give every flag as `--name=value`, and run each call with its input closed
   (for example `< /dev/null`), so a confirmation prompt fails instead of
   waiting. Each command prints JSON.

## Read

| Need | Command |
|---|---|
| Find Drive files | `gwscli drive search_files --query="title contains 'plan'" --excludeContentSnippets` |
| List a folder | `gwscli drive search_files --query="parentId = 'FOLDER_ID'" --excludeContentSnippets` |
| A file's details | `gwscli drive get_file_metadata --fileId=FILE_ID --excludeContentSnippets` |
| A Doc as text, with its comments | `gwscli drive read_file_content --fileId=DOC_ID --includeComments` |
| A Doc as JSON | `gwscli docs read_doc --documentId=DOC_ID` |
| A sheet range | `gwscli sheets get_values --spreadsheetId=SHEET_ID --range='Sheet1!A1:D20'` |
| Download a file | `gwscli drive download_file_content --fileId=FILE_ID --destinationPath=/full/path/file` |

Search results come a page at a time: pass `nextPageToken` back as
`--pageToken=…` until it is gone.

## Write

Show the User the exact change and get a clear yes before anything that other
people see or that is hard to undo: replying, sharing, trashing or overwriting.

| Need | Command |
|---|---|
| Upload a file | `gwscli drive create_file --title=report.pdf --parentId=FOLDER_ID --filePath=/full/path/report.pdf --contentMimeType=application/pdf --disableConversionToGoogleType` |
| Make a folder | `gwscli drive create_file --title=Notes --parentId=FOLDER_ID --contentMimeType=application/vnd.google-apps.folder` |
| Copy a file | `gwscli drive copy_file --fileId=FILE_ID --title=Copy --parentId=FOLDER_ID` |
| Write a sheet range, one `--values` per row | `gwscli sheets update_values --spreadsheetId=SHEET_ID --range='Sheet1!A2:B3' --values='["done",1]' --values='["open",2]'` |
| Reply to a comment | `gwscli drive add_comment_reply --fileId=DOC_ID --commentId=COMMENT_ID --replyContent='Text'` |
| Move a file to the trash | `gwscli drive trash_file --fileId=FILE_ID` |

BellOx keeps its files in the folder that `bellox drive show --json`
names. Put new files there unless the User names another place.

### Comments

- gwscli names a comment's author only by `authorName`, a display name and not
  a verified identity: two people can have the same one.
- A comment thread stays on its text only while at least one character it is
  anchored to remains. Replacing, retyping or moving that text, or rewriting
  the whole Doc, detaches the thread, and Docs cannot put it back. Before an
  edit, read the Doc with its comments (`gwscli docs read_doc
  --documentId=DOC_ID --commentsIncluded`) and change only text outside the
  commented ranges, or add beside them. After the edit, read it again and tell
  the User about every thread that lost its text. Never present retyped text
  or a new comment as the original.

## Other commands

The sign-in from `bellox setup` covers the commands above and Docs edits
(`gwscli docs update_doc`, which setup uses to fill in the Hub). `gwscli SERVICE
--help` lists a service's commands, and `gwscli SERVICE COMMAND --help` a
command's flags. A command outside
the sign-in fails with "no valid cached token found" and names the
`gwscli auth login …` line it needs: give that line to the User to run in
their own terminal. Never print or copy gwscli's tokens or the OAuth client
file.
