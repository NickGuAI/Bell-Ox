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

    def test_uwa_readback_precedes_removal_and_hub_stays_owner_edited(self):
        text = SKILL.read_text(encoding="utf-8")
        for term in ("no local shared-rules file", "Never write to the Hub", "--label global",
                     "bellox archive page --file PAGE.json --json", '"labels":["global"]',
                     "bellox archive show NUMBER --json", "exactly one index line per seat",
                     "Nothing is removed", "until the page has been read back",
                     "Hub Global Rules candidates", "leave completed MAPPING absent"):
            self.assertIn(term, text)


if __name__ == "__main__":
    unittest.main()
