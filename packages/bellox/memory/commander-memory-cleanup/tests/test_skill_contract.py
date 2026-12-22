import re
import unittest
from pathlib import Path


SKILL = Path(__file__).resolve().parents[1] / "SKILL.md"


class SkillContractTests(unittest.TestCase):
    def test_skill_stays_short_and_routes_to_existing_resources(self):
        text = SKILL.read_text(encoding="utf-8")
        self.assertLessEqual(len(text.split()), 450)
        self.assertRegex(text, r"(?m)^description: Use when .+\.$")
        for target in re.findall(r"\]\(([^)]+)\)", text):
            with self.subTest(target=target):
                self.assertTrue((SKILL.parent / target).is_file())

    def test_memory_tiers_and_configured_home_are_documented(self):
        text = SKILL.read_text(encoding="utf-8")
        for name in ("BELLOX_HOME_DIR", "0-observations.jsonl",
                     "1-working-memory.md", "2-long-term-memory.md", "COMMANDER.md",
                     "RULE_CANDIDATES.md"):
            with self.subTest(name=name):
                self.assertIn(name, text)

    def test_three_kinds_and_no_loss_rules_are_explicit(self):
        text = SKILL.read_text(encoding="utf-8")
        for phrase in ("**Rules:**", "**Task flow (items):**", "**Details that still have value:**",
                       "word for word", "archive is unauthorized", "UWA write is unclear", "original text",
                       "never remove, merge or reword", "only bare", "status counts and task IDs",
                       "older than 90 days", "never edit or remove it", "Previously empty files may stay empty",
                       "Only Hub Global Rules candidates", "agentcontext/memory/", "every tick unchanged",
                       "oversized files may stay but", "never grow", "Never force shrinkage",
                       "Retired activity block", "Native entries may append", "native controller moves it",
                       "Keep damaged/ambiguous marker text unchanged", "--home HOME"):
            with self.subTest(phrase=phrase):
                self.assertIn(phrase, text)

    def test_secret_formats_cover_the_native_loader_and_backup_refusals(self):
        import importlib.util
        patterns_path = SKILL.parents[1] / "systemops-preserve-ai-state/scripts/secret_patterns.py"
        spec = importlib.util.spec_from_file_location("memory_secret_patterns", patterns_path)
        patterns = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(patterns)
        samples = [
            "AKIA" + "A" * 16, "ghp_" + "a" * 36, "github_pat_" + "a" * 22,
            "sk-" + "a" * 32, "AIza" + "a" * 35, "GOCSPX-" + "a" * 28,
            "ya29." + "a" * 20, "xoxb-" + "a" * 10,
            "https://hooks.slack.com/services/" + "a" * 20,
            "sk_live_" + "a" * 16, "npm_" + "a" * 36,
            "-----BEGIN " + "PRIVATE KEY-----", "eyJ" + "a" * 10 + ".eyJ" + "b" * 10 + "." + "c" * 10,
        ]
        samples += [field + ": illustrative" for field in
                    ("password", "passwd", "secret", "token", "api_key", "private-key", "authorization")]
        for index, sample in enumerate(samples):
            with self.subTest(format=index):
                self.assertTrue(any(pattern.search(sample) for pattern in patterns.SECRET_PATTERNS))
        # JavaScript's ASCII word boundaries still match next to non-ASCII prose.
        for prefix, suffix in (("界", "界"), ("é", "é")):
            token = prefix + "ghp_" + "a" * 36 + suffix
            with self.subTest(boundary=prefix):
                self.assertTrue(any(pattern.search(token) for pattern in patterns.SECRET_PATTERNS))


if __name__ == "__main__":
    unittest.main()
