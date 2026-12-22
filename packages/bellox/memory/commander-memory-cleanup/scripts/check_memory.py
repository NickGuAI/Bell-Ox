#!/usr/bin/env python3
"""Snapshot memory before cleanup and check the result without changing it."""

import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import stat
import sys

MEMORY = Path("agentcontext/memory")
WRITABLE = ("0-observations.jsonl", "1-working-memory.md", "2-long-term-memory.md", "RULE_CANDIDATES.md")
ACTIVITY_BEGIN = b"<!-- bellox:project-activity:v1 -->"
ACTIVITY_END = b"<!-- /bellox:project-activity:v1 -->"
ACTIVITY_ENTRY = re.compile((r"(?P<visible>- \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z — Project "
                             r"`[A-Za-z0-9][A-Za-z0-9._-]{0,127}`: (?:project created; )?"
                             r"(?:worker result|PM response) delivered to the original thread\.) "
                             r"<!-- activity:[a-f0-9]{64} -->").encode("utf-8"))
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
    """Keep proposal wording and the exact approval tick when a candidate moves."""
    headings = {text.encode("utf-8") for text in
                ("pending", "processed", "待批阅", "已处理", "rule candidates", "hub global rules candidates")}
    retained = []
    for line in data.splitlines():
        if not line.strip():
            continue
        if line.lstrip().startswith(b"#") and line.lstrip().lstrip(b"#").strip().lower() in headings:
            continue
        retained.append(line)
    return collections.Counter(retained)


def activity_block(data):
    """Recognize only the exact native layout; ambiguous text stays ordinary."""
    begin, end = data.find(ACTIVITY_BEGIN), data.find(ACTIVITY_END)
    if begin == end == -1:
        return None
    if data.count(ACTIVITY_BEGIN) != 1 or data.count(ACTIVITY_END) != 1 or end < begin:
        return "damaged"
    body = data[begin + len(ACTIVITY_BEGIN):end]
    heading = b"\n## Project activity (managed by BellOx)\n"
    finish = end + len(ACTIVITY_END)
    if ((begin and data[begin - 1:begin] != b"\n")
            or (finish < len(data) and data[finish:finish + 1] != b"\n")
            or not body.startswith(heading) or not body.endswith(b"\n")):
        return "damaged"
    entries = body[len(heading):-1].split(b"\n")
    if not entries or any(not ACTIVITY_ENTRY.fullmatch(line) for line in entries):
        return "damaged"
    return begin, finish, body


def retirement_record(home, seat, block):
    """The native controller's fixed local record is the only removal proof."""
    if home is None or seat is None:
        raise CheckFailure("The retired activity block disappeared without --home and a native retirement record.")
    home, seat = home.absolute(), seat.absolute()
    if (not re.fullmatch(r"oldblue|pm-[a-f0-9]{64}", seat.name)
            or seat != home / "commanders" / seat.name):
        raise CheckFailure("The retired activity block needs the matching native seat and home.")
    record = home / "native" / "retired-activity" / (seat.name + ".md")
    current = Path(record.anchor)
    try:
        for index, part in enumerate(record.parts[1:]):
            current /= part
            mode = current.lstat().st_mode
            last = index == len(record.parts) - 2
            if stat.S_ISLNK(mode) or (not last and not stat.S_ISDIR(mode)) or (last and not stat.S_ISREG(mode)):
                raise CheckFailure("The native retirement record must be a regular file without symbolic links in its path.")
    except OSError as error:
        raise CheckFailure("The native retirement record is unavailable (" + type(error).__name__ + ").") from error
    if read_bytes(record, "native retirement record") != block:
        raise CheckFailure("The native retirement record does not match the baseline activity block exactly.")


def check_activity(before, after, home=None, seat=None):
    original = activity_block(before)
    if original is None or original == "damaged":
        return  # Pre-existing damaged markers are ordinary memory text.
    current = activity_block(after)
    if current == "damaged":
        raise CheckFailure("The retired activity block was partially changed.")
    start, end, body = original
    if current is None:
        retirement_record(home, seat, before[start:end])
        if after != before[:start] + before[end:]:
            raise CheckFailure("The retired activity block disappeared with changed surrounding L2 text.")
        return
    current_body = current[2]
    if current_body == body:
        return
    # Old delivery writers can append native entries while reflection is running.
    if current_body.startswith(body) and body.endswith(b"\n"):
        additions = current_body[len(body):].splitlines(keepends=True)
        if additions and all(line.endswith(b"\n") and ACTIVITY_ENTRY.fullmatch(line.rstrip(b"\r\n")) for line in additions):
            return
    raise CheckFailure("The retired activity block changed instead of retaining or appending its entries.")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("seat", type=Path)
    parser.add_argument("before_hashes", type=Path)
    parser.add_argument("backup_dir", type=Path)
    parser.add_argument("--home", type=Path)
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
            if activity_block(originals[WRITABLE[1]]) == "damaged":
                print("NOTE: retired activity block: damaged; treat as ordinary text.", file=sys.stderr)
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
                ceiling = max(65536, len(originals[name]))
                emptied = not data.strip() and originals[name].strip()
                if name == WRITABLE[1] and emptied:
                    block = activity_block(originals[name])
                    if isinstance(block, tuple) and not (originals[name][:block[0]] + originals[name][block[1]:]).strip():
                        emptied = False  # Removing the sole retired block may leave L2 empty.
                if len(data) > ceiling or emptied:
                    raise CheckFailure("Size: " + name + " exceeds its baseline-aware ceiling or emptied previously nonempty memory.")
                if name == WRITABLE[1]:
                    check_activity(originals[name], data, args.home, args.seat)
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
