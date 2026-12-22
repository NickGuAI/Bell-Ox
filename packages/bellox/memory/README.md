# Memory jobs

```text
observe → Python observer → each seat's observations
reflect → one agent → cleanup each seat → distill to global UWA pages → check again
```

The observer comes from HappyHerd at
[`dc23a56`](https://github.com/NickGuAI/HappyHerd/tree/dc23a567f14af0d3bca765f29104b3738ba6f206),
with a Claude Code harness added. `upstream-import.json` retains those source
mappings. Reflection uses two portable skills adapted for BellOx seats and its
home; the former Python reflector launcher and its tests are removed.

| Files | Purpose |
| --- | --- |
| `memory-observer.py`, `tests/test_memory_observer.py` | Observe saved sessions on Codex or Claude Code. |
| `commander-memory-cleanup/SKILL.md`, `scripts/check_memory.py`, `tests/` | Keep rules in seat memory, back up before editing, check the result. |
| `commander-memory-distill/SKILL.md`, `scripts/check_distill.py`, `tests/` | Move repeated points once to read-back UWA pages labelled `global`, keep seat indexes, and check receipts and mappings. |
| `systemops-preserve-ai-state/scripts/secret_patterns.py` | Shared patterns written from public token formats. |

The command and its limits are in [MEMORY.md](../../../docs/MEMORY.md).
Python 3.9 or later runs the observer and checkers. From this directory:

```sh
python3 -m unittest discover -s tests -p 'test_*.py'
python3 -m unittest discover -s commander-memory-cleanup/tests -p 'test_*.py'
python3 -m unittest discover -s commander-memory-distill/tests -p 'test_*.py'
```

The npm package ships both skills and their checkers, not tests or Python caches.
