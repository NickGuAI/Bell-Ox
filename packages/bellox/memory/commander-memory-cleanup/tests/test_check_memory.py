import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/check_memory.py"
SPEC = importlib.util.spec_from_file_location("check_memory", SCRIPT)
checker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(checker)


class CheckMemoryTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.home = self.root / "home"
        self.seat = self.home / "commanders/oldblue"
        self.memory = self.seat / "agentcontext/memory"
        self.memory.mkdir(parents=True)
        self.contents = {
            "COMMANDER.md": b"# Fixture seat\n",
            "agentcontext/memory/0-observations.jsonl": b'{"text":"first"}\n{"text":"second"}\n{"text":"third"}\n',
            "agentcontext/memory/1-working-memory.md": b"# Current work\r\n",
            "agentcontext/memory/2-long-term-memory.md": b"# Durable lesson",
            "notes/1-working-memory.md": b"Protected source\n",
        }
        for name, content in self.contents.items():
            (self.seat / name).parent.mkdir(parents=True, exist_ok=True)
            (self.seat / name).write_bytes(content)
        owner = self.root / "skills/systemops-preserve-ai-state/scripts/secret_patterns.py"
        owner.parent.mkdir(parents=True)
        owner.write_text('import re\nSECRET_PATTERNS = [re.compile("FAKE_SECRET")]\n')
        self.owner = owner
        self.script = self.root / "skills/commander-memory-cleanup/scripts/check_memory.py"
        status, output = self.take_baseline("before")
        self.assertEqual(status, 0)
        self.assertEqual(set(json.loads(output)), set(self.contents))
        self.assertEqual(self.baseline.read_text(), output.strip())
        for name in checker.WRITABLE[:3]:
            self.assertEqual((self.backup / name).read_bytes(), self.contents[f"agentcontext/memory/{name}"])

    def take_baseline(self, label):
        self.baseline = self.root / (label + ".json")
        self.backup = self.root / (label + "-backup")
        return self.run_checker("--before")

    def run_checker(self, *args, baseline=None, backup=None, home=None):
        output = io.StringIO()
        with mock.patch.object(checker, "__file__", str(self.script)), \
                mock.patch.object(Path, "home", return_value=self.root), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            status = checker.main([str(self.seat), str(baseline or self.baseline),
                                   str(backup or self.backup), *map(str, args),
                                   *(["--home", str(home)] if home is not None else [])])
        return status, output.getvalue()

    def write_retirement_record(self, block):
        record = self.home / "native/retired-activity" / (self.seat.name + ".md")
        record.parent.mkdir(parents=True, exist_ok=True)
        record.write_bytes(block)
        return record

    def test_pass_and_no_memory_writes(self):
        status, output = self.run_checker()
        self.assertEqual(status, 0)
        self.assertIn("PASS", output)
        self.assertEqual({str(path.relative_to(self.seat)): path.read_bytes()
                          for path in self.seat.rglob("*") if path.is_file()}, self.contents)

    def test_empty_oversize_and_secret_in_each_memory_file(self):
        for name in ("1-working-memory.md", "2-long-term-memory.md"):
            for content in (b"", b" \n", b"x" * 65537, b"FAKE_SECRET"):
                with self.subTest(name=name, content_size=len(content)):
                    path = self.memory / name
                    original = path.read_bytes()
                    path.write_bytes(content)
                    status, output = self.run_checker()
                    self.assertEqual(status, 1)
                    self.assertNotIn("FAKE_SECRET", output)
                    path.write_bytes(original)

    def test_previously_empty_memory_can_stay_empty(self):
        for name in checker.WRITABLE[1:3]:
            (self.memory / name).write_bytes(b"")
        self.assertEqual(self.take_baseline("empty-tiers")[0], 0)
        self.assertEqual(self.run_checker()[0], 0)

    def test_existing_oversize_memory_may_stay_or_shrink_but_not_grow(self):
        for name in checker.WRITABLE[1:3]:
            with self.subTest(name=name):
                path = self.memory / name
                original = b"# Preserved detail\n" + b"x" * 70000
                path.write_bytes(original)
                self.assertEqual(self.take_baseline("oversize-" + name)[0], 0)
                self.assertEqual(self.run_checker()[0], 0)
                path.write_bytes(original[:-1])
                self.assertEqual(self.run_checker()[0], 0)
                path.write_bytes(original + b"x")
                status, output = self.run_checker()
                self.assertEqual(status, 1)
                self.assertIn("Size:", output)
                path.write_bytes(original)

    def test_size_limit_is_in_bytes_and_inclusive(self):
        path = self.memory / "1-working-memory.md"
        path.write_bytes(b"x" * 65536)
        self.assertEqual(self.run_checker()[0], 0)
        path.write_text("é" * 32769, encoding="utf-8")
        self.assertEqual(self.run_checker()[0], 1)

    def test_changed_protected_files_fail(self):
        for name in ("COMMANDER.md", "notes/1-working-memory.md"):
            with self.subTest(name=name):
                path = self.seat / name
                path.write_bytes(b"changed\n")
                self.assertEqual(self.run_checker()[0], 1)
                path.write_bytes(self.contents[name])

    def test_added_and_deleted_protected_files_fail(self):
        added = self.seat / "RULE_CANDIDATES.md"
        added.write_bytes(b"Outside the allowed memory directory\n")
        self.assertEqual(self.run_checker()[0], 1)
        added.unlink()
        (self.seat / "notes/1-working-memory.md").unlink()
        self.assertEqual(self.run_checker()[0], 1)

    def test_l1_whole_line_removals_are_allowed_and_counted(self):
        path = self.memory / "0-observations.jsonl"
        first, second, third = path.read_bytes().splitlines(keepends=True)
        for content, removed in ((b"", 3), (first + third, 1), (first + second + third, 0)):
            with self.subTest(content=content):
                path.write_bytes(content)
                status, output = self.run_checker()
                self.assertEqual(status, 0)
                self.assertIn(f"L1 lines removed: {removed}", output)

    def test_edited_l1_line_fails(self):
        path = self.memory / "0-observations.jsonl"
        path.write_bytes(path.read_bytes().replace(b"second", b"edited"))
        self.assertEqual(self.run_checker()[0], 1)

    def test_added_l1_line_fails(self):
        path = self.memory / "0-observations.jsonl"
        path.write_bytes(path.read_bytes() + b'{"text":"added"}\n')
        self.assertEqual(self.run_checker()[0], 1)

    def test_l1_reorder_duplicate_and_changed_line_ending_fail(self):
        path = self.memory / "0-observations.jsonl"
        first, second, third = path.read_bytes().splitlines(keepends=True)
        for content in (second + first, first + first, first.rstrip(b"\n"), first.replace(b"\n", b"\r\n")):
            with self.subTest(content=content):
                path.write_bytes(content)
                self.assertEqual(self.run_checker()[0], 1)

    def test_all_backups_must_exist_and_stay_unchanged(self):
        for name in checker.WRITABLE[:3]:
            with self.subTest(name=name):
                path = self.backup / name
                original = path.read_bytes()
                path.write_bytes(b"altered backup\n")
                self.assertEqual(self.run_checker()[0], 1)
                path.unlink()
                self.assertEqual(self.run_checker()[0], 1)
                path.write_bytes(original)

    def test_saved_copies_can_restore_all_three_memory_files(self):
        for name in checker.WRITABLE[:3]:
            (self.memory / name).write_bytes(b"changed\n")
        for name in checker.WRITABLE[:3]:
            (self.memory / name).write_bytes((self.backup / name).read_bytes())
        self.test_pass_and_no_memory_writes()

    def test_hashes_and_backup_directory_must_be_outside_seat(self):
        for baseline, backup in ((self.seat / "before.json", self.root / "fresh-backup"),
                                 (self.root / "fresh.json", self.seat / "backup")):
            with self.subTest(baseline=baseline, backup=backup):
                self.assertEqual(self.run_checker("--before", baseline=baseline, backup=backup)[0], 1)
                self.assertFalse(baseline.exists())
                self.assertFalse(backup.exists())

    def test_prior_hashes_and_backups_are_never_overwritten(self):
        original_hashes = self.baseline.read_bytes()
        originals = {path.name: path.read_bytes() for path in self.backup.iterdir()}
        fresh_hashes, fresh_backup = self.root / "fresh.json", self.root / "fresh-backup"
        self.assertEqual(self.run_checker("--before", backup=fresh_backup)[0], 1)
        self.assertFalse(fresh_backup.exists())
        self.assertEqual(self.run_checker("--before", baseline=fresh_hashes)[0], 1)
        self.assertFalse(fresh_hashes.exists())
        self.assertEqual(self.baseline.read_bytes(), original_hashes)
        self.assertEqual({path.name: path.read_bytes() for path in self.backup.iterdir()}, originals)

    def test_backup_path_file_and_hashes_copy_collisions_preserve_files(self):
        collision = self.root / "collision"
        collision.write_bytes(b"Keep this file\n")
        self.assertEqual(self.run_checker("--before", baseline=self.root / "fresh.json", backup=collision)[0], 1)
        self.assertEqual(collision.read_bytes(), b"Keep this file\n")
        backup = self.root / "fresh-backup"
        hashes = backup / "1-working-memory.md"
        self.assertEqual(self.run_checker("--before", baseline=hashes, backup=backup)[0], 1)
        self.assertEqual(hashes.read_bytes(), self.contents["agentcontext/memory/1-working-memory.md"])

    def test_candidates_are_backed_up_and_survive_moving_to_processed(self):
        path = self.memory / "RULE_CANDIDATES.md"
        original = "# Rule candidates\n## 待批阅\n- [ ] Preserve exact limits.\n  Source: project-a L2 line 2.\n- [x] Approved\n  Keep the second pending proposal.\n".encode("utf-8")
        path.write_bytes(original)
        self.assertEqual(self.run_checker()[0], 0)
        self.assertEqual(self.take_baseline("with-candidates")[0], 0)
        self.assertEqual((self.backup / path.name).read_bytes(), original)
        path.write_bytes(original.replace("## 待批阅".encode("utf-8"), b"## Processed"))
        self.assertEqual(self.run_checker()[0], 0)
        for content in (b"", b"# Revised proposal\n", original.replace(b"exact limits", b"general advice"),
                        original.replace(b"  Keep the second pending proposal.\n", b"")):
            with self.subTest(content=content):
                path.write_bytes(content)
                status, output = self.run_checker()
                self.assertEqual(status, 1)
                self.assertIn("existing candidate", output)
        path.unlink()
        status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("Unreadable file: RULE_CANDIDATES.md", output)

    def test_existing_candidate_tick_states_cannot_change(self):
        path = self.memory / "RULE_CANDIDATES.md"
        for index, original_tick in enumerate((b" ", b"x", b"X")):
            original = b"# Rule candidates\n## Pending\n- [" + original_tick + b"] Keep this proposal.\n"
            path.write_bytes(original)
            self.assertEqual(self.take_baseline("tick-" + str(index))[0], 0)
            self.assertEqual(self.run_checker()[0], 0)
            for changed_tick in (b" ", b"x", b"X"):
                if changed_tick == original_tick:
                    continue
                with self.subTest(original_tick=original_tick, changed_tick=changed_tick):
                    path.write_bytes(original.replace(b"[" + original_tick + b"]", b"[" + changed_tick + b"]"))
                    status, output = self.run_checker()
                    self.assertEqual(status, 1)
                    self.assertIn("existing candidate", output)

    def test_candidate_wording_in_headings_cannot_disappear(self):
        path = self.memory / "RULE_CANDIDATES.md"
        original = b"# Rule candidates\n## Pending\n### Keep every boundary intact\n- [ ] Approval\n  Source: fixture seat L3.\n"
        path.write_bytes(original)
        self.assertEqual(self.take_baseline("candidate-heading")[0], 0)
        path.write_bytes(original.replace(b"### Keep every boundary intact\n", b""))
        status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("existing candidate", output)

    def test_candidate_backup_changes_and_missing_copy_fail(self):
        path = self.memory / "RULE_CANDIDATES.md"
        path.write_bytes(b"## Pending\n- [ ] Keep this proposal.\n")
        self.assertEqual(self.take_baseline("candidate-copy")[0], 0)
        copy = self.backup / path.name
        copy.write_bytes(b"replaced")
        self.assertIn("Memory backups changed", self.run_checker()[1])
        copy.unlink()
        self.assertIn("Unreadable file: backup/RULE_CANDIDATES.md", self.run_checker()[1])

    def test_every_uwa_index_line_survives_byte_for_byte_with_duplicate_counts(self):
        working, long_term = (self.memory / name for name in checker.WRITABLE[1:3])
        first = b"- UWA #12 | Fixture steps | covers: exact limits\r\n"
        second = b"- UWA #34 | Fixture method | covers: boundary conditions\n"
        working.write_bytes(b"# Current rules\n" + first + first)
        long_term.write_bytes(b"# General rules\n" + second)
        self.assertEqual(self.take_baseline("indexes")[0], 0)
        self.assertEqual(self.run_checker()[0], 0)
        original = working.read_bytes()
        for changed in (original.replace(first, b"", 1), original.replace(b"exact limits", b"limits"),
                        original.replace(b"\r\n", b"\n")):
            working.write_bytes(changed)
            status, output = self.run_checker()
            self.assertEqual(status, 1)
            self.assertIn("UWA index line", output)
        working.write_bytes(original)
        long_term.write_bytes(b"# General rules\n")
        self.assertIn("UWA index line", self.run_checker()[1])
        # Tier changes may retain a line; losing either of two copies may not.
        working.write_bytes(original + second)
        self.assertEqual(self.run_checker()[0], 0)

    @staticmethod
    def activity_entry(key):
        return ("- 2026-01-01T00:00:00.000Z — Project `fixture`: PM response delivered to the original thread. "
                "<!-- activity:" + key * 64 + " -->\n").encode("utf-8")

    def test_retired_activity_block_may_stay_or_receive_native_entries(self):
        path = self.memory / "1-working-memory.md"
        entry = self.activity_entry("a")
        block = (checker.ACTIVITY_BEGIN + b"\n## Project activity (managed by BellOx)\n"
                 + entry + checker.ACTIVITY_END)
        original = b"# Current rules\n" + block + b"\n"
        path.write_bytes(original)
        self.assertEqual(self.take_baseline("activity")[0], 0)
        for changed in (original, b"# Revised rules outside the block\n" + block + b"\n",
                        original.replace(checker.ACTIVITY_END, self.activity_entry("b") + checker.ACTIVITY_END)):
            with self.subTest(change_size=len(changed)):
                path.write_bytes(changed)
                self.assertEqual(self.run_checker()[0], 0)
        partial_changes = (
            original.replace(block, b""),
            original.replace(entry, entry.replace(b"response", b"answer")),
            original.replace(checker.ACTIVITY_END, b""),
            original + block,
            original.replace(checker.ACTIVITY_BEGIN, b"").replace(checker.ACTIVITY_END, b""),
            b"# Current rules\n" + entry,
            b"# Current rules\n  " + entry,
            b"# Current rules\n  ## Project activity (managed by BellOx)\n",
            b"# Current rules\n## Project activity\n  (managed by BellOx)\n",
            b"# Current rules\n" + entry.replace(b" ", b"\n  "),
            b"# Current rules\n" + b"a" * 64 + b"\n",
            b"# Current rules\n" + entry.replace(b"PM response", b"Reworded response"),
            b"# Current rules\n" + entry.rsplit(b" <!-- activity:", 1)[0] + b"\n",
            original.replace(checker.ACTIVITY_END, b"- An arbitrary note.\n" + checker.ACTIVITY_END),
            original.replace(entry, self.activity_entry("b") + entry),
            original.replace(checker.ACTIVITY_END, self.activity_entry("b").rstrip(b"\n") + checker.ACTIVITY_END),
        )
        for changed in partial_changes:
            with self.subTest(change_size=len(changed)):
                path.write_bytes(changed)
                status, output = self.run_checker()
                self.assertEqual(status, 1)
                self.assertIn("retired activity block", output)

    def test_native_retirement_of_the_only_block_may_leave_l2_empty(self):
        block = (checker.ACTIVITY_BEGIN + b"\n## Project activity (managed by BellOx)\n"
                 + self.activity_entry("a") + checker.ACTIVITY_END)
        working = self.memory / "1-working-memory.md"
        working.write_bytes(block)
        self.assertEqual(self.take_baseline("only-retired-block")[0], 0)
        working.write_bytes(b"")
        self.assertEqual(self.run_checker(home=self.home)[0], 1)
        self.write_retirement_record(block)
        self.assertEqual(self.run_checker(home=self.home)[0], 0)
        working.write_bytes(b" \n")
        self.assertEqual(self.run_checker(home=self.home)[0], 1)
        working.write_bytes(b"# A rule must survive\n" + block + b"\n")
        self.assertEqual(self.take_baseline("rule-and-retired-block")[0], 0)
        working.write_bytes(b"")
        self.assertIn("Size:", self.run_checker()[1])
        working.write_bytes(b"# A rule must survive\n" + block + b"\n")
        long_term = self.memory / "2-long-term-memory.md"
        long_term.write_bytes(block)
        self.assertEqual(self.take_baseline("l3-block-has-no-exception")[0], 0)
        long_term.write_bytes(b"")
        self.assertIn("Size:", self.run_checker()[1])

    def test_native_retirement_preserves_exact_surrounding_l2_bytes(self):
        path = self.memory / "1-working-memory.md"
        entry = self.activity_entry("a")
        outside = b"# Current rules\n" + entry
        block = checker.ACTIVITY_BEGIN + b"\n## Project activity (managed by BellOx)\n" + entry + checker.ACTIVITY_END
        path.write_bytes(outside + block + b"\n")
        self.assertEqual(self.take_baseline("activity-duplicate-outside")[0], 0)
        self.write_retirement_record(block)
        path.write_bytes(outside + b"\n")
        self.assertEqual(self.run_checker(home=self.home)[0], 0)
        path.write_bytes(outside)
        self.assertEqual(self.run_checker(home=self.home)[0], 1)
        path.write_bytes(outside + entry)
        self.assertEqual(self.run_checker(home=self.home)[0], 1)

    def test_retirement_requires_the_exact_fixed_local_record(self):
        path = self.memory / "1-working-memory.md"
        block = (checker.ACTIVITY_BEGIN + b"\n## Project activity (managed by BellOx)\n"
                 + self.activity_entry("a") + checker.ACTIVITY_END)
        original = b"# Rules\n" + block + b"\n"
        path.write_bytes(original)
        self.assertEqual(self.take_baseline("retirement-record")[0], 0)
        path.write_bytes(original.replace(block, b""))
        self.assertEqual(self.run_checker(home=self.home)[0], 1)
        (self.root / "retired-copy.md").write_bytes(block)
        self.assertEqual(self.run_checker(home=self.home)[0], 1)
        record = self.write_retirement_record(block + b"\n")
        self.assertEqual(self.run_checker(home=self.home)[0], 1)
        record.write_bytes(block.replace(b"PM response", b"worker result"))
        self.assertEqual(self.run_checker(home=self.home)[0], 1)
        record.write_bytes(block)
        self.assertEqual(self.run_checker()[0], 1)
        self.assertEqual(self.run_checker(home=self.root)[0], 1)
        self.assertEqual(self.run_checker(home=self.home)[0], 0)

    def test_retirement_record_and_ancestors_cannot_be_links(self):
        path = self.memory / "1-working-memory.md"
        block = (checker.ACTIVITY_BEGIN + b"\n## Project activity (managed by BellOx)\n"
                 + self.activity_entry("a") + checker.ACTIVITY_END)
        path.write_bytes(block)
        self.assertEqual(self.take_baseline("linked-retirement-record")[0], 0)
        path.write_bytes(b"")
        record = self.write_retirement_record(block)
        target = self.root / "record-target.md"
        target.write_bytes(block)
        record.unlink()
        record.symlink_to(target)
        self.assertEqual(self.run_checker(home=self.home)[0], 1)
        record.unlink()
        record.mkdir()
        self.assertEqual(self.run_checker(home=self.home)[0], 1)
        record.rmdir()
        record.write_bytes(block)
        native = self.home / "native"
        actual = self.home / "native-real"
        native.rename(actual)
        native.symlink_to(actual, target_is_directory=True)
        self.assertEqual(self.run_checker(home=self.home)[0], 1)

    def test_retirement_record_is_scoped_to_native_role_ids(self):
        block = (checker.ACTIVITY_BEGIN + b"\n## Project activity (managed by BellOx)\n"
                 + self.activity_entry("a") + checker.ACTIVITY_END)
        for index, (name, expected) in enumerate((("pm-" + "a" * 64, 0),
                                                 ("pm-" + "A" * 64, 1), ("project-a", 1))):
            destination = self.home / "commanders" / name
            self.seat.rename(destination)
            self.seat = destination
            self.memory = self.seat / "agentcontext/memory"
            working = self.memory / "1-working-memory.md"
            working.write_bytes(block)
            self.assertEqual(self.take_baseline("native-role-" + str(index))[0], 0)
            self.write_retirement_record(block)
            working.write_bytes(b"")
            self.assertEqual(self.run_checker(home=self.home)[0], expected)

    def test_damaged_activity_markers_are_reported_before_and_treated_as_ordinary_text(self):
        path = self.memory / "1-working-memory.md"
        damaged = (checker.ACTIVITY_BEGIN, checker.ACTIVITY_END,
                   checker.ACTIVITY_BEGIN + checker.ACTIVITY_BEGIN + checker.ACTIVITY_END,
                   checker.ACTIVITY_END + checker.ACTIVITY_BEGIN,
                   checker.ACTIVITY_BEGIN + b"\nHand-edited knowledge.\n" + checker.ACTIVITY_END)
        for index, markers in enumerate(damaged):
            with self.subTest(index=index):
                path.write_bytes(b"# Current rules\n" + markers + b"\nOrdinary text.\n")
                status, output = self.take_baseline("damaged-activity-" + str(index))
                self.assertEqual(status, 0)
                self.assertIn("NOTE: retired activity block: damaged; treat as ordinary text.", output)
                self.assertEqual(self.run_checker()[0], 0)
                path.write_bytes(b"# Current rules\nOrdinary text updated.\n")
                self.assertEqual(self.run_checker()[0], 0)

    def test_failure_reasons_distinguish_missing_baseline_and_invalid_text(self):
        self.assertIn("No baseline", self.run_checker(baseline=self.root / "missing.json")[1])
        for content in (b"\xff", b"text\0text"):
            (self.memory / "1-working-memory.md").write_bytes(content)
            status, output = self.run_checker()
            self.assertEqual(status, 1)
            self.assertIn("UTF-8 text without NUL", output)

    def test_old_l1_secrets_do_not_fail_check(self):
        path = self.memory / "0-observations.jsonl"
        path.write_bytes(b'{"text":"FAKE_SECRET"}\n' + path.read_bytes())
        self.assertEqual(self.take_baseline("with-old-secret")[0], 0)
        status, output = self.run_checker()
        self.assertEqual(status, 0)
        self.assertNotIn("FAKE_SECRET", output)

    def test_rule_candidates_secrets_fail_without_exposure(self):
        (self.memory / "RULE_CANDIDATES.md").write_bytes(b"FAKE_SECRET")
        status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertNotIn("FAKE_SECRET", output)

    def test_missing_shared_patterns_fails(self):
        self.owner.unlink()
        status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("Secret patterns are unavailable", output)


if __name__ == "__main__":
    unittest.main()
