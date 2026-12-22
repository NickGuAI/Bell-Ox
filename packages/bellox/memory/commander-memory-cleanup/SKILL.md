---
name: commander-memory-cleanup
description: Use when cleaning BellOx seat memory into rules or applying approved rule candidates.
---

# Clean seat memory

Fight context rot. Test usefulness over the next three months.

## Rules and items

Memory holds standing preferences, constraints, boundaries, methods and lessons
that outlast today's tasks: one bullet, a **bold name**, one or two sentences,
with its reason or limit.

Tasks, project status, pending decisions, handoffs, assignments, dated events,
IDs and counts are items. Remove them from L2/L3. Look up the Project's task
records and the Hub; search L1 evidence on demand. Without a task record,
report under "items without an owner"; write it nowhere else.
Keep UWA index lines as owner pointers, not task items.

- **L2 — `1-working-memory.md`:** rules for current Projects. Archived Projects'
  rules leave L2; general rules move to L3.
- **L3 — `2-long-term-memory.md`:** the seat's general rules, by topic,
  with one index line on top.

Both load every session. The 64 KiB (65,536 bytes) limit is a ceiling, not a
size target. Do not aim for smaller files. Retain a heading if no rules remain.

## No loss

A rule leaves memory only when:

- **a:** it is no longer true or applicable; say how you know.
- **b:** its owner states the same rule: USER.md, Hub Global Rules, a skill
  or project guide. Keep a one-line pointer.
- **c:** another rule absorbs it with the same condition and limit intact.

## Approval

Rules drawn from L1 and absent from L2/L3 need user approval. Put them in
`RULE_CANDIDATES.md` under `Pending`: target, exact change, reason with applicable
and excluded scope, and source. Merge only user-ticked `- [x] Approved`
candidates; move them to `Processed`. Rewording, merging or shortening existing
rules needs no approval, even if buried in items.

## Pass and gate

One session handles every seat (OldBlue or one Project's manager) in turn.
Use the supplied roster; otherwise `bellox commander list --json`.
Memory: `$BELLOX_HOME_DIR/commanders/<id>/agentcontext/memory/`;
home defaults to `~/.bellox`. Check doubtful rules against owners or source
evidence; keep if unsure.

Never load L1 (`0-observations.jsonl`) whole. Only remove whole expired low
records or records already merged into L3; never edit or add lines. Never change
`COMMANDER.md`, another seat's files, unapproved shared rules, or write secrets.

Before every pass, run the [checker](scripts/check_memory.py), Python 3.9+:
`python3 scripts/check_memory.py SEAT_DIR BEFORE_HASHES BACKUP_DIR --before`.
Use fresh supplied paths outside the seat directory; this backs up L1/L2/L3.
After editing, omit `--before`. Failure means unfinished.

Report per seat: L2/L3 bytes before/after; rules kept, merged, dropped by a/b/c;
items removed; ownerless items; candidates; check result; backup folder.
