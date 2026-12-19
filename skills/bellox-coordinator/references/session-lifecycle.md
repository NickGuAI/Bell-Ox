# Worker and reviewer sessions

Load when you start, follow, correct or close a worker or reviewer, or close out its directory. Check exact usage with `bellox session side-chat --help`; do not copy usage into briefs, except the notice command of the handoff part. `--model`, `--effort` and `--permission` are options of `side-chat create` in the HappyHerd command it is carried over from; `docs/COMMANDS.md` shows only its short form.

| Do | Command | State |
| --- | --- | --- |
| Start | `bellox session side-chat create YOUR_SESSION_ID --outcome TEXT --scope TEXT --dependencies TEXT --write-ownership TEXT --verification TEXT --handoff TEXT --context fresh [--provider P] [--model M] [--effort E] [--permission MODE] --json` | Adapted (j): checks the machine's CPU and memory before it starts the child |
| List your children | `bellox session side-chat list YOUR_SESSION_ID --json` | As is |
| Follow one | `bellox session side-chat status CHILD_ID --json` | As is |
| Read its recent messages | `bellox session inspect CHILD_ID --limit 20 --json` | As is |
| Send it a correction | `bellox session send CHILD_ID --text-file ABSOLUTE_FILE --message-id ID --json` | As is |
| Stop it, or resume it | `bellox session side-chat stop CHILD_ID --json`, `bellox session side-chat reopen CHILD_ID --json` | As is |
| Close it | `bellox session side-chat close CHILD_ID --json` | As is |

## Start

- All six brief options are required and must not be empty. `--context fresh` starts the child without your conversation; leave it out only when the child must see your history, which a worker or reviewer never needs.
- The create receipt gives the child's session ID and the settings it applied. Record both in your record before anything else.
- After an uncertain create, list your children before you try again. After an uncertain send, send again with the same message ID. Never make a duplicate to get past an unclear result.

## Follow and correct

- Wait for the child's three-line notice; read its state with `status` when the notice is late. Read one child at a time; do not inspect many sessions at once.
- A correction goes to the same child, with a new message ID per message. A stopped child can be resumed with `reopen`; it keeps its brief and its parent.

## Close

- Close accepted workers and reviewers one at a time, and check that the receipt shows the child closed. Keep its result and its links in your record.
- Never archive your own session to clean up: `bellox session archive` on a parent closes all of its side chats.
- If a setting is not available, report the exact limit. If closing fails, record the child as waiting to be closed, with the error. Do not delete or rebuild a session.

## Close out the work directory

The direct parent closes out each worktree, clone or scratch folder a worker or reviewer used, and records its state in the parent's record. Closing the session does not do this. Each directory ends in one state:

- **Removed:** the path is gone and, for a linked worktree, so is its entry in the owning repository's `git worktree list --porcelain`.
- **Kept:** for a use that remains or an owner's hold, with its owner and the next check, a date or an event. A folder in a scratch area that is cleaned by age cannot be kept, because the cleaning deletes it whatever the record says: copy what must stay to durable storage, check the copy, and record the copy instead.
- **Pending:** with a concrete blocker. A pending directory is not closed out.

Before removal:

- Commits that exist nowhere else are on the remote, with the ref read back, or in a checked bundle. An open pull request alone is no reason to keep a local copy.
- Uncommitted changes, and untracked or ignored files that are useful and cannot be rebuilt, are saved outside the directory in durable storage, and the copy is checked. The record names that copy.
- No running process, schedule or setting uses the directory. An old link in a document is not a use.
- Linked worktrees that use its Git directory are removed first; while one is kept or pending, this directory is kept too.

Remove a linked worktree through its owning repository with `git worktree remove <exact path>`, and a standalone clone or scratch folder by its exact path. If removal fails, record the error as the blocker; do not force it.
