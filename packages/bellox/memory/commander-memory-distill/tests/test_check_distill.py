import contextlib
import importlib.util
import io
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/check_distill.py"
SPEC = importlib.util.spec_from_file_location("check_distill", SCRIPT)
checker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(checker)


class CheckDistillTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.home = self.root / "home"
        self.before = self.root / "before"
        self.candidates = self.home / checker.CANDIDATES
        self.rule = "- **Check sources.** Verify original evidence before acting."
        self.original_candidates = (
            "# Rule candidates\n\n## 待批阅\n"
            "- [ ] Verify original evidence before acting.\n"
            "  Condition: before acting; limit: use original evidence.\n"
            "  Source: project-a, 2-long-term-memory.md\n"
            f"  Original line: {self.rule}\n"
        )
        self.contents = {
            "native/docs-watch.json": b'{"cursor":1}\n',
            "native/docs-watch.log": b"previous pass\n",
            "backup/queue.json": b"[]\n",
        }
        for seat in ("oldblue", "project-a", "project-b"):
            prefix = f"commanders/{seat}/"
            self.contents[prefix + "COMMANDER.md"] = b"# Fixture seat\n"
            self.contents[prefix + "agentcontext/memory/0-observations.jsonl"] = b'{"text":"evidence"}\n'
            self.contents[prefix + "agentcontext/memory/1-working-memory.md"] = b"# Project rules\n"
            self.contents[prefix + "agentcontext/memory/2-long-term-memory.md"] = ("# General rules\n" + self.rule + "\n").encode()
        self.contents[str(checker.CANDIDATES)] = self.original_candidates.encode()
        for name, data in self.contents.items():
            path = self.home / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        self.assertEqual(self.run_checker("--before")[0], 0)

    def run_checker(self, *args, before=None):
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            status = checker.main([str(self.home), str(before or self.before), *map(str, args)])
        return status, output.getvalue()

    def cleanup_baselines(self):
        directory = self.root / "cleanup-baselines"
        directory.mkdir()
        cleanup = checker._cleanup_checker()
        for seat in ("oldblue", "project-a", "project-b"):
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                status = cleanup.main([str(self.home / "commanders" / seat),
                                       str(directory / (seat + ".json")),
                                       str(directory / (seat + "-backup")), "--before"])
            self.assertEqual(status, 0)
        return directory

    def test_baseline_backs_up_candidates_and_after_check_writes_nothing(self):
        self.assertEqual((self.before / "RULE_CANDIDATES.md").read_bytes(), self.original_candidates.encode())
        saved = json.loads((self.before / "hashes.json").read_text())
        self.assertTrue(all(name.startswith("commanders/") for name in saved["protected"]))
        self.assertNotIn(str(checker.CANDIDATES), saved["protected"])
        self.assertEqual(self.run_checker()[0], 0)
        self.assertEqual({str(path.relative_to(self.home)): path.read_bytes()
                          for path in self.home.rglob("*") if path.is_file()}, self.contents)

    def test_repeat_appended_once_as_candidate_without_removing_seat_lines_passes(self):
        addition = ("- [ ] Keep exact limits.\n"
                    "  Sources: project-a and project-b, 2-long-term-memory.md\n"
                    "  Original lines: keep exact limits.\n")
        self.candidates.write_text(self.original_candidates + addition)
        status, output = self.run_checker()
        self.assertEqual(status, 0, output)
        for name, original in self.contents.items():
            if name.startswith("commanders/") and name != str(checker.CANDIDATES):
                self.assertEqual((self.home / name).read_bytes(), original)

    def test_only_oldblue_candidates_may_change(self):
        for name in ("commanders/project-a/COMMANDER.md",
                     "commanders/project-a/agentcontext/memory/0-observations.jsonl",
                     "commanders/project-a/agentcontext/memory/1-working-memory.md",
                     "commanders/project-b/agentcontext/memory/2-long-term-memory.md"):
            with self.subTest(name=name):
                path = self.home / name
                path.write_bytes(b"changed\n")
                status, output = self.run_checker()
                self.assertEqual(status, 1)
                self.assertIn("Protected seat files changed", output)
                self.assertIn(name, output)
                path.write_bytes(self.contents[name])
        other = self.home / "commanders/project-a/agentcontext/memory/RULE_CANDIDATES.md"
        other.write_text("# Other seat's candidates\n")
        self.assertEqual(self.run_checker()[0], 1)

    def test_native_records_logs_and_backup_queues_can_change(self):
        for name in ("native/docs-watch.json", "native/docs-watch.log", "backup/queue.json"):
            (self.home / name).write_bytes(b"changed concurrently\n")
        (self.home / "native/new-receipt.json").write_text("{}")
        self.assertEqual(self.run_checker()[0], 0)

    def test_new_and_removed_seat_paths_are_protected(self):
        extra = self.home / "commanders/project-a/extra.md"
        extra.write_text("unexpected")
        self.assertEqual(self.run_checker()[0], 1)
        extra.unlink()
        removed = self.home / "commanders/project-a/COMMANDER.md"
        removed.unlink()
        self.assertEqual(self.run_checker()[0], 1)

    def test_missing_candidates_may_be_created(self):
        self.candidates.unlink()
        fresh = self.root / "without-candidates"
        self.assertEqual(self.run_checker("--before", before=fresh)[0], 0)
        self.assertFalse((fresh / "RULE_CANDIDATES.md").exists())
        self.candidates.write_text(self.original_candidates)
        self.assertEqual(self.run_checker(before=fresh)[0], 0)

    def test_existing_candidates_cannot_be_removed_or_emptied(self):
        self.candidates.write_text("")
        status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("existing candidate", output)
        self.candidates.unlink()
        status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("candidates file was removed", output)

    def test_candidate_can_move_sections_without_losing_wording_sources_or_tick_state(self):
        self.candidates.write_text(self.original_candidates.replace("## 待批阅", "## 已处理"))
        self.assertEqual(self.run_checker()[0], 0)
        self.candidates.write_text(self.candidates.read_text().replace("use original evidence", "use any evidence"))
        self.assertEqual(self.run_checker()[0], 1)

    def test_candidate_tick_state_cannot_change(self):
        self.candidates.write_text(self.original_candidates.replace("- [ ]", "- [x]"))
        self.assertEqual(self.run_checker()[0], 1)
        fresh = self.root / "ticked-candidates"
        self.assertEqual(self.run_checker("--before", before=fresh)[0], 0)
        self.candidates.write_text(self.original_candidates)
        self.assertEqual(self.run_checker(before=fresh)[0], 1)

    def test_candidate_source_line_and_duplicate_count_cannot_be_lost(self):
        self.candidates.write_text(self.original_candidates + "  Source: project-a, 2-long-term-memory.md\n")
        fresh = self.root / "duplicate-source"
        self.assertEqual(self.run_checker("--before", before=fresh)[0], 0)
        self.candidates.write_text(self.original_candidates)
        self.assertEqual(self.run_checker(before=fresh)[0], 1)
        self.candidates.write_text(self.original_candidates.replace("  Original line: " + self.rule + "\n", ""))
        self.assertEqual(self.run_checker()[0], 1)

    def test_missing_baseline_has_specific_reason(self):
        status, output = self.run_checker(before=self.root / "not-created")
        self.assertEqual(status, 1)
        self.assertIn("No baseline", output)

    def test_existing_baseline_is_not_overwritten(self):
        original = (self.before / "hashes.json").read_bytes()
        status, output = self.run_checker("--before")
        self.assertEqual(status, 1)
        self.assertIn("already exists", output)
        self.assertEqual((self.before / "hashes.json").read_bytes(), original)

    def test_baseline_must_be_outside_home(self):
        inside = self.home / "native/distill-before"
        status, output = self.run_checker("--before", before=inside)
        self.assertEqual(status, 1)
        self.assertIn("outside the home", output)
        self.assertFalse(inside.exists())

    def test_changed_and_missing_backup_have_specific_reasons(self):
        backup = self.before / "RULE_CANDIDATES.md"
        backup.write_text("changed")
        status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("candidates backup changed", output)
        backup.unlink()
        status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("Unreadable file: candidates backup", output)

    def test_non_utf8_and_nul_candidates_are_refused(self):
        for data in (b"\xff\xfe", b"candidate\0line"):
            with self.subTest(data=data):
                self.candidates.write_bytes(data)
                status, output = self.run_checker()
                self.assertEqual(status, 1)
                self.assertIn("Unreadable candidates file", output)

    def test_secret_pattern_fails_without_echoing_text(self):
        secret = "fixture-secret-value"
        self.candidates.write_text(self.original_candidates + secret + "\n")
        with mock.patch.object(checker, "_load_secret_patterns", return_value=[re.compile(secret)]):
            status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("secret pattern", output)
        self.assertNotIn(secret, output)

    def test_missing_secret_patterns_fail_closed(self):
        with mock.patch.object(checker, "_load_secret_patterns", side_effect=checker.CheckFailure("Secret patterns are unavailable.")):
            status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("Secret patterns", output)

    def test_credentials_outside_commanders_are_never_read(self):
        credential = self.home / "credentials.key"
        credential.write_bytes(b"private fixture")
        read = Path.read_bytes

        def guarded_read(path):
            self.assertNotEqual(path, credential)
            return read(path)

        fresh = self.root / "without-credential-reads"
        with mock.patch.object(Path, "read_bytes", guarded_read):
            self.assertEqual(self.run_checker("--before", before=fresh)[0], 0)
            self.assertEqual(self.run_checker(before=fresh)[0], 0)

    def test_protected_symlink_target_is_not_read_but_link_change_fails(self):
        outside = self.root / "outside"
        outside.write_bytes(b"private fixture")
        link = self.home / "commanders/project-a/external"
        link.symlink_to(outside)
        read = Path.read_bytes

        def guarded_read(path):
            self.assertNotEqual(path.resolve(), outside)
            return read(path)

        fresh = self.root / "without-link-reads"
        with mock.patch.object(Path, "read_bytes", guarded_read):
            self.assertEqual(self.run_checker("--before", before=fresh)[0], 0)
            self.assertEqual(self.run_checker(before=fresh)[0], 0)
            link.unlink()
            link.symlink_to(self.root / "different")
            self.assertEqual(self.run_checker(before=fresh)[0], 1)

    def test_candidate_symlink_is_refused_without_reading_target(self):
        outside = self.root / "outside"
        outside.write_bytes(b"private fixture")
        self.candidates.unlink()
        self.candidates.symlink_to(outside)
        with mock.patch.object(Path, "read_bytes", side_effect=AssertionError("No reads expected")):
            status, output = self.run_checker("--before", before=self.root / "linked-candidates")
        self.assertEqual(status, 1)
        self.assertIn("symbolic links", output)

    def test_combined_check_permits_only_independently_checked_cleanup_edits(self):
        directory = self.cleanup_baselines()
        memory = self.home / "commanders/project-a/agentcontext/memory/1-working-memory.md"
        memory.write_text("# Compressed rules\n")
        self.assertEqual(self.run_checker()[0], 1)
        status, output = self.run_checker("--cleanup-baselines", directory)
        self.assertEqual(status, 0, output)
        (self.home / "commanders/project-a/COMMANDER.md").write_text("changed role\n")
        status, output = self.run_checker("--cleanup-baselines", directory)
        self.assertEqual(status, 1)
        self.assertIn("Independent cleanup check failed (project-a)", output)

    def test_combined_check_cannot_skip_invalid_or_missing_cleanup_baseline(self):
        status, output = self.run_checker("--cleanup-baselines", self.root / "missing")
        self.assertEqual(status, 1)
        self.assertIn("No cleanup baseline", output)
        directory = self.cleanup_baselines()
        (directory / "project-a.json").unlink()
        (self.home / "commanders/project-a/agentcontext/memory/1-working-memory.md").write_text("# Changed\n")
        status, output = self.run_checker("--cleanup-baselines", directory)
        self.assertEqual(status, 1)
        self.assertIn("Protected seat files changed", output)

    def test_combined_check_rejects_cleanup_memory_that_fails_checker(self):
        directory = self.cleanup_baselines()
        (self.home / "commanders/project-a/agentcontext/memory/0-observations.jsonl").write_text("replacement\n")
        status, output = self.run_checker("--cleanup-baselines", directory)
        self.assertEqual(status, 1)
        self.assertIn("Independent cleanup check failed (project-a)", output)


if __name__ == "__main__":
    unittest.main()
