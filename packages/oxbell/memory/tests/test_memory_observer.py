from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest import mock
from zoneinfo import ZoneInfo


SCRIPT = Path(__file__).resolve().parents[1] / "memory-observer.py"
SPEC = importlib.util.spec_from_file_location("memory_observer", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
memory_observer = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = memory_observer
SPEC.loader.exec_module(memory_observer)


class MemoryObserverTest(unittest.TestCase):
    def test_defaults_to_previous_complete_new_york_day(self) -> None:
        now = datetime(2026, 8, 10, 3, 0, tzinfo=ZoneInfo("America/New_York"))

        window = memory_observer.resolve_window(None, None, None, now=now)

        self.assertEqual(window.since, date(2026, 8, 9))
        self.assertEqual(window.until, date(2026, 8, 9))

    def test_accepts_single_day_and_bounded_range(self) -> None:
        single = memory_observer.resolve_window(date(2026, 6, 1), None, None)
        weekly = memory_observer.resolve_window(
            None, date(2026, 6, 1), date(2026, 6, 7)
        )

        self.assertEqual(single.days, 1)
        self.assertEqual(weekly.days, 7)

    def test_rejects_partial_reversed_or_oversized_range(self) -> None:
        with self.assertRaisesRegex(ValueError, "provided together"):
            memory_observer.resolve_window(None, date(2026, 6, 1), None)
        with self.assertRaisesRegex(ValueError, "on or after"):
            memory_observer.resolve_window(
                None, date(2026, 6, 8), date(2026, 6, 1)
            )
        with self.assertRaisesRegex(ValueError, "maximum is 14"):
            memory_observer.resolve_window(
                None, date(2026, 6, 1), date(2026, 6, 15)
            )

    def test_prompt_bounds_both_sources_and_l1_only(self) -> None:
        window = memory_observer.EvidenceWindow(
            date(2026, 6, 1), date(2026, 6, 7)
        )

        prompt = memory_observer.build_prompt(window)

        self.assertIn(memory_observer.CLAUDE_SESSIONS, prompt)
        self.assertIn(memory_observer.CODEX_SESSIONS, prompt)
        self.assertIn("[2026-06-01T04:00:00Z, 2026-06-08T04:00:00Z)", prompt)
        self.assertIn("Write L1 only", prompt)
        self.assertIn("Do not spawn subagents", prompt)
        self.assertIn("Do not create candidate JSONL", prompt)
        self.assertIn("Mandatory low-memory scan order", prompt)
        self.assertIn(
            '\"timestamp\"[[:space:]]*:[[:space:]]*\"(2026-06-01|2026-06-02',
            prompt,
        )
        self.assertIn("Do not search for bare date strings", prompt)
        self.assertIn("Never read or summarize excluded sidechain content", prompt)
        self.assertIn("parent_thread_id", prompt)
        self.assertIn("physical first line only", prompt)
        self.assertIn("calls, tool outputs, reasoning", prompt)
        self.assertIn("first 240 characters", prompt)
        self.assertIn("emit more than 12 KiB", prompt)
        self.assertIn("HappyHerd is the current system", prompt)
        self.assertIn("predecessor-system implementation fact", prompt)
        self.assertIn("final observation must be fully de-branded", prompt)
        self.assertIn("run's final diff must contain no predecessor identifier", prompt)
        self.assertIn("exact idempotency pair", prompt)
        self.assertIn("partition is already consumed", prompt)
        self.assertIn("L1 is the daily evidence layer, not", prompt)
        self.assertIn("Multiple L1 records may share this partition pair", prompt)
        self.assertIn("pipeline ending in `head`", prompt)
        self.assertIn("rg -Fq", prompt)
        self.assertIn("material daily task flow", prompt)
        self.assertIn("completed deliverable", prompt)
        self.assertIn("specific one-off debug result", prompt)
        self.assertIn("A partial task is material only", prompt)
        self.assertIn("A request with no assistant", prompt)
        self.assertIn("investigation with no finding", prompt)
        self.assertIn("does not become noise merely because it completed", prompt)
        self.assertIn("suppress an observation because its meaning", prompt)
        self.assertIn("Retention, semantic merging, and promotion belong", prompt)
        self.assertIn("must be byte-identical at L1", prompt)

    @mock.patch.object(memory_observer.shutil, "which", return_value="/usr/bin/codex")
    @mock.patch.object(memory_observer.subprocess, "run")
    def test_invokes_one_ephemeral_codex_agent_for_the_window(
        self, run: mock.Mock, _which: mock.Mock
    ) -> None:
        window = memory_observer.EvidenceWindow(
            date(2026, 6, 1), date(2026, 6, 7)
        )

        memory_observer.run_codex(window)

        run.assert_called_once()
        args, kwargs = run.call_args
        self.assertEqual(
            args[0],
            [
                "codex",
                "exec",
                "--ephemeral",
                "--ignore-user-config",
                "--ignore-rules",
                "-C",
                memory_observer.WORKSPACE,
                "--sandbox",
                "workspace-write",
                "-c",
                'approval_policy="never"',
                "-c",
                "sandbox_workspace_write.exclude_tmpdir_env_var=true",
                "-c",
                "sandbox_workspace_write.exclude_slash_tmp=true",
                "--skip-git-repo-check",
                "-",
            ],
        )
        self.assertTrue(kwargs["check"])
        self.assertTrue(kwargs["text"])
        self.assertEqual(kwargs["env"]["HAPPYHERD_HOME_DIR"], memory_observer.HAPPYHERD_HOME)
        self.assertIn("2026-06-01 through 2026-06-07", kwargs["input"])

    @mock.patch.object(memory_observer.shutil, "which", return_value="/usr/bin/codex")
    @mock.patch.object(
        memory_observer.subprocess,
        "run",
        side_effect=subprocess.CalledProcessError(9, ["codex"]),
    )
    def test_codex_failure_is_not_swallowed(
        self, _run: mock.Mock, _which: mock.Mock
    ) -> None:
        window = memory_observer.EvidenceWindow(
            date(2026, 6, 1), date(2026, 6, 7)
        )

        with self.assertRaises(subprocess.CalledProcessError):
            memory_observer.run_codex(window)


    def test_claude_command_is_sandboxed_and_saves_no_session(self) -> None:
        command = memory_observer.claude_command("/opt/claude")
        value = lambda flag: command[command.index(flag) + 1]

        self.assertEqual(command[0], "/opt/claude")
        self.assertIn("--print", command)
        self.assertIn("--no-session-persistence", command)
        self.assertEqual(value("--output-format"), "json")
        # Claude Code's own default model and effort for the account.
        self.assertNotIn("--model", command)
        self.assertNotIn("--effort", command)
        self.assertEqual(value("--permission-mode"), "dontAsk")
        self.assertEqual(value("--allowedTools"), "Read,Glob,Grep,Edit(./**),Bash")
        self.assertEqual(value("--setting-sources"), "")
        settings = json.loads(value("--settings"))
        self.assertEqual(
            settings["permissions"],
            {"blockReadsOutsideWorkingDirectories": True, "blockWritesOutsideWorkingDirectories": True},
        )
        sandbox = settings["sandbox"]
        self.assertTrue(sandbox["enabled"])
        self.assertTrue(sandbox["failIfUnavailable"])
        self.assertFalse(sandbox["allowUnsandboxedCommands"])
        self.assertEqual(sandbox["network"], {"allowedDomains": [], "strictAllowlist": True})

    @mock.patch.object(memory_observer.shutil, "which", return_value="/usr/bin/claude")
    @mock.patch.object(memory_observer.subprocess, "run")
    def test_invokes_one_claude_code_agent_with_a_minimal_environment(
        self, run: mock.Mock, _which: mock.Mock
    ) -> None:
        run.return_value = subprocess.CompletedProcess(
            ["claude"], 0,
            stdout=json.dumps({"type": "result", "subtype": "success", "is_error": False,
                               "result": "| provider | sessions |\n| claude | 2 |"}),
        )
        window = memory_observer.EvidenceWindow(date(2026, 6, 1), date(2026, 6, 7))
        output = io.StringIO()
        home = self.oxbell_home()
        with mock.patch.dict(
            memory_observer.os.environ,
            {"CLAUDECODE": "1", "ANTHROPIC_MODEL": "leak", "HAPPYHERD_SESSION": "leak", "CODEX_HOME": "leak"},
        ), mock.patch.object(memory_observer, "HAPPYHERD_HOME", home), \
                mock.patch.object(memory_observer, "WORKSPACE", home), contextlib.redirect_stdout(output):
            memory_observer.run_claude(window)

        run.assert_called_once()
        args, kwargs = run.call_args
        self.assertEqual(args[0], memory_observer.claude_command("claude"))
        # It works in the private copy OxBell prepares, not the home folder.
        self.assertEqual(kwargs["cwd"], home)
        self.assertIn("2026-06-01 through 2026-06-07", kwargs["input"])
        env = kwargs["env"]
        self.assertEqual(env["HAPPYHERD_HOME_DIR"], home)
        self.assertEqual(
            set(env) - memory_observer.CLAUDE_ENV_ALLOWLIST, {"HAPPYHERD_HOME_DIR", "CLAUDE_CODE_TMPDIR"}
        )
        # Claude Code's temporary files went to a private folder, gone after
        # the run; TMPDIR is left as it was, short enough for socket paths.
        self.assertEqual(env.get("TMPDIR"), memory_observer.os.environ.get("TMPDIR"))
        self.assertTrue(Path(env["CLAUDE_CODE_TMPDIR"]).name.startswith("memory-observer-"))
        self.assertFalse(Path(env["CLAUDE_CODE_TMPDIR"]).exists())
        self.assertIn("| claude | 2 |", output.getvalue())

    @mock.patch.object(memory_observer.shutil, "which", return_value="/usr/bin/claude")
    @mock.patch.object(memory_observer.subprocess, "run")
    def test_claude_failure_is_not_swallowed(self, run: mock.Mock, _which: mock.Mock) -> None:
        window = memory_observer.EvidenceWindow(date(2026, 6, 1), date(2026, 6, 1))
        # A failed sign-in comes back with subtype success and is_error true.
        for returncode, stdout in (
            (1, json.dumps({"type": "result", "subtype": "success", "is_error": True,
                            "result": "Failed to authenticate"})),
            (0, json.dumps({"type": "result", "subtype": "error_max_turns", "is_error": True})),
            (0, "not json"),
        ):
            run.return_value = subprocess.CompletedProcess(["claude"], returncode, stdout=stdout)
            with self.subTest(stdout=stdout), contextlib.redirect_stdout(io.StringIO()), \
                    mock.patch.object(memory_observer, "HAPPYHERD_HOME", self.oxbell_home()):
                with self.assertRaises(subprocess.CalledProcessError) as raised:
                    memory_observer.run_claude(window)
                self.assertEqual(raised.exception.returncode, returncode or 1)

    def test_main_runs_the_chosen_harness_with_a_stand_in_engine(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            record = root / "run.json"
            claude = root / "claude"
            claude.write_text(
                f"#!{sys.executable}\n"
                "import json, os, sys\n"
                "prompt = sys.stdin.read()\n"
                f"open({str(record)!r}, 'w').write(json.dumps({{'argv': sys.argv[1:], 'cwd': os.getcwd(), 'prompt': len(prompt)}}))\n"
                "fail = os.path.exists(sys.argv[0] + '.fail')\n"
                "print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': fail,"
                " 'result': 'Not signed in' if fail else 'zero-write: no material sessions'}))\n"
                "sys.exit(1 if fail else 0)\n",
                encoding="utf-8",
            )
            claude.chmod(0o755)
            output, errors = io.StringIO(), io.StringIO()
            home = self.oxbell_home()
            with mock.patch.dict(memory_observer.os.environ, {"CLAUDE_BIN": str(claude)}), \
                    mock.patch.object(memory_observer, "HAPPYHERD_HOME", home), \
                    mock.patch.object(memory_observer, "WORKSPACE", home), \
                    mock.patch.object(memory_observer, "run_codex") as codex, \
                    contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
                self.assertEqual(memory_observer.main(["2026-06-01", "--harness", "claude"]), 0)
                codex.assert_not_called()
                run = json.loads(record.read_text(encoding="utf-8"))
                self.assertIn("--print", run["argv"])
                self.assertGreater(run["prompt"], 0)
                self.assertEqual(os.path.realpath(run["cwd"]), os.path.realpath(home))
                self.assertIn("zero-write: no material sessions", output.getvalue())

                Path(f"{claude}.fail").write_text("", encoding="utf-8")
                self.assertEqual(memory_observer.main(["2026-06-01", "--harness", "claude"]), 1)
                self.assertIn("Claude Code Observer failed for 2026-06-01 with exit code 1", errors.getvalue())
                self.assertIn("Claude Code reported: Not signed in", errors.getvalue())

                # Codex stays the default harness.
                self.assertEqual(memory_observer.main(["2026-06-01"]), 0)
                codex.assert_called_once()

    def test_claude_observer_without_role_folders_starts_no_agent(self) -> None:
        empty = tempfile.TemporaryDirectory()
        self.addCleanup(empty.cleanup)
        window = memory_observer.EvidenceWindow(date(2026, 6, 1), date(2026, 6, 1))
        output = io.StringIO()
        with mock.patch.object(memory_observer.shutil, "which", return_value="/usr/bin/claude"), \
                mock.patch.object(memory_observer.subprocess, "run") as run, \
                mock.patch.object(memory_observer, "HAPPYHERD_HOME", empty.name), \
                contextlib.redirect_stdout(output):
            memory_observer.run_claude(window)
        run.assert_not_called()
        self.assertIn("No role folders yet; nothing to observe.", output.getvalue())

    def oxbell_home(self) -> str:
        """A OxBell home with its roles' folder, removed after the test."""
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        (Path(temporary.name) / "commanders").mkdir()
        return temporary.name

    def test_a_missing_claude_code_is_named(self) -> None:
        errors = io.StringIO()
        with mock.patch.dict(memory_observer.os.environ, {"CLAUDE_BIN": "/nonexistent/claude"}), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(errors):
            self.assertEqual(memory_observer.main(["2026-06-01", "--harness", "claude"]), 127)
        self.assertIn("Claude Code executable not found: /nonexistent/claude", errors.getvalue())


if __name__ == "__main__":
    unittest.main()
