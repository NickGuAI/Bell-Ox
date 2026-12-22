import contextlib
import importlib.util
import io
import json
from pathlib import Path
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
        self.mapping = self.root / "mapping.json"
        self.mapping.write_text("[]", encoding="utf-8")
        self.rule = "- **Check sources.** Verify the original evidence before acting."
        self.summary = "Verify original evidence before acting."
        self.page = {"number": 7, "url": "https://example.com/archive/7", "title": "Check sources",
                     "body": "# Check sources\n\n" + self.rule, "labels": ["knowledge", "global"]}
        self.receipt = self.root / "page-7.json"
        self.contents = {
            "AGENTS.md": b"# Shared router\n",
            "native/oldblue.json": b'{"provider":"codex"}\n',
            "settings.json": b'{}\n',
            "agentcontext/USER.md": b"# Owner rules\n",
            "agentcontext/rules/methods.md": b"# Methods\n",
            "agentcontext/rules/learnings/checks.md": b"# Checks\n",
        }
        for seat in ("project-a", "project-b"):
            prefix = f"commanders/{seat}/"
            self.contents[prefix + "COMMANDER.md"] = b"# Fixture seat\n"
            self.contents[prefix + "agentcontext/memory/0-observations.jsonl"] = b'{"text":"evidence"}\n'
            self.contents[prefix + "agentcontext/memory/1-working-memory.md"] = b"# Project rules\n"
            self.contents[prefix + "agentcontext/memory/2-long-term-memory.md"] = ("# General rules\n" + self.rule + "\n").encode()
        for name, data in self.contents.items():
            path = self.home / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        self.owner = self.root / "skills/systemops-preserve-ai-state/scripts/secret_patterns.py"
        self.owner.parent.mkdir(parents=True)
        self.owner.write_text('import re\nSECRET_PATTERNS = [re.compile("FAKE_SECRET")]\n', encoding="utf-8")
        self.script = self.root / "skills/commander-memory-distill/scripts/check_distill.py"
        self.assertEqual(self.run_checker("--before")[0], 0)

    def run_checker(self, *args, before=None, mapping=None):
        output = io.StringIO()
        with mock.patch.object(checker, "__file__", str(self.script)), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            status = checker.main([str(self.home), str(before or self.before),
                                   str(mapping or self.mapping), *map(str, args)])
        return status, output.getvalue()

    def move_repeated_rule(self):
        entries = [{"number": self.page["number"], "url": self.page["url"], "text": self.rule,
                    "summary": self.summary, "readback": self.receipt.name, "sources": []}]
        index = f'- UWA #{self.page["number"]} | {self.page["title"]} | covers: {self.summary}'
        for seat in ("project-a", "project-b"):
            (self.home / f"commanders/{seat}/agentcontext/memory/2-long-term-memory.md").write_text("# General rules\n" + index + "\n")
            entries[0]["sources"].append({"seat": seat, "file": "2-long-term-memory.md", "line": self.rule})
        self.receipt.write_text(json.dumps(self.page))
        self.mapping.write_text(json.dumps(entries))
        return entries

    def test_baseline_copies_writable_files_and_check_does_not_write(self):
        baseline = json.loads((self.before / "hashes.json").read_text())
        self.assertEqual(len(baseline["writable"]), 4)
        for name in baseline["writable"]:
            self.assertEqual((self.before / "files" / name).read_bytes(), self.contents[name])
        self.assertEqual(self.run_checker()[0], 0)
        self.assertEqual({str(path.relative_to(self.home)): path.read_bytes()
                          for path in self.home.rglob("*") if path.is_file()}, self.contents)

    def test_repeated_rule_moved_once_with_mapping_passes(self):
        self.move_repeated_rule()
        status, output = self.run_checker()
        self.assertEqual(status, 0)
        self.assertIn("2 removed seat lines", output)
        self.assertEqual((self.home / "agentcontext/rules/methods.md").read_bytes(), self.contents["agentcontext/rules/methods.md"])
        self.assertEqual(json.loads(self.receipt.read_text())["body"].count(self.rule), 1)

    def test_missing_or_wrong_label_readback_fails(self):
        self.move_repeated_rule()
        self.receipt.unlink()
        status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("readback is missing", output)
        self.receipt.write_text(json.dumps({**self.page, "labels": ["project-a"]}))
        status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("global label", output)

    def test_mismatched_page_number_url_or_point_fails(self):
        self.move_repeated_rule()
        for key, value in (("number", 8), ("url", "https://example.com/archive/8"), ("body", "A different point")):
            with self.subTest(key=key):
                self.receipt.write_text(json.dumps({**self.page, key: value}))
                self.assertEqual(self.run_checker()[0], 1)

    def test_missing_wrong_or_duplicate_index_fails(self):
        self.move_repeated_rule()
        path = self.home / "commanders/project-a/agentcontext/memory/2-long-term-memory.md"
        original = path.read_text()
        index = original.splitlines()[-1]
        for data in ("# General rules\n", original.replace(self.summary, "different summary"),
                     original.replace(self.page["title"], "different title"), original + index + "\n"):
            with self.subTest(data=data):
                path.write_text(data)
                self.assertEqual(self.run_checker()[0], 1)

    def test_index_fields_cannot_contain_separator_characters(self):
        title, summary = self.page["title"], self.summary
        for field in ("title", "summary"):
            with self.subTest(field=field):
                self.page["title"], self.summary = title, summary
                if field == "title":
                    self.page["title"] += " | extra"
                else:
                    self.summary += " | extra"
                self.move_repeated_rule()
                self.assertEqual(self.run_checker()[0], 1)

    def test_index_may_be_in_either_tier_but_only_once_per_seat(self):
        self.move_repeated_rule()
        memory = self.home / "commanders/project-a/agentcontext/memory"
        l2, l3 = memory / "1-working-memory.md", memory / "2-long-term-memory.md"
        index = l3.read_text().splitlines()[-1]
        l2.write_text(l2.read_text() + index + "\n")
        self.assertEqual(self.run_checker()[0], 1)
        l3.write_text("# General rules\n")
        self.assertEqual(self.run_checker()[0], 0)

    def test_one_seat_or_duplicate_page_mapping_fails(self):
        entries = self.move_repeated_rule()
        entries[0]["sources"].pop()
        self.mapping.write_text(json.dumps(entries))
        self.assertEqual(self.run_checker()[0], 1)
        entries = self.move_repeated_rule()
        self.mapping.write_text(json.dumps(entries + entries))
        self.assertEqual(self.run_checker()[0], 1)

    def test_readback_must_stay_beside_external_mapping(self):
        entries = self.move_repeated_rule()
        entries[0]["readback"] = str(self.home / "page-7.json")
        self.mapping.write_text(json.dumps(entries))
        self.assertEqual(self.run_checker()[0], 1)

    def test_removed_rule_without_mapping_fails_without_printing_rule(self):
        self.move_repeated_rule()
        self.mapping.write_text("[]")
        status, output = self.run_checker()
        self.assertEqual(status, 1)
        self.assertIn("not in the mapping", output)
        self.assertNotIn(self.rule, output)

    def test_mapping_requires_correct_seat_file_and_original_line(self):
        for key, value in (("seat", "unknown"), ("file", "1-working-memory.md"), ("line", "different")):
            entries = self.move_repeated_rule()
            entries[0]["sources"][0][key] = value
            self.mapping.write_text(json.dumps(entries))
            self.assertEqual(self.run_checker()[0], 1)

    def test_changed_protected_files_fail(self):
        for name in ("commanders/project-a/COMMANDER.md", "commanders/project-a/agentcontext/memory/0-observations.jsonl",
                     "native/oldblue.json", "settings.json", "AGENTS.md", "agentcontext/USER.md",
                     "agentcontext/rules/methods.md", "agentcontext/rules/learnings/checks.md"):
            path = self.home / name
            path.write_bytes(b"changed\n")
            self.assertEqual(self.run_checker()[0], 1)
            path.write_bytes(self.contents[name])

    def test_added_and_deleted_files_fail(self):
        added = self.home / "unexpected.md"
        added.write_text("# Unexpected root file\n")
        self.assertEqual(self.run_checker()[0], 1)
        added.unlink()
        added = self.home / "agentcontext/extra.md"
        added.write_text("# Extra\n")
        self.assertEqual(self.run_checker()[0], 1)
        added.unlink()
        added = self.home / "agentcontext/rules/new.md"
        added.write_text("# New rules\n")
        self.assertEqual(self.run_checker()[0], 1)
        added.unlink()
        (self.home / "AGENTS.md").unlink()
        self.assertEqual(self.run_checker()[0], 1)

    def test_backup_tampering_and_missing_backup_fail(self):
        path = self.before / "files/commanders/project-a/agentcontext/memory/2-long-term-memory.md"
        path.write_text("# Changed backup\n")
        self.assertEqual(self.run_checker()[0], 1)
        path.unlink()
        self.assertEqual(self.run_checker()[0], 1)

    def test_existing_snapshot_is_never_overwritten(self):
        original = (self.before / "hashes.json").read_bytes()
        self.assertEqual(self.run_checker("--before")[0], 1)
        self.assertEqual((self.before / "hashes.json").read_bytes(), original)

    def test_paths_must_be_outside_home(self):
        for before, mapping in ((self.home / "before", self.mapping),
                                (self.root / "fresh", self.home / "mapping.json")):
            self.assertEqual(self.run_checker("--before", before=before, mapping=mapping)[0], 1)
            self.assertFalse(before.exists())

    def test_secret_patterns_fail_without_printing_secret(self):
        self.move_repeated_rule()
        for path in (self.home / "commanders/project-a/agentcontext/memory/2-long-term-memory.md", self.mapping, self.receipt):
            original = path.read_bytes()
            path.write_text("FAKE_SECRET")
            status, output = self.run_checker()
            self.assertEqual(status, 1)
            self.assertNotIn("FAKE_SECRET", output)
            path.write_bytes(original)

    def test_missing_or_invalid_mapping_and_missing_patterns_fail(self):
        self.mapping.write_text("not json")
        self.assertEqual(self.run_checker()[0], 1)
        self.mapping.unlink()
        self.assertEqual(self.run_checker()[0], 1)
        self.mapping.write_text("[]")
        self.owner.unlink()
        self.assertEqual(self.run_checker()[0], 1)

    def test_proposals_are_not_read(self):
        proposals = self.home / "agentcontext/rules/proposals"
        proposals.mkdir()
        (proposals / "pending.md").write_bytes(b"\xff\xfe")
        self.assertEqual(self.run_checker()[0], 0)

    def test_credentials_are_never_read(self):
        skipped = ("credentials.key", "credentials.key.lock", "credentials/token", "credential-pools/token")
        for name in skipped:
            path = self.home / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"private fixture")
        read_bytes = Path.read_bytes

        def guarded_read(path):
            self.assertNotIn(str(path.relative_to(self.home)) if path.is_relative_to(self.home) else "", skipped)
            return read_bytes(path)

        fresh = self.root / "without-credential-reads"
        with mock.patch.object(Path, "read_bytes", guarded_read):
            self.assertEqual(self.run_checker("--before", before=fresh)[0], 0)
            self.assertEqual(self.run_checker(before=fresh)[0], 0)

    def test_external_symlink_targets_are_not_read(self):
        outside = self.root / "outside"
        outside.mkdir()
        secret = outside / "secret"
        secret.write_bytes(b"private fixture")
        (self.home / "external-directory").symlink_to(outside, target_is_directory=True)
        link = self.home / "external-file"
        link.symlink_to(secret)
        read_bytes = Path.read_bytes

        def guarded_read(path):
            self.assertFalse(path.resolve().is_relative_to(outside))
            return read_bytes(path)

        fresh = self.root / "without-link-reads"
        with mock.patch.object(Path, "read_bytes", guarded_read):
            self.assertEqual(self.run_checker("--before", before=fresh)[0], 0)
            self.assertEqual(self.run_checker(before=fresh)[0], 0)
            link.unlink()
            link.symlink_to(outside / "different")
            self.assertEqual(self.run_checker(before=fresh)[0], 1)

    def test_external_writable_symlink_is_refused(self):
        path = self.home / "commanders/project-a/agentcontext/memory/2-long-term-memory.md"
        path.unlink()
        outside = self.root / "outside"
        outside.write_bytes(b"private fixture")
        path.symlink_to(outside)
        self.assertEqual(self.run_checker("--before", before=self.root / "external-writable")[0], 1)

    def test_writable_symlink_to_credentials_is_refused_without_reading(self):
        path = self.home / "commanders/project-a/agentcontext/memory/2-long-term-memory.md"
        path.unlink()
        credential = self.home / "credentials.key"
        credential.write_bytes(b"private fixture")
        path.symlink_to(credential)
        with mock.patch.object(Path, "read_bytes", side_effect=AssertionError("No reads expected")):
            self.assertEqual(self.run_checker("--before", before=self.root / "credential-writable")[0], 1)


if __name__ == "__main__":
    unittest.main()
