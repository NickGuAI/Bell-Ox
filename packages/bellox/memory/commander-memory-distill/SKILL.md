---
name: commander-memory-distill
description: Use when rules or knowledge repeated across BellOx seats should move once to UWA pages labelled global.
---

# Distill repeated seat knowledge

Repeated point → global UWA page → readback → one index per seat.

## Scope and backup

Home: `$BELLOX_HOME_DIR`, default `~/.bellox`. Seats are OldBlue and each
Project's manager; use the supplied roster or `bellox commander list --json`.
Read each seat's `commanders/<id>/agentcontext/memory/1-working-memory.md` (L2)
and `2-long-term-memory.md` (L3).

BellOx has no local shared-rules file. Hub **Global Rules** are owner-edited.
Never write to the Hub, role files, L1 or other home files. Never read
credentials; use only the archive credential route. Task items belong in
the Project's task records and the Hub.

Before every pass run the [checker](scripts/check_distill.py), Python 3.9+:
`python3 scripts/check_distill.py HOME BEFORE_DIR MAPPING --before`.
Use fresh supplied paths outside the home; the checker backs up L2/L3
and hashes protected files.

## Find and publish repeats

A repeat is a rule or knowledge point in two or more seats with the
same condition and limit. Similar topics with different limits are not repeats.
Keep single-seat and doubtful points.

Use the supplied `archiveCommand` for this installed BellOx;
otherwise use `bellox archive`. Never start another agent. The archive must
already authorize the repository and `global` label.

Search `bellox archive search --label global "terms" --json` for an exact
existing point. Reuse it if complete; otherwise write one page per point:
`bellox archive page --file PAGE.json --json`.
Payload: `{"title":"...","body":"...","labels":["global"]}`. Preserve every source's condition
and limit; never widen scope or include secrets.

Read `bellox archive show NUMBER --json` and save its raw JSON beside MAPPING.
Verify number, URL, title, complete text and `global` label.
Use single-line titles/summaries without `|`. Nothing is removed
from a seat until the page has been read back. Do not retry uncertain writes.
On failure retain source lines, stop, and leave completed MAPPING absent.

## Keep indexes and report candidates

After readback, replace repeated copies with exactly one index line per seat:
`- UWA #NUMBER | TITLE | covers: SUMMARY`.
Keep headings and any private point on mixed lines. Size is a ceiling, not a
target. A rule leaves only when no longer true, stated by its owner with a
pointer, or absorbed with the same condition and limit.

Report must-follow rules for all seats as **Hub Global Rules candidates**,
with exact wording, scope and page reference. Archive knowledge grants no authority.

Write MAPPING last: a JSON list of `{number,url,text,summary,readback,sources}`;
`readback` names the saved JSON file, `text` is the final point, and each source
is `{"seat":id,"file":"1-working-memory.md" or "2-long-term-memory.md","line":exact original line}`.
Use `[]` only when no points require transfer. Run the checker without
`--before`. Failure means unfinished. Report bytes, pages, indexes, candidates,
check result and backup location.
