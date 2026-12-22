#!/usr/bin/env python3
"""Back up rule candidates and protect every seat during a distill pass.

  check_distill.py HOME BEFORE_DIR --before
  check_distill.py HOME BEFORE_DIR

Only OldBlue's RULE_CANDIDATES.md may change. The command's combined reflection
check may additionally validate cleanup edits against its independent baselines.
"""

import argparse
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys

CANDIDATES = Path("commanders/oldblue/agentcontext/memory/RULE_CANDIDATES.md")


class CheckFailure(Exception):
    """A reason that does not quote private text."""


def _module(relative, name):
    source = Path(__file__).resolve().parents[2] / relative
    spec = importlib.util.spec_from_file_location(name, source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _cleanup_checker():
    return _module("commander-memory-cleanup/scripts/check_memory.py", "distill_cleanup_checker")


def _load_secret_patterns():
    try:
        patterns = list(_module("systemops-preserve-ai-state/scripts/secret_patterns.py",
                                "distill_secret_patterns").SECRET_PATTERNS)
    except (OSError, ValueError, ImportError, AttributeError) as error:
        raise CheckFailure("Secret patterns are unavailable or invalid.") from error
    if not patterns:
        raise CheckFailure("Secret patterns are empty.")
    return patterns


def read_bytes(path, label):
    try:
        return path.read_bytes()
    except OSError as error:
        raise CheckFailure(f"Unreadable file: {label} ({type(error).__name__}).") from error


def candidate_bytes(home):
    path = home
    for part in CANDIDATES.parts:
        path /= part
        if path.is_symlink():
            raise CheckFailure("The candidates path must not contain symbolic links.")
    if not path.exists():
        return None
    return read_bytes(path, str(CANDIDATES))


def protected(home):
    """Hash only commanders; never follow a link into unrelated home data."""
    root = home / "commanders"
    if root.is_symlink() or not root.is_dir():
        raise CheckFailure("The commanders folder must be an existing real directory.")
    saved = {}

    def inaccessible(error):
        raise CheckFailure(f"Unreadable seat folder ({type(error).__name__}).") from error

    for folder, directories, files in os.walk(root, onerror=inaccessible, followlinks=False):
        parent = Path(folder)
        for name in directories + files:
            path = parent / name
            relative = str(path.relative_to(home))
            if relative == str(CANDIDATES):
                continue
            if path.is_symlink():
                saved[relative] = "symlink:" + os.readlink(path)
            elif path.is_dir():
                saved[relative] = "directory"
            elif path.is_file():
                saved[relative] = hashlib.sha256(read_bytes(path, relative)).hexdigest()
            else:
                raise CheckFailure(f"Unreadable seat file: {relative}.")
    return saved


def checked_cleanup_paths(home, directory):
    """Allow only cleanup edits that pass the command's own original baselines."""
    if directory.resolve().is_relative_to(home):
        raise CheckFailure("Cleanup baselines must be outside the home.")
    if not directory.is_dir() or directory.is_symlink():
        raise CheckFailure("No cleanup baseline folder is available.")
    cleanup = _cleanup_checker()
    allowed = set()
    baselines = sorted(directory.glob("*.json"))
    if not baselines:
        raise CheckFailure("No cleanup baselines are available.")
    for baseline in baselines:
        seat = baseline.stem
        if baseline.is_symlink() or not seat or seat in (".", ".."):
            raise CheckFailure("An independent cleanup baseline is invalid.")
        seat_root = home / "commanders" / seat
        if not seat_root.is_dir() or seat_root.is_symlink():
            raise CheckFailure(f"The cleanup seat is unavailable: {seat}.")
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            status = cleanup.main([str(seat_root), str(baseline), str(directory / (seat + "-backup")), "--home", str(home)])
        if status:
            reason = output.getvalue().strip() or "no reason was returned"
            raise CheckFailure(f"Independent cleanup check failed ({seat}): {reason}")
        allowed.update(str(Path("commanders") / seat / cleanup.MEMORY / name)
                       for name in cleanup.WRITABLE)
    return allowed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("home", type=Path)
    parser.add_argument("before_dir", type=Path)
    parser.add_argument("--before", action="store_true")
    parser.add_argument("--cleanup-baselines", type=Path,
                        help="Command-only combined check: independently validate cleanup edits first.")
    args = parser.parse_args(argv)
    home = args.home.resolve()
    try:
        if args.before_dir.resolve().is_relative_to(home):
            raise CheckFailure("The baseline must be outside the home.")
        if args.before_dir.is_symlink():
            raise CheckFailure("The baseline folder must not be a symbolic link.")
        if args.before and args.cleanup_baselines is not None:
            raise CheckFailure("Cleanup baselines apply only to the combined after-check.")
        hashes_file = args.before_dir / "hashes.json"
        copy = args.before_dir / "RULE_CANDIDATES.md"
        data = candidate_bytes(home)
        now = protected(home)
        if args.before:
            if args.before_dir.exists():
                raise CheckFailure("The baseline already exists; it was not overwritten.")
            args.before_dir.mkdir(mode=0o700)
            if data is not None:
                with copy.open("xb") as output:
                    output.write(data)
            saved = {"protected": now, "candidates": None if data is None else hashlib.sha256(data).hexdigest()}
            with hashes_file.open("x", encoding="utf-8") as output:
                json.dump(saved, output, sort_keys=True)
            print(f"SAVED: candidates backed up; {len(now)} protected seat paths hashed.")
            return 0
        if not hashes_file.is_file():
            raise CheckFailure("No baseline: run the checker with --before first.")
        try:
            before = json.loads(read_bytes(hashes_file, "distill baseline").decode("utf-8"))
            if not isinstance(before["protected"], dict) or "candidates" not in before:
                raise ValueError("Invalid baseline shape")
        except (UnicodeError, ValueError, KeyError, TypeError) as error:
            raise CheckFailure("The distill baseline is invalid.") from error
        excluded = checked_cleanup_paths(home, args.cleanup_baselines) if args.cleanup_baselines else set()
        current = {name: digest for name, digest in now.items() if name not in excluded}
        expected = {name: digest for name, digest in before["protected"].items() if name not in excluded}
        if current != expected:
            changed = sorted(name for name in set(current) | set(expected) if current.get(name) != expected.get(name))
            raise CheckFailure("Protected seat files changed: " + ", ".join(changed[:10]) + ".")
        original = None
        if before["candidates"] is not None:
            original = read_bytes(copy, "candidates backup")
            if hashlib.sha256(original).hexdigest() != before["candidates"]:
                raise CheckFailure("The candidates backup changed.")
            if data is None:
                raise CheckFailure("The existing candidates file was removed.")
        elif copy.exists():
            raise CheckFailure("An unexpected candidates backup was added.")
        patterns = _load_secret_patterns()
        if data is not None:
            try:
                text = data.decode("utf-8")
            except UnicodeError as error:
                raise CheckFailure("Unreadable candidates file: expected UTF-8 text.") from error
            if "\0" in text:
                raise CheckFailure("Unreadable candidates file: NUL bytes are not text.")
            if any(pattern.search(text) for pattern in patterns):
                raise CheckFailure("RULE_CANDIDATES.md contains a secret pattern.")
            if original is not None:
                cleanup = _cleanup_checker()
                if cleanup.candidate_lines(original) - cleanup.candidate_lines(data):
                    raise CheckFailure("An existing candidate or its source lines were removed or rewritten.")
    except CheckFailure as error:
        print(f"FAIL: {error}", file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, KeyError, AttributeError, ImportError) as error:
        print(f"FAIL: distill files or checker dependencies are unreadable or invalid ({type(error).__name__}).",
              file=sys.stderr)
        return 1
    print("PASS: protected seat files unchanged; candidates retained; no secret pattern.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
