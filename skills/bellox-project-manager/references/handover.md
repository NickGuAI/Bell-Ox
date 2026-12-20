# PM handover

Load when you take over a Project from another PM, or hand yours on. Not on every turn.

```text
 outgoing PM                         incoming PM                       OldBlue
 ───────────                         ───────────                       ───────
 writes the handover in the PM Doc
 pauses its follow-up job ─────────► reads the handover
                                  OldBlue removes the old PM, then creates its replacement
                                     points the follow-up job at itself
                                     checks its new record and tab ─► OldBlue
```

- Keep the Project's memory, history, PM Doc, Drive folder and schedule IDs. The removed PM's old tab and discussion remain; the replacement gets a new registered tab.
- The outgoing PM records in the PM Doc its active work, which sessions it owns, evidence, decisions, blockers and next actions, then pauses its follow-up job with `bellox automation pause ID --json`.
- OldBlue runs `bellox pm remove PROJECT_ID --json` before creating a replacement with `bellox pm create --project PROJECT_ID --path ABSOLUTE_PATH --provider codex --json`. Removal stops and archives the old session and keeps memory, history and discussion. Create reuses the retained memory and records the new session and tab. Never remove that Project ID after the replacement is created: it would remove the new PM.
- The incoming PM reads the handover and verifies `bellox pm show PROJECT_ID --json`, then updates the follow-up job to name its actual session: `bellox automation update ID --instruction TEXT`, then `bellox automation resume ID --json`. The watcher follows the active PM record; editing a tab header does not transfer routing. Keep the original setup time as audit history, not a delivery cutoff.
- Check the new routing and the follow-up job's target, then tell OldBlue. Confirm the old session and its workers were archived by removal; retain their evidence and the handover. Return the answer body in the watcher's matching envelope; the watcher alone adds `<Project>-PM-agent: ` and posts it.
