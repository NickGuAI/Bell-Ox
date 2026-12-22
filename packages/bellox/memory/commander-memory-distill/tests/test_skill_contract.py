import re
import unittest
from pathlib import Path

SKILL = Path(__file__).resolve().parents[1] / "SKILL.md"


class SkillContractTests(unittest.TestCase):
    def test_skill_is_short_and_links_resolve(self):
        text = SKILL.read_text(encoding="utf-8")
        self.assertLessEqual(len(text.split()), 450)
        self.assertRegex(text, r"(?m)^description: Use when .+\.$")
        for target in re.findall(r"\]\(([^)]+)\)", text):
            self.assertTrue((SKILL.parent / target).is_file())

    def test_home_mapping_and_backup_are_documented(self):
        text = SKILL.read_text(encoding="utf-8")
        for term in ("BELLOX_HOME_DIR", "1-working-memory.md", "2-long-term-memory.md",
                     "--before", "MAPPING", '"seat"', "same condition and limit"):
            self.assertIn(term, text)

    def test_missing_shared_owner_preserves_seat_rules(self):
        text = SKILL.read_text(encoding="utf-8")
        self.assertIn("Without an existing shared owner, keep the seat rules and report the gap.", text)


if __name__ == "__main__":
    unittest.main()
