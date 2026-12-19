---
name: bellox-coordinator
description: "Use when starting a BellOx worker or reviewer, choosing its settings, following it, accepting its result and closing it, and when OldBlue gives a job to a project manager or accepts its result. The brief's format belongs to bellox-brief-and-acceptance."
---

# Coordinate work

Give bounded work to a fresh session, keep acceptance for yourself, and deliver only results you have checked.

```text
 parent (OldBlue or a PM)                     child (worker or reviewer)
 ────────────────────────                     ──────────────────────────
 brief ── side-chat create --context fresh ─► works from the brief alone
 status, inspect ◄──────────────────────────  handoff file + three lines
 check against every criterion
 accept ── side-chat close ────────────────► closed; its directory closed out
```

## Who starts whom

- OldBlue gives jobs to PMs. A PM starts workers and reviewers. Each child is accepted by its direct parent.
- A worker or reviewer is a side chat of the parent's own session, started fresh, so that it begins with its brief and nothing else: no earlier conversation and no memory.
- The parent scopes, decides, checks and delivers. The worker chooses how to work within its brief, and may use its own agent's subagents; it opens no further BellOx side chat unless its brief asks for one.

## Settings

- `--provider`, `--model`, `--effort` and `--permission` are optional on `side-chat create`. Use what the user asked for, in the request or in the Hub's Global Rules (no BellOx command reads a Hub tab yet); otherwise leave them out, and the machine's defaults apply.
- Use only values the machine offers for that provider; `side-chat create` checks them before the child starts. If a setting is not available, say so; never put another in its place without saying so. Read the applied settings back from the create receipt.
- A permission mode lets an agent work without asking at each step. It does not widen what the brief or the Global Rules allow.
- Workers that run at the same time write to separate folders, such as separate clones or worktrees, or to files that do not overlap. Each brief names its write ownership.

## Give the work

- Write the brief as [bellox-brief-and-acceptance](../bellox-brief-and-acceptance/SKILL.md) says, and keep the format there.
- Load [session-lifecycle.md](references/session-lifecycle.md) to start, follow, correct or close a child.
- A reviewer is a separate fresh side chat that gets the brief and the result, never the worker's conversation.
- A job from OldBlue to a PM goes to the PM's existing session: `bellox session send PM_SESSION_ID --text-file ABSOLUTE_FILE --message-id ID --json`. It links the Project's page and PM Doc and asks for no completion message, readback or notice: the PM reports on its page, as the `bellox-project-manager` skill says.

## Accept and close

- Check the original evidence and the changed result yourself against every acceptance criterion. A worker's summary is not acceptance.
- For a job given to a PM, read its result on the Project's page and PM Doc, and open the evidence they link as far as acceptance needs. Do not wait or ask for a completion message.
- The worker collects evidence and runs checks. Repeat a check only when the result changed, evidence is missing, a check failed, or a concern is still open.
- Send concrete gaps back to the same worker, within the task's scope. Never lower the bar to get a pass.
- Close accepted workers and reviewers, and keep their results and links in your record.
- Close out each of their directories as [session-lifecycle.md](references/session-lifecycle.md#close-out-the-work-directory) says.
- Report completion only after the result, the closes and the directory closeouts are confirmed; a PM reports on its page. Report a setting, start or close that failed exactly as it failed; do not hide a failure behind a duplicate session.
