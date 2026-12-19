# PM handover

Load when you take over a Project from another PM, or hand yours on. Not on every turn.

```text
 outgoing PM                         incoming PM                       OldBlue
 ───────────                         ───────────                       ───────
 writes the handover in the PM Doc
 pauses its follow-up job ─────────► reads the handover
                                     puts its session on the page's first line
                                     points the follow-up job at itself
                                     checks routing and the job ─────► told; closes the old session
```

- Keep what the Project already has: its page, PM Doc, Drive folder and schedule IDs.
- The outgoing PM records in the PM Doc its active work, which sessions it owns, evidence, decisions, blockers and next actions, then pauses its follow-up job with `bellox automation pause ID --json`.
- The incoming PM reads the handover, changes the session on the page's first line to its own, keeping the label, and updates the follow-up job so that its instruction names the new session: `bellox automation update ID --instruction TEXT`, then `bellox automation resume ID --json`.
- Comment delivery follows the page's first line, so it needs no change. Do not move the start time in the PM Doc because the PM changed.
- Check the new routing and the follow-up job's target, then tell OldBlue. OldBlue closes the replaced PM's session with `bellox pm remove <pm-id> --json` (new, task point f, not built yet), which keeps that PM's memory. Close the workers and reviewers it left behind as [bellox-coordinator](../../bellox-coordinator/SKILL.md) says.
