---
name: bellox-brief-and-acceptance
description: "Use when writing a brief for a BellOx worker or reviewer, when handing back a result as a worker or reviewer, and when accepting a result. Defines the six-part brief, the handoff and the acceptance check; starting and closing sessions belongs to bellox-coordinator."
---

# Brief, handoff and acceptance

A worker starts fresh: it knows only what its brief says and links. Give it enough to act, then check its result against criteria agreed before it started.

## The brief

Six parts, one for each required option of `bellox session side-chat create`:

| Part | Option | What it holds |
| --- | --- | --- |
| Outcome | `--outcome` | The user's own words, quoted, then what the worker is to deliver |
| Scope | `--scope` | What is in and what is out; the limits, permissions and preferences that apply |
| Dependencies | `--dependencies` | Links to what the worker needs: files, Docs, earlier results, the rules that apply |
| Write ownership | `--write-ownership` | The only folders, files or documents it may change |
| Verification | `--verification` | The acceptance criteria: what must be true, and how each point is shown |
| Handoff | `--handoff` | Where to save the handoff file, and the three-line notice: `bellox session send <your session ID> --text-file <file> --message-id <id> --json`, with your session ID written out |

- Acceptance criteria come before the work. If the request has none, agree them with the user before you delegate; use existing criteria without asking again.
- Link established context instead of copying it, and link the rules that apply instead of repeating them.
- Put no secret in a brief. Name the saved credential the work needs; the worker uses it only through `bellox credentials run` (task point n).
- Do not add scope, and do not prescribe steps the worker can choose itself.
- Save the brief in a file and link it from your record, so that the reviewer gets the same text.

A reviewer's brief has the same six parts: the outcome is "check this result against this brief"; the dependencies are the worker's brief and its result, never the worker's conversation; it may write only its review file; its verification is a verdict on each acceptance criterion with the evidence for it; its handoff is the review file and three lines.

## The handoff (worker or reviewer)

- Save the result and its evidence in the handoff file the brief names: what changed, the revision, each check and its result, any effect outside your directory, anything unresolved, and each directory you used: machine, exact path, repository, where the result is saved, and anything that still uses it. When blocked, record the exact error, without secrets.
- Then send your parent at most three short lines, with your parent's session ID from your brief: `bellox session send PARENT_SESSION_ID --text-file ABSOLUTE_FILE --message-id ID --json`.

```text
Ready for parent verification.
The requested change and its checks are complete.
Evidence: <handoff file path>
```

- Only a worker or reviewer sends this notice. A PM reports on its page, as the `bellox-project-manager` skill says.

## Acceptance

- Compare the actual result and evidence with every acceptance criterion, yourself. Resolve each concrete gap before you deliver.
- Done means: the requested outcome is checked, the reviewer's findings are dealt with, and the workers and reviewers are closed with their directories closed out, as [bellox-coordinator](../bellox-coordinator/SKILL.md) says. The parent then delivers the result and any limit that remains; a PM delivers on its page.
