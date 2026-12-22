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

    def test_candidate_folder_backup_and_source_rules_are_explicit(self):
        text = SKILL.read_text(encoding="utf-8")
        for term in ("BELLOX_HOME_DIR", "1-working-memory.md", "2-long-term-memory.md",
                     "commanders/oldblue/agentcontext/memory/RULE_CANDIDATES.md",
                     "--before", "## 待批阅", "two or more seats", "same condition and limit",
                     "source seat", "original line", "run report", "one-line owner pointers"):
            self.assertIn(term, text)

    def test_candidates_are_the_only_write_and_owner_approves_on_hub(self):
        text = SKILL.read_text(encoding="utf-8")
        for term in ("no local shared-rules file", "Change no seat memory", "Never write to the Hub",
                     "Do not read or write UWA pages", "The only writable file",
                     "pending or processed", "Only the owner approves", "on the Hub",
                     "This pass never removes those copies"):
            self.assertIn(term, text)
        for removed in ("AGENTS.md", "agentcontext/USER.md", "agentcontext/rules/", "bellox archive page",
                        "MAPPING", "--label global", "readback"):
            self.assertNotIn(removed, text)


if __name__ == "__main__":
    unittest.main()
