#!/usr/bin/env python3
"""Snapshot seat memory before distilling into UWA, then check local readbacks.

  check_distill.py HOME BEFORE_DIR MAPPING --before   hash protected files, copy writable ones
  check_distill.py HOME BEFORE_DIR MAPPING            check after editing

Only existing seat L2/L3 files may change. Removed lines need a mapped UWA page
readback labelled global and one retained index per source seat. No network is used.
"""

import argparse
import collections
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys

MEMORY = ("1-working-memory.md", "2-long-term-memory.md")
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
    paths = [path for name in MEMORY for path in home.glob("commanders/*/agentcontext/memory/" + name)]
    for path in paths:
        resolved = path.resolve()
        if (not resolved.is_relative_to(home.resolve())
                or any(resolved.relative_to(home.resolve()).is_relative_to(skip) for skip in SKIP)):
            raise ValueError("Writable files must stay in the home outside excluded paths")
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
    return [line for line in data.decode("utf-8").splitlines() if line.strip()]


class CheckFailure(Exception):
    """A reason safe to print without quoting memory or a readback."""


def check_mapping(home, copies, allowed, mapping, patterns):
    entries = json.loads(mapping.read_text(encoding="utf-8"))
    if not isinstance(entries, list):
        raise CheckFailure("The mapping must be a list.")
    mapped = collections.defaultdict(set)
    page_numbers, page_urls, points = set(), set(), set()
    for entry in entries:
        number, url, text, summary = (entry[key] for key in ("number", "url", "text", "summary"))
        if (type(number) is not int or number < 1 or not isinstance(url, str) or not url
                or not isinstance(text, str) or not text.strip()
                or not isinstance(summary, str) or not summary.strip() or "\n" in summary or "\r" in summary or "|" in summary):
            raise CheckFailure("A mapping needs a page number, URL, final text and one-line summary.")
        if number in page_numbers or url in page_urls or text in points:
            raise CheckFailure("Each repeated point must map once to one UWA page.")
        page_numbers.add(number)
        page_urls.add(url)
        points.add(text)
        receipt = (mapping.parent / entry["readback"]).resolve()
        if receipt.is_relative_to(home) or not receipt.is_relative_to(mapping.parent.resolve()):
            raise CheckFailure("UWA readbacks must be beside the external mapping.")
        if not receipt.is_file():
            raise CheckFailure("A UWA page readback is missing.")
        raw = receipt.read_text(encoding="utf-8")
        if any(pattern.search(raw) for pattern in patterns):
            raise CheckFailure("A UWA page readback contains a secret pattern.")
        page = json.loads(raw)
        if type(page["number"]) is not int or page["number"] != number or page["url"] != url:
            raise CheckFailure("The UWA page identity does not match its readback.")
        if not isinstance(page["labels"], list) or "global" not in page["labels"]:
            raise CheckFailure("The UWA page readback must carry the global label.")
        if not isinstance(page["body"], str) or text not in page["body"]:
            raise CheckFailure("The final point is missing from the UWA page readback.")
        title = page["title"]
        if not isinstance(title, str) or not title.strip() or "\n" in title or "\r" in title or "|" in title:
            raise CheckFailure("The UWA page readback needs a one-line title.")
        sources = entry["sources"]
        if not isinstance(sources, list) or len({source["seat"] for source in sources}) < 2:
            raise CheckFailure("A repeated point needs sources from at least two seats.")
        for source in sources:
            seat, file, line = (source[key] for key in ("seat", "file", "line"))
            name = f"commanders/{seat}/agentcontext/memory/{file}"
            if file not in MEMORY or name not in allowed or line not in lines((copies / name).read_bytes()):
                raise CheckFailure("A mapped source does not match an original seat-memory line.")
            mapped[(seat, file)].add(line)
        index = f"- UWA #{number} | {title} | covers: {summary}"
        for seat in {source["seat"] for source in sources}:
            seat_lines = [line for name in allowed if Path(name).parts[1] == seat
                          for line in lines((home / name).read_bytes())]
            page_indexes = [line for line in seat_lines if re.match(rf"^\s*-\s+UWA\s+#{number}\b", line)]
            if page_indexes != [index]:
                raise CheckFailure("Each source seat must retain exactly one matching UWA index line.")
    return entries, mapped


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
            print("FAIL: the set of seat memory files changed.", file=sys.stderr)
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
        entries, mapped = check_mapping(home, copies, allowed, args.mapping, patterns)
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
    except CheckFailure as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1
    except Exception as error:
        print(f"FAIL: files, mapping or shared secret patterns are unavailable or invalid ({type(error).__name__}).",
              file=sys.stderr)
        return 1
    print(f"PASS: protected files unchanged; no secret pattern; {removed} removed seat lines, "
          f"all mapped to checked UWA pages and retained indexes ({len(entries)} entries).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
