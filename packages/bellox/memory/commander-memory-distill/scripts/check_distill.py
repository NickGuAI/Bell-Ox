#!/usr/bin/env python3
"""Snapshot memory and global before distilling, then check the result without changing it.

  check_distill.py HOME BEFORE_DIR MAPPING --before   hash protected files, copy writable ones
  check_distill.py HOME BEFORE_DIR MAPPING            check after editing

Fails if a file outside the allowed set changed, a secret pattern appears in a
writable file or the mapping, or a line removed from a seat's L2/L3 is not
in the mapping.
"""

import argparse
import collections
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys

MEMORY = ("1-working-memory.md", "2-long-term-memory.md")
GLOBAL = ("AGENTS.md", "agentcontext/USER.md", "agentcontext/rules/*.md", "agentcontext/rules/learnings/*.md")
SKIP = tuple(map(Path, ("agentcontext/rules/proposals", "credentials", "credential-pools",
                       "credentials.key", "credentials.key.lock")))


def _load_secret_patterns():
    owner = Path("systemops-preserve-ai-state/scripts/secret_patterns.py")
    source = Path(__file__).resolve().parents[2] / owner
    spec = importlib.util.spec_from_file_location("ai_state_secret_patterns", source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    patterns = list(module.SECRET_PATTERNS)
    if not patterns:
        raise ValueError("Shared secret patterns are empty")
    return patterns


def writable(home):
    paths = [path for pattern in GLOBAL for path in home.glob(pattern)]
    paths += [path for name in MEMORY for path in home.glob("commanders/*/agentcontext/memory/" + name)]
    if any(not path.resolve().is_relative_to(home.resolve()) for path in paths):
        raise ValueError("Writable files must stay inside the home")
    return sorted(str(path.relative_to(home)) for path in paths if path.is_file())


def protected(home, allowed):
    saved = {}

    def excluded(path):
        return any(path.relative_to(home).is_relative_to(skip) for skip in SKIP)

    def inaccessible(error):
        raise error

    for folder, directories, files in os.walk(home, onerror=inaccessible, followlinks=False):
        parent = Path(folder)
        directories[:] = [name for name in directories if not excluded(parent / name)]
        for name in directories + files:
            path = parent / name
            relative = str(path.relative_to(home))
            if excluded(path) or relative in allowed:
                continue
            if path.is_symlink():
                saved[relative] = "symlink:" + os.readlink(path)
            elif path.is_file():
                saved[relative] = hashlib.sha256(path.read_bytes()).hexdigest()
    return saved


def lines(data):
    return [line.rstrip() for line in data.decode("utf-8").splitlines() if line.strip()]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("home", type=Path)
    parser.add_argument("before_dir", type=Path)
    parser.add_argument("mapping", type=Path)
    parser.add_argument("--before", action="store_true")
    args = parser.parse_args(argv)
    home = args.home.resolve()
    try:
        if any(path.resolve().is_relative_to(home) for path in (args.before_dir, args.mapping)):
            raise ValueError("The snapshot and the mapping must be outside the home")
        hashes_file, copies = args.before_dir / "hashes.json", args.before_dir / "files"
        if args.before:
            allowed = writable(home)
            args.before_dir.mkdir(mode=0o700)
            saved = protected(home, set(allowed))
            for name in allowed:
                target = copies / name
                target.parent.mkdir(parents=True, exist_ok=True)
                data = (home / name).read_bytes()
                with target.open("xb") as backup:
                    backup.write(data)
                saved["copy:" + name] = hashlib.sha256(data).hexdigest()
            with hashes_file.open("x", encoding="utf-8") as output:
                json.dump({"writable": allowed, "hashes": saved}, output, sort_keys=True)
            print(f"SAVED: {len(allowed)} writable files copied; {len(saved) - len(allowed)} protected files hashed.")
            return 0
        before = json.loads(hashes_file.read_text(encoding="utf-8"))
        allowed = before["writable"]
        if writable(home) != allowed:
            print("FAIL: the set of shared and memory files changed.", file=sys.stderr)
            return 1
        now = protected(home, set(allowed))
        now.update({"copy:" + name: hashlib.sha256((copies / name).read_bytes()).hexdigest() for name in allowed})
        missing = [name for name in allowed if not (home / name).is_file()]
        if now != before["hashes"] or missing:
            changed = sorted(set(now.items()) ^ set(before["hashes"].items()))
            names = sorted({key for key, _ in changed} | set(missing))
            print("FAIL: files outside the allowed set, or the snapshot, changed: " + ", ".join(names[:10]),
                  file=sys.stderr)
            return 1
        patterns = _load_secret_patterns()
        for path in [home / name for name in allowed] + [args.mapping]:
            if any(pattern.search(path.read_text(encoding="utf-8")) for pattern in patterns):
                print(f"FAIL: {path.name} contains a secret pattern.", file=sys.stderr)
                return 1
        mapped = collections.defaultdict(set)
        entries = json.loads(args.mapping.read_text(encoding="utf-8"))
        for entry in entries:
            for source in entry["sources"]:
                mapped[(source["seat"], source["file"])].add(source["line"].rstrip())
        unmapped, removed = [], 0
        for name in allowed:
            parts = Path(name).parts
            if parts[0] != "commanders":
                continue
            gone = collections.Counter(lines((copies / name).read_bytes())) - collections.Counter(
                lines((home / name).read_bytes()))
            removed += sum(gone.values())
            unmapped += [f"{parts[1]}/{parts[-1]}" for line in gone
                         if line not in mapped[(parts[1], parts[-1])]]
        if unmapped:
            print(f"FAIL: {len(unmapped)} removed seat lines are not in the mapping:", file=sys.stderr)
            print("\n".join(unmapped[:20]), file=sys.stderr)
            return 1
    except Exception as error:
        print(f"FAIL: files, mapping or shared secret patterns are unavailable or invalid ({type(error).__name__}).",
              file=sys.stderr)
        return 1
    print(f"PASS: protected files unchanged; no secret pattern; {removed} removed seat lines, "
          f"all in the mapping ({len(entries)} entries).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
