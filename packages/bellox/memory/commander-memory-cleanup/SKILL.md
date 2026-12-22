---
name: commander-memory-cleanup
description: Use when cleaning BellOx seat memory without losing rules or details.
---

# Clean seat memory

Rules stay → task flow leaves → details await archive.

## Three kinds

- **Rules:** standing preferences, constraints, boundaries, methods and lessons.
  Preserve their conditions, limits and reasons. Promote sound L1 lessons.
- **Task flow (items):** task status, assignments, pending decisions, handoffs,
  done work and events recording only what happened. Remove from L2/L3;
  use the Project's task records and the Hub. Report ownerless items.
- **Details that still have value:** tool behaviour, exact steps, boundary
  conditions, specific numbers and limits, and sources. Keep word for word.
  Never generalize away information. Candidates and reports do not preserve
  them. Only archive moves details; when
  archive is unauthorized or a UWA write is unclear, retain the original text.

Numbers, IDs and dates inside kept details stay; only bare
status counts and task IDs are items. Keep every UWA index line byte for byte:
`- UWA #<number> | <title> | covers: <summary>`; never remove, merge or reword it.

## Rules and limits

A rule leaves only when **a:** no longer true/applicable, with evidence;
**b:** its owner states the same rule in Hub Global Rules, a skill or Project
guide, keeping a one-line pointer; or **c:** another rule absorbs it with the
same condition and limit. Keep doubtful rules.

L2 (`1-working-memory.md`): current Project rules; L3
(`2-long-term-memory.md`): general rules. The 65,536-byte ceiling is not a
target. Previously empty files may stay empty; oversized files may stay but
never grow. Never force shrinkage losing information.

Retired activity block (`<!-- bellox:project-activity:v1 -->` through
`<!-- /bellox:project-activity:v1 -->`): never edit or remove it. Only the
native controller moves it; disappearance requires its fixed local retirement
record and unchanged surrounding L2. Keep damaged/ambiguous marker text unchanged.
Native entries may append.

## Pass and gate

Roster: supplied, or `bellox commander list --json`; OldBlue and Project managers.
Seat: `$BELLOX_HOME_DIR/commanders/<id>/`; home defaults to `~/.bellox`.
Memory and `RULE_CANDIDATES.md` belong in `agentcontext/memory/`.
Keep existing candidates pending or processed, with every tick unchanged. Only Hub Global Rules candidates
need the owner's approval on the Hub; candidate listing alone never permits
removing a rule. Apply rule b after the Hub states it.

Never load L1 (`0-observations.jsonl`) whole. Remove only whole low-tier lines
older than 90 days, or lines already merged into a rule; never edit/add lines.
Never change `COMMANDER.md`, another seat or the Hub; never write secrets.

Before every pass run the [checker](scripts/check_memory.py), Python 3.9+:
`python3 scripts/check_memory.py SEAT_DIR BEFORE_HASHES BACKUP_DIR --home HOME --before`.
Use fresh paths outside the seat; L1/L2/L3 and existing candidates are backed up.
After editing, omit `--before`. Failure means unfinished.

Report bytes, a/b/c changes, retained details, removed/ownerless items,
candidates, check result and backup folder.
