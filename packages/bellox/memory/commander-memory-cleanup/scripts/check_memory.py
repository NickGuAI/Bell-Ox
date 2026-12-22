#!/usr/bin/env python3
"""Snapshot memory before cleanup and check the result without changing it."""

import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys

MEMORY = Path("agentcontext/memory")
WRITABLE = ("0-observations.jsonl", "1-working-memory.md", "2-long-term-memory.md", "RULE_CANDIDATES.md")
ACTIVITY_BEGIN = b"<!-- bellox:project-activity:v1 -->"
ACTIVITY_END = b"<!-- /bellox:project-activity:v1 -->"
UWA_INDEX = re.compile(rb"^- UWA #[1-9][0-9]* \| ")


class CheckFailure(Exception):
    """A reason that does not quote memory contents."""


def _load_secret_patterns():
    owner = Path("systemops-preserve-ai-state/scripts/secret_patterns.py")
    source = Path(__file__).resolve().parents[2] / owner
    try:
        spec = importlib.util.spec_from_file_location("ai_state_secret_patterns", source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        patterns = list(module.SECRET_PATTERNS)
        if not patterns:
            raise ValueError("Empty patterns")
        return patterns
    except Exception as error:
        raise CheckFailure("Secret patterns are unavailable or invalid (" + type(error).__name__ + ").") from error


def read_bytes(path, label):
    try:
        return path.read_bytes()
    except OSError as error:
        raise CheckFailure("Unreadable file: " + label + " (" + type(error).__name__ + ").") from error


def candidate_lines(data):
    """Keep proposal content when a candidate moves or its checkbox is ticked."""
    headings = {text.encode("utf-8") for text in
                ("pending", "processed", "待批阅", "已处理", "rule candidates", "hub global rules candidates")}
    retained = []
    for line in data.splitlines():
        if not line.strip():
            continue
        if line.lstrip().startswith(b"#") and line.lstrip().lstrip(b"#").strip().lower() in headings:
            continue
        retained.append(re.sub(rb"^(\s*-\s*\[)[ xX](\])", rb"\1 \2", line))
    return collections.Counter(retained)


def activity_blocks(data):
    blocks = re.findall(re.escape(ACTIVITY_BEGIN) + rb".*?" + re.escape(ACTIVITY_END), data, re.DOTALL)
    if data.count(ACTIVITY_BEGIN) != len(blocks) or data.count(ACTIVITY_END) != len(blocks):
        raise CheckFailure("The managed activity block is unreadable or damaged.")
    return blocks


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("seat", type=Path)
    parser.add_argument("before_hashes", type=Path)
    parser.add_argument("backup_dir", type=Path)
    parser.add_argument("--before", action="store_true")
    args = parser.parse_args(argv)
    try:
        if any(path.resolve().is_relative_to(args.seat.resolve())
               for path in (args.before_hashes, args.backup_dir)):
            raise CheckFailure("The baseline and backup directory must be outside the seat directory.")
        before = None
        if not args.before:
            if not args.before_hashes.is_file():
                raise CheckFailure("No baseline: the before-hashes file is missing.")
            try:
                before = json.loads(read_bytes(args.before_hashes, "baseline").decode("utf-8"))
                if not isinstance(before, dict) or not all(isinstance(key, str) and isinstance(value, str)
                                                         for key, value in before.items()):
                    raise ValueError("Invalid hashes")
            except (ValueError, UnicodeError) as error:
                raise CheckFailure("The baseline is unreadable or invalid (" + type(error).__name__ + ").") from error
        allowed = {MEMORY / name for name in WRITABLE}
        hashes = {str(path.relative_to(args.seat)): hashlib.sha256(read_bytes(path, str(path.relative_to(args.seat)))).hexdigest()
                  for path in args.seat.rglob("*")
                  if path.is_file() and path.relative_to(args.seat) not in allowed}
        l1 = args.seat / MEMORY / WRITABLE[0]
        source = args.seat / MEMORY if args.before else args.backup_dir
        originals = {name: read_bytes(source / name, ("memory/" if args.before else "backup/") + name)
                     for name in WRITABLE[:3]}
        candidate = source / WRITABLE[3]
        if candidate.exists() or candidate.is_symlink() or (before and str(MEMORY / WRITABLE[3]) in before):
            originals[WRITABLE[3]] = read_bytes(candidate, ("memory/" if args.before else "backup/") + WRITABLE[3])
        copy_hashes = {str(MEMORY / name): hashlib.sha256(data).hexdigest() for name, data in originals.items()}
        if args.before:
            if args.before_hashes.exists() or args.before_hashes.is_symlink():
                raise CheckFailure("The baseline already exists; it was not overwritten.")
            if args.backup_dir.exists() or args.backup_dir.is_symlink():
                raise CheckFailure("The backup directory already exists; it was not overwritten.")
            args.backup_dir.mkdir(mode=0o700)
            for name, data in originals.items():
                with (args.backup_dir / name).open("xb") as backup:
                    backup.write(data)
            encoded = json.dumps({**hashes, **copy_hashes}, sort_keys=True)
            with args.before_hashes.open("x", encoding="utf-8") as output:
                output.write(encoded)
            print(encoded)
            return 0
        protected_before = {key: value for key, value in before.items() if Path(key) not in allowed}
        if hashes != protected_before:
            raise CheckFailure("Protected files changed, were added, or were removed.")
        if copy_hashes != {key: value for key, value in before.items() if Path(key) in allowed}:
            raise CheckFailure("Memory backups changed.")
        before_lines = originals[WRITABLE[0]].splitlines(keepends=True)
        after_lines = read_bytes(l1, WRITABLE[0]).splitlines(keepends=True)
        remaining = iter(before_lines)
        if not all(any(line == old for old in remaining) for line in after_lines):
            raise CheckFailure("L1 may only lose whole lines in their original order.")
        removed = len(before_lines) - len(after_lines)
        patterns = _load_secret_patterns()
        current = {}
        for name in WRITABLE[1:]:
            path = args.seat / MEMORY / name
            if name == WRITABLE[3] and not path.exists() and name not in originals:
                continue
            data = read_bytes(path, name)
            current[name] = data
            if name in WRITABLE[1:3]:
                if len(data) > 65536 or (not data.strip() and originals[name].strip()):
                    raise CheckFailure("Size: " + name + " exceeds 65536 bytes or emptied previously nonempty memory.")
                if name == WRITABLE[1] and activity_blocks(data) != activity_blocks(originals[name]):
                    raise CheckFailure("The managed activity block changed.")
            try:
                text = data.decode("utf-8")
                if "\0" in text:
                    raise ValueError("NUL")
            except (UnicodeError, ValueError) as error:
                raise CheckFailure("Unreadable file: " + name + " must be UTF-8 text without NUL bytes.") from error
            if any(pattern.search(text) for pattern in patterns):
                raise CheckFailure(name + " contains a secret pattern.")
        before_indexes = collections.Counter(line for name in WRITABLE[1:3]
                                             for line in originals[name].splitlines(keepends=True) if UWA_INDEX.match(line))
        after_indexes = collections.Counter(line for name in WRITABLE[1:3]
                                            for line in current[name].splitlines(keepends=True) if UWA_INDEX.match(line))
        if before_indexes - after_indexes:
            raise CheckFailure("A UWA index line was removed, merged or reworded.")
        if WRITABLE[3] in originals and candidate_lines(originals[WRITABLE[3]]) - candidate_lines(current[WRITABLE[3]]):
            raise CheckFailure("An existing candidate was removed or changed; keep it pending or processed.")
    except CheckFailure as error:
        print("FAIL: " + str(error), file=sys.stderr)
        return 1
    except Exception as error:
        print("FAIL: unreadable file or invalid checker input (" + type(error).__name__ + ").", file=sys.stderr)
        return 1
    print(f"PASS: memory checked; protected files unchanged; L1 lines removed: {removed}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
