---
name: commander-memory-distill
description: Use when rules repeated by several BellOx seats should move once into shared rules, then shared rules need compression.
---

# Distill seat rules into shared rules

A rule carried by several seats belongs once in shared rules.

## Files

- **Home:** `$BELLOX_HOME_DIR`, default `~/.bellox`; it may be a copy.
- **Seats:** OldBlue and one manager per Project. Use the supplied roster;
  otherwise `bellox commander list --json`.
- **Memory:** `commanders/<id>/agentcontext/memory/1-working-memory.md` (L2)
  and `2-long-term-memory.md` (L3).
- **Shared:** `AGENTS.md` (a router: add a row only for a new trigger),
  `agentcontext/USER.md`, `agentcontext/rules/*.md`,
  `agentcontext/rules/learnings/*.md`.

Change nothing else; create no file in the home. Never read `rules/proposals/`
or credentials. Use the Project's task records and the Hub to locate items.

## 1. Back up and find repeats

Before every pass run the [checker](scripts/check_distill.py), Python 3.9+:
`python3 scripts/check_distill.py HOME BEFORE_DIR MAPPING --before`.
Use fresh supplied paths outside the home. It copies writable files and hashes
protected files before any edit.

Read every L2, L3 and shared file whole. A repeat is a rule two or more seats
state with the same condition and limit, in any words. Same topic with a
different condition or limit is not a repeat. One seat's rules stay.

## 2. Move each once

- Put it in the shared file the router loads when the rule applies. If already
  stated there, add nothing; if partly stated, preserve every source's condition
  and limit. Never widen scope.
- Write a rule: **bold name**, one or two plain sentences with its reason or
  limit. No dates, IDs or seat names unless the limit needs them.
- Remove it from each seat. Rewrite mixed lines to retain that seat's private
  rule. Keep headings.

Without an existing shared owner, keep the seat rules and report the gap.

## 3. Compress shared rules

Memory holds rules, not items. Receipts, IDs, thread links, counts and status
leave; a rule may keep a short source tag. A rule leaves only if:

- **a:** it is no longer true; say how you know.
- **b:** its owner (another shared file, skill or project guide) states it;
  keep a one-line pointer.
- **c:** another rule absorbs it with the same condition and limit.

Size is a ceiling, not a target. Keep if unsure. USER.md owner instructions
keep their meaning and authority.

## 4. Mapping and check

Write MAPPING last, as JSON outside the home: a list of
`{"global_file", "rule", "change", "sources"}`. Use the final rule text and
change `added`, `changed` or `existing`; each source is
`{"seat": id, "file": "1-working-memory.md" or "2-long-term-memory.md", "line": exact original line}`.

Run the checker again without `--before`. Failure means unfinished.
Report bytes before/after, rules moved, and shared rules dropped by a/b/c.
