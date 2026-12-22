---
name: commander-memory-distill
description: Use when two or more OxBell seats repeat a rule that could belong in the Hub's Global Rules.
---

# Distill repeated rules into candidates

Repeated rule → OldBlue's candidates → owner approval on the Hub.

## Scope and backup

Home: `$OXBELL_HOME_DIR`, default `~/.oxbell`. Seats are OldBlue and each
Project's manager; use the supplied roster or `oxbell commander list --json`.
Read each seat's `commanders/<id>/agentcontext/memory/1-working-memory.md` (L2)
and `2-long-term-memory.md` (L3).

OxBell has no local shared-rules file. Change no seat memory, role file,
shared file or page. Never write to the Hub. Do not read or write UWA pages
or start another agent. Task items belong in the Project's task records and
the Hub; this pass considers rules only.

The only writable file is
`commanders/oldblue/agentcontext/memory/RULE_CANDIDATES.md`, under OldBlue's
seat folder. Preserve its existing candidates, including their wording,
conditions, sources and exact tick state. Never tick or untick an existing
candidate. Never delete pending or processed
entries to make room.

Before every pass run the [checker](scripts/check_distill.py), Python 3.9+:
`python3 scripts/check_distill.py HOME BEFORE_DIR --before`.
Use the fresh supplied path outside the home. This backs up the candidates
file when present and hashes every other path under `commanders/`.
Native records, logs and backup queues are outside this check.

## Compare and propose

Find rules stated by two or more seats with the same condition and limit.
Similar topics with different limits are not repeats. Keep doubtful points
out of the candidate list; report the uncertainty.

Write each repeated rule once under `## 待批阅` in RULE_CANDIDATES.md.
Reuse an existing matching candidate instead of duplicating it. Use an
unchecked `- [ ]` entry with the proposed wording and exact condition and
limit, followed by each source seat, memory filename and original line.
Retain every source line exactly; never include credentials.

Copy these candidates and their source references into the run report.
Candidates are proposals, not rules or storage for valuable details. No
source copy leaves memory because it appears here or in the report.

Only the owner approves these Hub Global Rules candidates on the Hub. A
tick records approval; the skill never adds a Hub rule. Once the Hub states
a rule, a later cleanup pass applies rule b: replace its local copies with
one-line owner pointers. This pass never removes those copies.

Run the checker again without `--before`. Failure means unfinished. Report
candidates, source seats and lines, check result and backup location.
