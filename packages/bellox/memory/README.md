# Memory jobs

HappyHerd's memory observer and reflector, shipped with one addition: they can
run their agents on Claude Code as well as Codex (`--harness claude`). The design
and the commands that run them are in [docs/MEMORY.md](../../../docs/MEMORY.md).

| Here | From HappyHerd at [`dc23a56`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206) | Change |
| --- | --- | --- |
| `memory-observer.py`, `tests/test_memory_observer.py` | `server/scripts/` | A Claude Code harness, `--harness claude`, with its tests. The Codex command is unchanged |
| `commander-memory-cleanup/` (skill text, `scripts/memory-reflector.py`, `tests/`) | `.dev/skills/commander-memory-cleanup/` | One line of `SKILL.md`: the word "supported", which the skill's own contract test lists as retired. A Claude Code harness in the reflector, `--harness claude`, described in `SKILL.md` and tested; the Codex command and every check are unchanged, and both harnesses share one process runner |
| `systemops-preserve-ai-state/scripts/secret_patterns.py` | None; the reflector loads its secret patterns from this path | New, written from public token formats |

`upstream-import.json` maps each copied file to its HappyHerd path at that commit.

They need Python 3.9 or later. Run the tests from this folder:

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
cd commander-memory-cleanup && python3 -m unittest discover -s tests -p 'test_*.py'
```

The npm package ships the scripts, the skill text and this file, not the tests.
