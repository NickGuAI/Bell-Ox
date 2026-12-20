"""Offline contract tests. Every external command goes to the injected fake runner,
except the two tests that run a real shell or a real child process with fixtures."""

import copy
from datetime import datetime, timedelta, timezone
import fcntl
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/watch_comments.py"
SPEC = importlib.util.spec_from_file_location("watch_comments", SCRIPT)
watch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(watch)
NOW = datetime(2026, 1, 2, 12, 0, tzinfo=timezone.utc)
BEFORE = NOW - timedelta(minutes=1)
HUB = "fixture-hub"


def post(key, content="Please do this", seconds=0, deleted=False, author="User"):
    return {"postId": key, "content": content, "deleted": deleted, "author": {"displayName": author},
            "createTime": watch.stamp(NOW + timedelta(seconds=seconds))}


def thread(key="doco.a", content="Please do this", replies=(), anchor="kix.a",
           quote="The selected text", status="OPEN", seconds=0, author="User"):
    return {"commentId": key, "anchorId": anchor, "status": status, "plainTextQuote": quote,
            "headPost": post(key + ".head", content, seconds, author=author), "replies": list(replies)}


def paragraph(text):
    return {"paragraph": {"elements": [{"textRun": {"content": text + "\n"}}]}}


class FakeRunner:
    """The hub as the Docs API returns it, and BellOx as its CLI answers."""

    def __init__(self):
        # (tab ID, title, first line, parent tab ID)
        self.pages = [("readme", "README", "The hub", None),
                      ("projects", "Projects", "Global Rules", None),
                      ("template", "template", "PM: [Commander], session [session ID]. PM Doc: [PM Doc link]",
                       "projects"),
                      ("a", "Project A", "PM: Agent A, session pm-a. PM Doc", "projects"),
                      ("b", "Project B", "PM: Agent B, session pm-b. PM Doc", "projects")]
        self.text = {}          # tab ID -> more paragraphs
        self.placed = {}        # anchor ID -> the tab where it is now
        self.threads = []
        self.names = ["Agent A", "Agent B", "OldBlue"]
        self.calls, self.sends, self.deliveries = [], [], []
        self.fail_sessions, self.failed_receipts, self.timeout_sessions = set(), set(), set()
        self.stopped_sessions, self.accept_then_timeout, self.delivered = set(), set(), set()
        self.profiles = []
        self.cost = 0
        self.fake_elapsed = 0
        self.return_invalid = False
        self.noise = True
        self.transform = None
        self.during_send = None

    def add(self, value, tab="a"):
        self.threads.append(value)
        if tab and value.get("anchorId"):
            self.placed[value["anchorId"]] = tab
        return value

    def first_line(self, key, first):
        self.pages = [(tab, title, first if tab == key else line, parent)
                      for tab, title, line, parent in self.pages]

    def document(self):
        tabs = {}
        for key, title, first, _ in self.pages:
            tabs[key] = {"tabProperties": {"tabId": key, "title": title},
                         "documentTab": {"body": {"content": [paragraph("")] + [paragraph(first)]
                                                  + [paragraph(text) if isinstance(text, str) else copy.deepcopy(text)
                                                     for text in self.text.get(key, [])]},
                                         "commentAnchors": {anchor: {"anchorId": anchor,
                                                                     "ranges": [{"tabId": key}]}
                                                            for anchor, where in self.placed.items()
                                                            if where == key}},
                         "childTabs": []}
        top = []
        for key, _, _, parent in self.pages:
            (tabs[parent]["childTabs"] if parent else top).append(tabs[key])
        return {"comments": copy.deepcopy(self.threads), "tabs": top}

    def __call__(self, argv, timeout, input=None):
        self.calls.append(list(argv))
        if argv[0] == "/bin/bash":
            if argv[1:4] != ["-c", watch.WITH_PROFILE, "bash"]:
                raise AssertionError("Unexpected shell call: " + repr(argv))
            self.profiles.append(argv[4])
            argv = argv[5:]
        limit = watch.SEND_SECONDS if argv[:3] == ["bellox", "session", "send"] else watch.COMMAND_SECONDS
        if not 0 < timeout <= limit:
            raise AssertionError("Missing or excessive child timeout")
        if self.cost:
            self.fake_elapsed += min(self.cost, timeout)
            if self.cost > timeout:
                raise subprocess.TimeoutExpired(argv, timeout)
        code = 0
        if argv == ["gwscli", "people", "get_user_profile"]:
            data = {"emailAddress": "owner@example.invalid", "name": "User"}
        elif argv == ["gwscli", "docs", "read_doc", "--documentId=" + HUB, "--commentsIncluded"]:
            data = {"content": self.document()}
        elif argv == ["bellox", "commander", "list", "--json"]:
            data = {"commanders": [{"name": name, "id": "fixture-" + name} for name in self.names]}
        elif argv == ["bellox", "session", "ensure-assistant", "--json"]:
            data = {"sessionId": "boss-session"}
        elif argv[:3] == ["bellox", "session", "send"]:
            if len(argv) != 9 or argv[4] != "--text-file" or argv[6] != "--message-id" or argv[8] != "--json":
                raise AssertionError("Unexpected BellOx send arguments: " + repr(argv))
            session = argv[3]
            path = Path(argv[argv.index("--text-file") + 1])
            if not path.is_absolute():
                raise AssertionError("Message path is not absolute")
            sent = {"session": session, "text": path.read_text(), "id": argv[argv.index("--message-id") + 1]}
            self.sends.append(sent)
            if self.during_send:
                self.during_send(path)
            if session in self.timeout_sessions:
                raise subprocess.TimeoutExpired(argv, timeout)
            if session in self.fail_sessions:
                return subprocess.CompletedProcess(argv, 1, b"private comment and token", b"secret")
            receipt = {"schemaVersion": 1, "type": "session-message", "sessionId": session,
                       "messageId": sent["id"], "success": True, "status": "queued", "seq": len(self.sends)}
            if session in self.failed_receipts:
                code, receipt = 1, dict(receipt, success=False, status="failed", error="private daemon error")
                del receipt["seq"]
            elif session in self.stopped_sessions:
                code, receipt = 1, dict(receipt, success=False, error="private daemon error")
            if receipt["status"] == "queued" and (session, sent["id"]) not in self.delivered:
                self.delivered.add((session, sent["id"]))
                self.deliveries.append(dict(sent))
            if session in self.accept_then_timeout:
                raise subprocess.TimeoutExpired(argv, timeout)
            data = receipt
        else:
            raise AssertionError("Unexpected command: " + repr(argv))
        if self.transform:
            data = self.transform(argv, data)
        result = json.dumps(data).encode()
        if self.return_invalid:
            result = b"not JSON; private child output"
        if self.noise:
            result = b"which: no bun in (example path)\n" + result
        return subprocess.CompletedProcess(argv, code, result, b"")


class WatchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "state"
        self.folder = self.root / HUB
        self.fake = FakeRunner()
        self.output = io.StringIO()
        self.errors = io.StringIO()

    def args(self, tab="a", dry=False, start=BEFORE, extra=()):
        argv = ["--hub", HUB, "--account", "owner@example.invalid", "--state-dir", str(self.root)]
        argv += ["--tab", tab] if tab else ["--unowned"]
        argv += list(extra)
        if start:
            argv += ["--start", watch.stamp(start)]
        if dry:
            argv.append("--dry-run")
        return watch.parser().parse_args(argv)

    def run_watch(self, tab="a", dry=False, start=BEFORE, now=NOW, extra=()):
        return watch.run(self.args(tab, dry, start, extra), runner=self.fake, now=lambda: now,
                         monotonic=lambda: self.fake.fake_elapsed, output=self.output, errors=self.errors)

    def state(self, name="tab-a"):
        return json.loads((self.folder / (name + ".json")).read_text())

    def hub(self):
        return json.loads((self.folder / "hub.json").read_text())

    def seen(self):
        path = self.folder / "hub.json"
        return {key: value["entry"] for key, value in self.hub()["seen"].items()} if path.exists() else {}

    def sessions(self):
        return [send["session"] for send in self.fake.sends]

    def files(self):
        # An atomic rewrite makes a new inode even when bytes and time match.
        return {p.name: (p.read_bytes(), p.stat().st_ino, p.stat().st_mtime_ns) for p in self.folder.iterdir()}

    def reply(self, value, key, content, seconds):
        value["replies"] = list(value["replies"]) + [post(key, content, seconds)]

    # The four cases of the brief. Each fixture also puts the quoted text on
    # another tab, so that placing by quote instead of by anchor fails them.

    def test_same_quote_on_several_tabs_goes_only_to_the_tab_of_its_anchor(self):
        for key in ("readme", "projects", "template", "a", "b"):
            self.fake.text[key] = ["Workstreams"]
        self.fake.add(thread("doco.w", quote="Workstreams", anchor="kix.w"), tab="a")
        for tab in ("b", "a", None):
            self.assertEqual(self.run_watch(tab=tab), 0)
        self.assertEqual(self.sessions(), ["pm-a"])
        self.assertIn("Thread doco.w,", self.fake.sends[0]["text"])
        self.assertIn("User wrote on your project page Project A.", self.fake.sends[0]["text"])
        listings = {}
        for tab in ("a", "b", None):
            self.output = io.StringIO()
            self.assertEqual(self.run_watch(tab=tab, dry=True), 0)
            listings[tab] = self.output.getvalue()
        self.assertIn("doco.w", listings["a"])
        self.assertNotIn("doco.w", listings["b"])
        self.assertNotIn("doco.w", listings[None])

    def test_reply_after_the_anchored_text_is_gone_goes_to_the_remembered_tab(self):
        self.fake.text["a"] = ["The selected text"]
        value = self.fake.add(thread("doco.r", anchor="kix.r"), tab="b")
        self.assertEqual(self.run_watch(tab="b"), 0)
        del self.fake.placed["kix.r"]
        self.reply(value, "doco.r.reply", "Agent B: done", 10)
        self.reply(value, "doco.r.more", "One more thing", 20)
        for tab in ("b", None, "a"):
            self.assertEqual(self.run_watch(tab=tab, now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(self.sessions(), ["pm-b", "pm-b"])
        for part in ("Please do this", "Agent B: done", "One more thing"):
            self.assertIn(part, self.fake.sends[-1]["text"])

    def test_a_place_seen_by_any_watcher_of_the_hub_is_remembered_for_all(self):
        self.fake.text["a"] = ["The selected text"]
        value = self.fake.add(thread("doco.s", anchor="kix.s"), tab="b")
        self.assertEqual(self.run_watch(tab=None), 0)  # OldBlue's watcher sees it first
        self.assertEqual(self.sessions(), [])
        del self.fake.placed["kix.s"]
        self.reply(value, "doco.s.reply", "Please hurry", 20)
        for tab in ("b", None, "a"):
            self.assertEqual(self.run_watch(tab=tab, now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(self.sessions(), ["pm-b"])
        self.assertEqual(self.hub()["places"], {"doco.s": "b"})

    def test_a_thread_without_an_anchor_goes_only_to_unowned(self):
        self.fake.text["a"] = ["The selected text"]
        self.fake.add(thread("doco.none", anchor=None), tab=None)
        self.fake.add(thread("doco.lost", anchor="kix.never-placed"), tab=None)
        for tab in ("a", "b"):
            self.assertEqual(self.run_watch(tab=tab), 0)
        self.assertEqual(self.sessions(), [])
        self.assertEqual(self.run_watch(tab=None), 0)
        self.assertEqual(self.sessions(), ["boss-session"])
        text = self.fake.sends[0]["text"]
        self.assertIn("Thread doco.none,", text)
        self.assertIn("Thread doco.lost,", text)
        self.assertIn("User wrote on a hub page that I cannot tell", text)
        self.assertIn("This is yours: act on it, or pass it on to the project manager it belongs to.", text)

    def test_a_run_with_nothing_new_sends_nothing_and_writes_nothing(self):
        self.fake.add(thread())
        self.fake.add(thread("doco.u", anchor="kix.u"), tab="readme")
        for tab in ("a", None):
            with self.subTest(tab=tab):
                self.assertEqual(self.run_watch(tab=tab), 0)
                before = self.files()
                self.fake.calls.clear()
                self.output, self.errors = io.StringIO(), io.StringIO()
                self.assertEqual(self.run_watch(tab=tab, now=NOW + timedelta(minutes=1)), 0)
                self.assertEqual([call[0] for call in self.fake.calls], ["gwscli", "gwscli"])
                self.assertEqual(self.files(), before)
                self.assertEqual(self.errors.getvalue() + self.output.getvalue(), "")
        self.assertEqual(self.sessions(), ["pm-a", "boss-session"])

    def test_an_empty_hub_is_one_read_and_no_bellox_call(self):
        for tab in ("a", None):
            self.fake.calls.clear()
            self.assertEqual(self.run_watch(tab=tab), 0)
            self.assertEqual([call[0] for call in self.fake.calls], ["gwscli", "gwscli"])

    # Who may trigger, read again on every pass.

    def allow(self, *names):
        self.fake.text["readme"] = ["## Who may trigger agents"] + ["- " + name for name in names] + ["## Tabs"]

    def test_default_owner_comes_from_the_signed_in_profile_name(self):
        self.fake.add(thread(author="Profile Owner"))
        self.fake.transform = lambda argv, data: dict(data, name="Profile Owner") if argv[1:3] == ["people", "get_user_profile"] else data
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), ["pm-a"])
        self.assertIn("Profile Owner, 2026-01-02", self.fake.sends[0]["text"])

    def test_a_stranger_is_neither_dispatched_nor_shown_by_dry_run(self):
        self.fake.add(thread(content="STRANGER PRIVATE TEXT", author="Stranger"))
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.run_watch(dry=True), 0)
        self.assertEqual(self.fake.sends, [])
        self.assertNotIn("STRANGER PRIVATE TEXT", self.output.getvalue())
        self.assertFalse(any(call[0] == "bellox" for call in self.fake.calls))

    def test_a_person_added_to_readme_is_delivered_on_the_next_run(self):
        self.fake.add(thread(author="Guest"))
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), [])
        self.allow("{{OWNER}}", "Guest")
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(self.sessions(), ["pm-a"])

    def test_a_removed_persons_next_comment_is_not_delivered(self):
        self.allow("{{OWNER}}", "Guest")
        value = self.fake.add(thread(author="Guest"))
        self.assertEqual(self.run_watch(), 0)
        self.allow("{{OWNER}}")
        value["replies"].append(post("guest-later", "NO LONGER ALLOWED", 10, author="Guest"))
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(len(self.fake.sends), 1)

    def test_an_explicit_empty_list_grants_nobody_including_owner(self):
        self.allow()
        self.fake.add(thread())
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), [])

    def test_allowed_people_with_agent_prefixes_still_do_not_trigger(self):
        self.allow("Guest")
        self.fake.add(thread(content="OldBlue: done", author="Guest"))
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), [])

    def test_unauthorized_head_is_excluded_when_owner_replies(self):
        self.fake.add(thread(content="STRANGER ROOT", author="Stranger",
                             replies=[post("owner-reply", "Authorized request", 10)]))
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), ["pm-a"])
        self.assertNotIn("STRANGER ROOT", self.fake.sends[0]["text"])
        self.assertIn("Authorized request", self.fake.sends[0]["text"])

    def test_unauthorized_reply_never_triggers_or_leaks_into_later_context(self):
        value = self.fake.add(thread())
        self.assertEqual(self.run_watch(), 0)
        value["replies"].append(post("stranger-reply", "STRANGER REPLY", 10, author="Stranger"))
        self.assertEqual(self.run_watch(now=NOW + timedelta(seconds=20)), 0)
        self.assertEqual(len(self.fake.sends), 1)
        value["replies"].append(post("owner-later", "Owner followup", 30))
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(len(self.fake.sends), 2)
        self.assertNotIn("STRANGER REPLY", self.fake.sends[-1]["text"])

    def test_missing_and_anonymous_authors_grant_nothing(self):
        for author in (None, {}, {"displayName": ""}, {"displayName": "User", "anonymous": True}):
            with self.subTest(author=author):
                value = thread()
                value["headPost"]["author"] = author
                self.fake.threads = []
                self.fake.add(value)
                self.assertEqual(self.run_watch(), 0)
                self.assertEqual(self.sessions(), [])

    def test_missing_profile_name_fails_closed_even_with_an_explicit_list(self):
        self.allow("Guest")
        self.fake.add(thread(author="Guest"))
        for name in (None, "", "   "):
            with self.subTest(name=name):
                self.fake.transform = lambda argv, data: dict(data, name=name) if argv[1:3] == ["people", "get_user_profile"] else data
                self.assertEqual(self.run_watch(), 1)
                self.assertEqual(self.sessions(), [])

    def test_name_matching_trims_edges_but_is_case_sensitive(self):
        self.allow("  Guest  ")
        self.fake.add(thread("lowercase", author="guest"))
        self.fake.add(thread("trimmed", author=" Guest "))
        self.assertEqual(self.run_watch(), 0)
        self.assertNotIn("Thread lowercase,", self.fake.sends[0]["text"])
        self.assertIn("Thread trimmed,", self.fake.sends[0]["text"])

    def test_structured_list_and_person_chip_stop_at_next_heading(self):
        title = paragraph("Who may trigger agents")
        title["paragraph"]["paragraphStyle"] = {"namedStyleType": "HEADING_2"}
        owner = paragraph("{{OWNER}}")
        owner["paragraph"]["bullet"] = {}
        person = {"paragraph": {"elements": [{"person": {"personProperties": {
            "name": "Guest", "email": "guest@example.invalid"}}}]}}
        end = paragraph("Tabs")
        end["paragraph"]["paragraphStyle"] = {"namedStyleType": "HEADING_2"}
        self.fake.text["readme"] = [title, owner, person, end, "- Stranger"]
        self.fake.add(thread("guest", author="Guest"))
        self.fake.add(thread("stranger", author="Stranger"))
        self.fake.add(thread("email", author="guest@example.invalid"))
        self.assertEqual(self.run_watch(), 0)
        text = self.fake.sends[0]["text"]
        self.assertIn("Thread guest,", text)
        self.assertNotIn("Thread stranger,", text)
        self.assertNotIn("Thread email,", text)

    def test_missing_person_chip_name_grants_nothing(self):
        chip = {"paragraph": {"bullet": {}, "elements": [{"person": {
            "personProperties": {"email": "guest@example.invalid"}}}]}}
        self.fake.text["readme"] = ["## Who may trigger agents", chip, "## Tabs"]
        self.fake.add(thread(author="guest@example.invalid"))
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), [])

    def test_author_list_on_other_tabs_cannot_grant_access(self):
        self.fake.text["a"] = ["## Who may trigger agents", "- Stranger"]
        self.fake.add(thread(author="Stranger"))
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), [])

    def test_pending_suggestion_cannot_grant_but_suggested_deletion_keeps_access(self):
        text = paragraph("Guest")
        text["paragraph"]["bullet"] = {}
        text["paragraph"]["elements"][0]["textRun"]["suggestedInsertionIds"] = ["fixture-suggestion"]
        chip = {"paragraph": {"bullet": {}, "elements": [{"person": {
            "personProperties": {"name": "Guest"}, "suggestedInsertionIds": ["fixture-suggestion"]}}]}}
        element = copy.deepcopy(chip)
        del element["paragraph"]["elements"][0]["person"]["suggestedInsertionIds"]
        element["paragraph"]["elements"][0]["suggestedInsertionIds"] = ["fixture-suggestion"]
        self.fake.text["readme"] = ["## Who may trigger agents", text, chip, element, "## Tabs"]
        self.fake.add(thread(author="Guest"))
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), [])
        accepted = copy.deepcopy(chip)
        props = accepted["paragraph"]["elements"][0]["person"]
        del props["suggestedInsertionIds"]
        props["suggestedDeletionIds"] = ["fixture-suggestion"]
        self.fake.text["readme"].insert(1, accepted)
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), ["pm-a"])

    def test_a_strangers_anchor_is_remembered_before_later_authorization(self):
        self.fake.add(thread(author="Guest"), tab="b")
        self.assertEqual(self.run_watch(tab=None), 0)
        self.fake.placed.clear()
        self.allow("Guest")
        self.assertEqual(self.run_watch(tab="b"), 0)
        self.assertEqual(self.sessions(), ["pm-b"])

    def test_revocation_filters_pending_batch_but_keeps_its_retry_identity(self):
        self.allow("{{OWNER}}", "Guest")
        self.fake.add(thread(replies=[post("guest-reply", "REVOKED TEXT", 10, author="Guest")]))
        self.fake.accept_then_timeout.add("pm-a")
        self.assertEqual(self.run_watch(), 1)
        sent_id = self.fake.sends[0]["id"]
        self.allow("{{OWNER}}")
        self.fake.accept_then_timeout.clear()
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(self.fake.sends[-1]["id"], sent_id)
        self.assertNotIn("REVOKED TEXT", self.fake.sends[-1]["text"])
        self.assertEqual(len(self.fake.deliveries), 1)
        self.assertNotIn("pending", self.state())

    def test_revocation_keeps_all_surviving_threads_in_one_pending_retry(self):
        self.allow("{{OWNER}}", "Guest")
        self.fake.add(thread("first", anchor="kix.first", replies=[
            post("removed-last", "REVOKED TEXT", 10, author="Guest")]))
        self.fake.add(thread("second", anchor="kix.second"))
        self.fake.accept_then_timeout.add("pm-a")
        self.assertEqual(self.run_watch(), 1)
        sent_id = self.fake.sends[0]["id"]
        self.allow("{{OWNER}}")
        self.fake.accept_then_timeout.clear()
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(self.fake.sends[-1]["id"], sent_id)
        self.assertIn("Thread first,", self.fake.sends[-1]["text"])
        self.assertIn("Thread second,", self.fake.sends[-1]["text"])
        self.assertNotIn("REVOKED TEXT", self.fake.sends[-1]["text"])
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=2)), 0)
        self.assertEqual(len(self.fake.sends), 2)
        self.assertEqual(len(self.fake.deliveries), 1)

    def test_revocation_drops_a_pending_batch_with_no_authorized_entries(self):
        self.allow("Guest")
        self.fake.add(thread(author="Guest"))
        self.fake.fail_sessions.add("pm-a")
        self.assertEqual(self.run_watch(), 1)
        self.allow("{{OWNER}}")
        self.fake.fail_sessions.clear()
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(len(self.fake.sends), 1)
        self.assertNotIn("pending", self.state())

    # Where a thread belongs.

    def test_tabs_that_name_no_pm_go_to_unowned_with_their_title(self):
        self.fake.add(thread("doco.readme", anchor="kix.readme"), tab="readme")
        self.fake.add(thread("doco.template", anchor="kix.template"), tab="template")
        self.assertEqual(self.run_watch(tab="a"), 0)
        self.assertEqual(self.run_watch(tab=None), 0)
        self.assertEqual(self.sessions(), ["boss-session"])
        text = self.fake.sends[0]["text"]
        self.assertIn("User wrote on the hub page README, which names no project manager.", text)
        self.assertIn("User wrote on the hub page template, which names no project manager.", text)

    def test_pm_line_must_be_the_first_nonempty_paragraph(self):
        self.fake.first_line("a", "Some other first line")
        self.fake.text["a"] = ["PM: Agent A, session pm-a. PM Doc"]
        self.fake.add(thread())
        self.assertEqual(self.run_watch(tab="a"), 1)
        self.assertIn("names no PM session", self.errors.getvalue())
        self.assertEqual(self.run_watch(tab=None), 0)
        self.assertEqual(self.sessions(), ["boss-session"])

    def test_pm_line_parse(self):
        def session(first):
            match = watch.PM_LINE.match(first)
            return match.group(2) if match else None
        self.assertEqual(session("PM: Agent A, session fixture-1_a. PM Doc"), "fixture-1_a")
        self.assertEqual(session("PM: Example Assistant, session abc."), "abc")
        self.assertIsNone(session("PM: [Commander], session [session ID]. PM Doc: [PM Doc link]"))
        self.assertIsNone(session("Global Rules"))

    def test_a_tab_that_is_not_in_the_hub_is_an_error(self):
        self.assertEqual(self.run_watch(tab="gone"), 1)
        self.assertIn("Tab gone is not in the hub", self.errors.getvalue())

    def test_a_remembered_tab_that_was_deleted_goes_to_unowned(self):
        value = self.fake.add(thread("doco.d", anchor="kix.d"), tab="b")
        self.run_watch(tab="b")
        del self.fake.placed["kix.d"]
        self.fake.pages = [page for page in self.fake.pages if page[0] != "b"]
        self.reply(value, "doco.d.reply", "Still needed", 30)
        self.assertEqual(self.run_watch(tab=None, now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(self.sessions(), ["pm-b", "boss-session"])

    def test_a_new_pm_session_in_the_first_line_gets_the_next_entry(self):
        value = self.fake.add(thread())
        self.run_watch()
        self.fake.first_line("a", "PM: Agent A, session pm-a-2. PM Doc")
        self.reply(value, "reply", "Next step", 30)
        self.run_watch(now=NOW + timedelta(minutes=1))
        self.assertEqual(self.sessions(), ["pm-a", "pm-a-2"])

    def test_the_current_anchor_wins_over_a_remembered_tab(self):
        value = self.fake.add(thread("doco.m", anchor="kix.m"), tab="a")
        self.run_watch(tab="a")
        self.fake.placed["kix.m"] = "b"
        self.reply(value, "doco.m.reply", "Moved", 30)
        self.run_watch(tab="a", now=NOW + timedelta(minutes=1))
        self.run_watch(tab="b", now=NOW + timedelta(minutes=1))
        self.assertEqual(self.sessions(), ["pm-a", "pm-b"])

    def test_an_entry_goes_out_once_when_its_thread_changes_watcher(self):
        value = self.fake.add(thread("doco.h", anchor="kix.h"))
        self.run_watch(tab="a")                                    # H to the PM
        self.fake.first_line("a", "A page without its PM line")
        self.run_watch(tab=None, now=NOW + timedelta(minutes=1))   # H is not sent again
        self.assertEqual(self.sessions(), ["pm-a"])
        self.reply(value, "doco.h.gap", "Made while the line was gone", 90)
        self.run_watch(tab=None, now=NOW + timedelta(minutes=2))   # G to OldBlue
        self.fake.first_line("a", "PM: Agent A, session pm-a. PM Doc")
        self.run_watch(tab="a", now=NOW + timedelta(minutes=3))    # G is not sent again
        self.assertEqual(self.sessions(), ["pm-a", "boss-session"])
        self.reply(value, "doco.h.next", "And now this", 200)
        self.run_watch(tab="a", now=NOW + timedelta(minutes=4))
        self.assertEqual(self.sessions(), ["pm-a", "boss-session", "pm-a"])

    def test_a_comment_made_during_set_up_reaches_the_pm(self):
        # OldBlue's watcher has not run; the PM's automation starts after the
        # PM wrote its first line, with --start at the start of its set-up.
        self.fake.first_line("a", "A new page")
        self.fake.add(thread(seconds=30))
        self.fake.first_line("a", "PM: Agent A, session pm-a. PM Doc")
        self.assertEqual(self.run_watch(tab="a", start=NOW, now=NOW + timedelta(minutes=2)), 0)
        self.assertEqual(self.sessions(), ["pm-a"])

    # What is new, once.

    def test_send_once_then_quiet(self):
        self.fake.add(thread())
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.run_watch(now=NOW + timedelta(seconds=30)), 0)
        self.assertEqual(self.sessions(), ["pm-a"])
        self.assertEqual(self.seen(), {"doco.a": "doco.a.head"})
        self.assertIn("Sent 1 thread(s) to session pm-a: doco.a", self.errors.getvalue())

    def test_a_new_user_reply_sends_the_whole_thread_once(self):
        value = self.fake.add(thread())
        self.run_watch()
        self.reply(value, "agent-reply", "Agent A: done", 10)
        self.reply(value, "user-reply", "One more thing", 20)
        self.assertEqual(self.run_watch(now=NOW + timedelta(seconds=30)), 0)
        self.assertEqual(len(self.fake.sends), 2)
        for part in ("Please do this", "Agent A, ", "Agent A: done", "One more thing"):
            self.assertIn(part, self.fake.sends[-1]["text"])
        self.assertNotEqual(self.fake.sends[0]["id"], self.fake.sends[1]["id"])
        self.run_watch(now=NOW + timedelta(seconds=45))
        self.assertEqual(len(self.fake.sends), 2)

    def test_a_user_entry_followed_by_an_agent_answer_is_still_sent(self):
        value = self.fake.add(thread())
        self.run_watch()
        self.reply(value, "user-2", "Also this", 20)
        self.reply(value, "agent", "Agent A: done with the first", 25)
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(len(self.fake.sends), 2)
        self.assertIn("Also this", self.fake.sends[-1]["text"])
        self.assertEqual(self.seen(), {"doco.a": "agent"})

    def test_an_agent_entry_is_a_commander_name_and_a_colon(self):
        self.fake.add(thread("agent-root", "Agent A: done", anchor="kix.1"))
        self.fake.add(thread("agent-ended", "Agent B: noted", replies=[post("answer", "Agent B: done", 1)],
                             anchor="kix.2"))
        self.fake.add(thread("user", "Agent A please do this", anchor="kix.3"))
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), ["pm-a"])
        self.assertIn("Thread user,", self.fake.sends[0]["text"])
        self.assertNotIn("Thread agent-", self.fake.sends[0]["text"])
        self.assertEqual(self.seen()["agent-ended"], "answer")

    def test_leading_role_agent_markers_are_skipped_but_body_mentions_are_human(self):
        self.fake.add(thread("marked", "New-Reviewer-agent: done", anchor="kix.1"))
        self.fake.add(thread("human", "Please explain New-Reviewer-agent: and -agent", anchor="kix.2"))
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), ["pm-a"])
        self.assertIn("Thread human,", self.fake.sends[0]["text"])
        self.assertNotIn("Thread marked,", self.fake.sends[0]["text"])
        self.assertEqual(self.seen()["marked"], "marked.head")

    def test_oldblue_label_is_skipped_without_a_send(self):
        self.fake.add(thread("oldblue-reply", "OldBlue: done", anchor="kix.oldblue"))
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), [])
        self.assertIn(["bellox", "commander", "list", "--json"], self.fake.calls)
        self.assertEqual(self.seen(), {"oldblue-reply": "oldblue-reply.head"})

    def test_default_state_is_separate_from_the_original_runtime(self):
        args = watch.parser().parse_args(["--hub", HUB, "--account", "owner@example.invalid", "--unowned"])
        self.assertEqual(args.state_dir, Path.home() / ".local/state/bellox-pm-comments")
        self.assertIn("For OldBlue", watch.parser().format_help())

    def test_first_run_starts_at_start_and_by_default_at_its_own_time(self):
        self.fake.add(thread("old", anchor="kix.old", seconds=-600))
        self.fake.add(thread("new", anchor="kix.new", seconds=0))
        self.run_watch(start=NOW - timedelta(minutes=5))
        self.assertEqual(len(self.fake.sends), 1)
        self.assertIn("Thread new,", self.fake.sends[0]["text"])
        self.assertNotIn("Thread old,", self.fake.sends[0]["text"])
        # An earlier --start does not move a stored start back; a later one
        # moves it forward.
        self.run_watch(start=NOW - timedelta(days=1), now=NOW + timedelta(minutes=1))
        self.assertEqual(self.state()["start"], watch.stamp(NOW - timedelta(minutes=5)))
        self.run_watch(start=NOW + timedelta(seconds=30), now=NOW + timedelta(minutes=1))
        self.assertEqual(self.state()["start"], watch.stamp(NOW + timedelta(seconds=30)))
        self.assertEqual(len(self.fake.sends), 1)
        # Without --start, a first run begins at its own time: no backlog.
        self.assertEqual(self.run_watch(tab="b", start=None, now=NOW + timedelta(minutes=2)), 0)
        self.fake.add(thread("b-old", anchor="kix.b-old"), tab="b")
        self.run_watch(tab="b", start=None, now=NOW + timedelta(minutes=3))
        self.assertEqual(self.state("tab-b")["start"], watch.stamp(NOW + timedelta(minutes=2)))
        self.assertEqual(len(self.fake.sends), 1)

    def test_resolved_threads_are_ignored_until_reopened_with_an_entry(self):
        value = self.fake.add(thread(status="RESOLVED"))
        self.run_watch()
        self.assertEqual(self.fake.sends, [])
        value["status"] = "OPEN"
        self.reply(value, "reopen", "Not done yet", 30)
        self.run_watch(now=NOW + timedelta(minutes=1))
        self.assertEqual(self.sessions(), ["pm-a"])

    def test_deleted_posts_do_not_count(self):
        value = self.fake.add(thread())
        self.run_watch()
        value["replies"] = [post("gone", "", 30, deleted=True)]
        self.run_watch(now=NOW + timedelta(minutes=1))
        self.assertEqual(len(self.fake.sends), 1)

    def test_deleting_the_newest_entry_does_not_send_the_one_before_again(self):
        value = self.fake.add(thread())
        self.run_watch()
        self.reply(value, "newer", "One more", 30)
        self.run_watch(now=NOW + timedelta(minutes=1))
        value["replies"] = [dict(value["replies"][0], deleted=True, content="")]
        self.run_watch(now=NOW + timedelta(minutes=2))
        self.assertEqual(len(self.fake.sends), 2)

    def test_newest_entry_uses_creation_time_not_array_order(self):
        older = post("older", "Agent A: old", 1)
        latest = post("latest", "Please continue", 2)
        self.fake.add(thread(replies=[latest, older]))
        self.run_watch()
        self.assertEqual(self.seen()["doco.a"], "latest")

    def test_one_message_per_run_and_quote_limit(self):
        self.fake.add(thread("x", anchor="kix.x"))
        self.fake.add(thread("y", anchor="kix.y", quote="q" * 300))
        self.run_watch()
        self.assertEqual(len(self.fake.sends), 1)
        text = self.fake.sends[0]["text"]
        self.assertIn('"' + "q" * 200 + '"', text)
        self.assertNotIn("q" * 201, text)
        self.assertTrue(self.fake.sends[0]["id"].startswith("hubc-"))

    def test_messages_stay_under_the_send_limit(self):
        long = "w" * 2048
        replies = [post("r%02d" % number, long, number + 1) for number in range(40)]
        self.fake.add(thread("big", long, replies=replies, anchor="kix.big"))
        for number in range(3):
            self.fake.add(thread("more%d" % number, long, replies=replies[:30], anchor="kix.m%d" % number))
        for minute in range(4):
            self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=minute + 1)), 0)
        self.assertGreater(len(self.fake.sends), 1)
        self.assertTrue(all(len(send["text"]) <= watch.MESSAGE_CHARS for send in self.fake.sends))
        self.assertIn("(10 earlier replies are left out; read them in the hub)", self.fake.sends[0]["text"])
        self.assertEqual(set(self.seen()), {"big", "more0", "more1", "more2"})

    def test_the_quote_is_unescaped(self):
        self.fake.add(thread(quote="Example School &#183; User&#39;s draft &amp; notes"))
        self.run_watch()
        self.assertIn('on the text "Example School · User\'s draft & notes"', self.fake.sends[0]["text"])

    def test_message_exact_text(self):
        self.fake.add(thread())
        self.run_watch()
        self.assertEqual(self.fake.sends[0]["text"],
                         "From the comment watcher, a script. User wrote on your project page Project A.\n\n"
                         'Thread doco.a, on the text "The selected text"\n'
                         "  User, 2026-01-02T12:00:00Z: Please do this\n\n"
                         'Do what the section "Comments on your page" of the bellox-project-manager skill says.\n'
                         "This legacy watcher delivers only: post the answer in this thread yourself. "
                         "Start every agent comment or reply with <role-name>-agent: and a space; "
                         "use dashes between role words (for example Project-A-PM-agent:).\n")

    # Delivery that fails or is uncertain.

    def test_a_failed_send_fails_the_run_and_is_retried_with_the_same_id_without_fallback(self):
        self.fake.add(thread())
        self.fake.fail_sessions.add("pm-a")
        self.assertEqual(self.run_watch(), 1)
        self.assertIn("bellox session send failed", self.errors.getvalue())
        self.assertEqual(self.sessions(), ["pm-a"])
        self.assertEqual(self.seen(), {})
        first = self.fake.sends[0]["id"]
        self.fake.fail_sessions.clear()
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=10)), 0)
        self.assertEqual(self.fake.sends[-1]["id"], first)
        self.assertEqual(self.seen(), {"doco.a": "doco.a.head"})
        self.assertNotIn("pending", self.state())

    def test_a_failed_receipt_or_a_timeout_fails_the_run(self):
        for failure in ("failed_receipts", "timeout_sessions"):
            with self.subTest(failure=failure):
                self.fake = FakeRunner()
                shutil.rmtree(self.root, ignore_errors=True)
                self.fake.add(thread())
                getattr(self.fake, failure).add("pm-a")
                self.errors = io.StringIO()
                self.assertEqual(self.run_watch(), 1)
                self.assertEqual(self.sessions(), ["pm-a"])
                self.assertEqual(self.seen(), {})
                self.assertNotIn("private daemon error", self.errors.getvalue())

    def test_a_message_queued_for_a_stopped_session_counts_as_sent(self):
        self.fake.add(thread())
        self.fake.stopped_sessions.add("pm-a")
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.seen(), {"doco.a": "doco.a.head"})
        self.assertIn("Sent 1 thread(s) to session pm-a (queued; the session is not running): doco.a",
                      self.errors.getvalue())
        self.assertNotIn("private daemon error", self.errors.getvalue())
        self.run_watch(now=NOW + timedelta(minutes=1))
        self.assertEqual(len(self.fake.sends), 1)

    def test_an_accepted_timeout_keeps_its_batch_id_when_another_thread_arrives(self):
        self.fake.add(thread("first", anchor="kix.first"))
        self.fake.accept_then_timeout.add("pm-a")
        self.assertEqual(self.run_watch(), 1)
        original = self.fake.sends[0]["id"]
        self.fake.add(thread("second", anchor="kix.second", seconds=30))
        self.fake.accept_then_timeout.clear()
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(self.fake.sends[-1]["id"], original)
        self.assertNotIn("second", self.seen())
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=2)), 0)
        self.assertEqual(len(self.fake.deliveries), 2)
        self.assertIn("Thread first,", self.fake.deliveries[0]["text"])
        self.assertIn("Thread second,", self.fake.deliveries[1]["text"])
        self.assertNotIn("Thread first,", self.fake.deliveries[1]["text"])
        self.assertEqual(self.seen(), {"first": "first.head", "second": "second.head"})

    def test_an_accepted_timeout_does_not_acknowledge_a_newer_reply(self):
        value = self.fake.add(thread())
        self.fake.accept_then_timeout.add("pm-a")
        self.run_watch()
        self.reply(value, "new-reply", "More work", 10)
        self.fake.accept_then_timeout.clear()
        self.run_watch(now=NOW + timedelta(minutes=1))
        self.assertEqual(self.seen()["doco.a"], "doco.a.head")
        self.assertNotIn("More work", self.fake.sends[-1]["text"])
        self.run_watch(now=NOW + timedelta(minutes=2))
        self.assertEqual(self.seen()["doco.a"], "new-reply")
        self.assertEqual(len(self.fake.deliveries), 2)
        self.assertIn("More work", self.fake.deliveries[-1]["text"])

    def test_an_agent_answer_settles_a_retry_before_a_later_user_reply(self):
        value = self.fake.add(thread())
        self.fake.accept_then_timeout.add("pm-a")
        self.assertEqual(self.run_watch(), 1)
        self.reply(value, "agent-reply", "Agent A: done", 10)
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=1)), 0)
        self.assertEqual(self.seen()["doco.a"], "agent-reply")
        self.assertNotIn("pending", self.state())
        self.assertEqual(len(self.fake.sends), 1)
        self.fake.accept_then_timeout.clear()
        self.reply(value, "user-reply", "Please do the next thing", 90)
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=2)), 0)
        self.assertEqual(self.seen()["doco.a"], "user-reply")
        self.assertIn("Please do the next thing", self.fake.sends[-1]["text"])

    def test_a_batch_that_has_nothing_left_is_dropped(self):
        value = self.fake.add(thread())
        self.fake.fail_sessions.add("pm-a")
        self.run_watch()
        self.assertIn("pending", self.state())
        value["status"] = "RESOLVED"
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=1)), 0)
        self.assertNotIn("pending", self.state())

    # Every run ends, and a dry run changes nothing.

    def test_a_second_run_of_the_same_watcher_skips_without_commands_or_writes(self):
        self.fake.add(thread())
        self.folder.mkdir(parents=True)
        with (self.folder / "tab-a.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.fake.calls, [])
        self.assertEqual(sorted(p.name for p in self.folder.iterdir()), ["tab-a.lock"])
        self.assertIn("skipped", self.errors.getvalue())

    def test_watchers_of_other_tabs_do_not_block_each_other(self):
        self.fake.add(thread())
        self.folder.mkdir(parents=True)
        with (self.folder / "tab-b.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.assertEqual(self.run_watch(tab="a"), 0)
        self.assertEqual(self.sessions(), ["pm-a"])

    def test_every_command_has_a_timeout_and_the_run_has_a_limit(self):
        # The fake runner rejects any child call without a timeout of at most
        # COMMAND_SECONDS (SEND_SECONDS for a send); here the calls also use
        # up the whole run limit.
        self.fake.cost = 7
        self.fake.add(thread())
        with patch.object(watch, "PASS_SECONDS", 15):
            self.assertEqual(self.run_watch(), 1)
        self.assertLessEqual(self.fake.fake_elapsed, 15)
        self.assertIn("timed out", self.errors.getvalue())
        self.assertEqual(self.seen(), {})
        # One command slower than its own limit is stopped.
        self.fake = FakeRunner()
        self.fake.cost = watch.COMMAND_SECONDS + 1
        self.errors = io.StringIO()
        self.assertEqual(self.run_watch(), 1)
        self.assertIn("gwscli timed out", self.errors.getvalue())

    def test_python_work_has_a_wall_clock_alarm_and_a_stop_handler(self):
        with patch.object(watch.signal, "setitimer") as timer:
            self.run_watch()
        self.assertEqual(timer.call_args_list[0].args, (watch.signal.ITIMER_REAL, watch.PASS_SECONDS))
        self.assertEqual(timer.call_args_list[-1].args, (watch.signal.ITIMER_REAL, 0))
        self.assertIs(signal.getsignal(signal.SIGTERM), signal.SIG_DFL)

    def test_a_stopped_run_removes_its_message_file(self):
        self.fake.add(thread(content="PRIVATE COMMENT TEXT"))
        seen_paths = []

        def stop(path):
            seen_paths.append(path)
            os.kill(os.getpid(), signal.SIGTERM)
            time.sleep(1)  # the handler raises before this ends

        self.fake.during_send = stop
        self.assertEqual(self.run_watch(), 1)
        self.assertIn("Run stopped by a signal", self.errors.getvalue())
        self.assertFalse(seen_paths[0].exists())
        self.assertIs(signal.getsignal(signal.SIGTERM), signal.SIG_DFL)
        # A file that a killed run left behind goes at the next run.
        leftover = self.folder / ".message-tab-a-left.txt"
        leftover.write_text("PRIVATE COMMENT TEXT")
        self.fake.during_send = None
        self.assertEqual(self.run_watch(now=NOW + timedelta(minutes=1)), 0)
        self.assertFalse(leftover.exists())

    def test_timeout_reaps_an_exited_group_leader_and_still_kills_live_members(self):
        for live_members in (False, True):
            with self.subTest(live_members=live_members), patch.object(watch.subprocess, "Popen") as popen:
                child = popen.return_value.__enter__.return_value
                child.pid = 123
                child.communicate.side_effect = subprocess.TimeoutExpired("fixture", 1)
                reaped = []
                child.poll.side_effect = lambda: reaped.append(True)

                def kill_group(pid, sig):
                    if not reaped:
                        raise PermissionError("macOS zombie group leader")
                    if not live_members:
                        raise ProcessLookupError()

                with patch.object(watch.os, "killpg", side_effect=kill_group) as killpg:
                    with self.assertRaises(subprocess.TimeoutExpired):
                        watch.run_command(["fixture"], timeout=1)
                    killpg.assert_called_once_with(123, signal.SIGKILL)

    def test_a_real_group_permission_error_is_not_suppressed(self):
        with patch.object(watch.subprocess, "Popen") as popen:
            child = popen.return_value.__enter__.return_value
            child.communicate.side_effect = subprocess.TimeoutExpired("fixture", 1)
            with patch.object(watch.os, "killpg", side_effect=PermissionError("fixture denial")):
                with self.assertRaises(PermissionError):
                    watch.run_command(["fixture"], timeout=1)

    def test_a_child_whose_pipe_is_held_outside_its_group_does_not_hang_the_run(self):
        pid_file = Path(self.temp.name) / "fixture-child.pid"
        child = ("import subprocess, sys; "
                 "from pathlib import Path; "
                 "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'], start_new_session=True); "
                 "Path(sys.argv[1]).write_text(str(p.pid)); "
                 "print('{}')")
        started = time.monotonic()
        try:
            with patch.object(watch, "CLEANUP_SECONDS", 0.5):
                with self.assertRaises(subprocess.TimeoutExpired):
                    watch.run_command([sys.executable, "-c", child, str(pid_file)], timeout=1)
            self.assertLess(time.monotonic() - started, 5)
        finally:
            if pid_file.exists():
                try:
                    os.kill(int(pid_file.read_text()), signal.SIGKILL)
                except ProcessLookupError:
                    pass

    def test_dry_run_lists_what_this_watcher_takes_and_saves_only_the_tabs(self):
        self.fake.add(thread())
        self.assertEqual(self.run_watch(dry=True), 0)
        first = self.output.getvalue()
        self.output = io.StringIO()
        self.assertEqual(self.run_watch(dry=True), 0)
        self.assertEqual(first, self.output.getvalue())
        self.assertIn("Tab a (Project A), PM session pm-a.", first)
        self.assertIn('doco.a, on the text "The selected text": a new entry from User', first)
        self.assertIn("Would send to session pm-a", first)
        self.assertEqual(self.fake.sends, [])
        self.assertEqual(sorted(p.name for p in self.folder.iterdir()), ["hub.json", "hub.lock"])
        self.assertEqual(self.hub(), {"places": {"doco.a": "a"}, "seen": {}})

    def test_dry_run_unowned_does_not_look_up_the_assistant(self):
        self.fake.add(thread("lost", anchor=None), tab=None)
        self.assertEqual(self.run_watch(tab=None, dry=True), 0)
        text = self.output.getvalue()
        self.assertIn("Unowned: the tabs that name no PM (README, Projects, template)", text)
        self.assertIn("lost, on the text", text)
        self.assertIn("no known tab", text)
        self.assertIn("Would send to session <OldBlue>", text)
        self.assertFalse(any(call[:3] == ["bellox", "session", "ensure-assistant"] for call in self.fake.calls))

    def test_dry_run_keeps_the_watcher_state_and_the_sent_record(self):
        value = self.fake.add(thread())
        self.run_watch()
        before, sent = self.files(), self.hub()["seen"]
        self.reply(value, "reply", "More", 30)
        self.fake.add(thread("other", anchor="kix.other"), tab="b")
        self.run_watch(dry=True, now=NOW + timedelta(minutes=1))
        after = self.files()
        for name in ("tab-a.json", "tab-a.lock", "hub.lock"):
            self.assertEqual(after[name], before[name])
        self.assertEqual(self.hub()["seen"], sent)
        self.assertEqual(self.hub()["places"], {"doco.a": "a", "other": "b"})
        self.assertEqual(len(self.fake.sends), 1)

    def test_a_dry_run_records_tabs_so_a_rewrite_right_after_keeps_the_pm(self):
        # The PM's dry run lists a new thread; the page is rewritten before
        # the next real run, which removes the anchored text.
        self.fake.add(thread("doco.fresh", anchor="kix.fresh", seconds=10), tab="a")
        self.assertEqual(self.run_watch(tab="a", dry=True, now=NOW + timedelta(seconds=20)), 0)
        self.assertIn("doco.fresh", self.output.getvalue())
        del self.fake.placed["kix.fresh"]
        for tab in ("a", None):
            self.assertEqual(self.run_watch(tab=tab, now=NOW + timedelta(seconds=60)), 0)
        self.assertEqual(self.sessions(), ["pm-a"])

    def test_after_the_state_is_lost_a_later_start_keeps_old_entries_from_going_out_again(self):
        set_up = NOW - timedelta(days=7)
        for lost in ("folder", "hub.json"):
            with self.subTest(lost=lost):
                self.fake = FakeRunner()
                shutil.rmtree(self.root, ignore_errors=True)
                self.fake.add(thread("doco.old", "A week-old request", seconds=-6 * 86400))
                self.run_watch(start=set_up)
                self.assertEqual(self.sessions(), ["pm-a"])

                def lose():
                    shutil.rmtree(self.folder) if lost == "folder" else (self.folder / "hub.json").unlink()

                lose()   # with the old --start, the entry goes out again
                self.run_watch(start=set_up, now=NOW + timedelta(days=1))
                self.assertEqual(self.sessions(), ["pm-a", "pm-a"])
                lose()   # with --start moved to now, it does not
                self.run_watch(start=NOW + timedelta(days=2), now=NOW + timedelta(days=2))
                self.assertEqual(self.sessions(), ["pm-a", "pm-a"])

    # Bad data, and privacy.

    def test_corrupt_state_is_kept_and_nothing_is_sent(self):
        for name in ("tab-a.json", "hub.json"):
            with self.subTest(name=name):
                self.fake = FakeRunner()
                shutil.rmtree(self.root, ignore_errors=True)
                self.folder.mkdir(parents=True)
                (self.folder / name).write_text("bad JSON")
                self.fake.add(thread())
                self.errors = io.StringIO()
                self.assertEqual(self.run_watch(), 1)
                self.assertEqual((self.folder / name).read_text(), "bad JSON")
                self.assertEqual(self.fake.sends, [])
                self.assertIn("keep it for inspection", self.errors.getvalue())

    def test_invalid_json_from_a_tool_is_an_error_without_its_output(self):
        self.fake.return_invalid = True
        self.assertEqual(self.run_watch(), 1)
        self.assertIn("gwscli returned invalid JSON", self.errors.getvalue())
        self.assertNotIn("private child output", self.errors.getvalue())

    def test_errors_and_state_hold_no_comment_text_account_or_child_output(self):
        self.fake.add(thread(content="PRIVATE COMMENT TEXT"))
        self.fake.fail_sessions.add("pm-a")
        self.run_watch()
        stored = "".join(p.read_text() for p in self.folder.iterdir() if p.suffix == ".json")
        for private in ("PRIVATE COMMENT TEXT", "private comment and token", "secret", "owner@example.invalid"):
            self.assertNotIn(private, self.errors.getvalue())
            self.assertNotIn(private, stored)
        self.assertEqual([p for p in self.folder.iterdir() if p.name.startswith(".message-")], [])

    def test_null_or_missing_fields_are_empty(self):
        def strip(argv, data):
            if argv[:3] != ["gwscli", "docs", "read_doc"]:
                return data
            data = data["content"]
            data["comments"][0]["replies"] = None
            data["comments"][0]["plainTextQuote"] = None
            data["comments"][0]["headPost"]["content"] = None
            data["tabs"][0]["documentTab"] = None
            data["tabs"][0]["childTabs"] = None
            data["tabs"][1]["documentTab"]["body"]["content"][0]["paragraph"]["elements"] = None
            return {"content": data}
        self.fake.add(thread())
        self.fake.transform = strip
        self.assertEqual(self.run_watch(), 0)
        self.assertIn('Thread doco.a, on the text ""', self.fake.sends[0]["text"])
        self.assertIn("  User, 2026-01-02T12:00:00Z: \n", self.fake.sends[0]["text"])
        for document in ({"comments": None, "tabs": None}, {}):
            with self.subTest(document=document):
                self.fake.transform = lambda argv, data: {"content": document} if argv[:3] == ["gwscli", "docs", "read_doc"] else data
                self.assertEqual(self.run_watch(tab=None), 0)

    def test_null_commander_list_is_no_names(self):
        self.fake.add(thread(content="Agent A: looks like an agent"))
        self.fake.transform = lambda argv, data: {} if argv[1:2] == ["commander"] else data
        self.assertEqual(self.run_watch(), 0)
        self.assertEqual(self.sessions(), ["pm-a"])

    # The command line, the one read, and the profile.

    def test_the_one_document_read_requests_comments_through_gwscli(self):
        self.run_watch()
        self.assertEqual(self.fake.calls, [
            ["gwscli", "people", "get_user_profile"],
            ["gwscli", "docs", "read_doc", "--documentId=" + HUB, "--commentsIncluded"],
        ])

    def test_no_selected_account_runs_nothing(self):
        args = self.args()
        args.account = "  "
        self.assertEqual(watch.run(args, runner=self.fake, now=lambda: NOW,
                                  output=self.output, errors=self.errors), 1)
        self.assertEqual(self.fake.calls, [])

    def test_wrong_or_missing_account_never_reads_the_hub_or_sends(self):
        for profile in ({}, {"emailAddress": None}, {"emailAddress": "stranger@example.invalid"}):
            with self.subTest(profile=profile):
                self.fake = FakeRunner()
                self.fake.add(thread())
                self.fake.transform = lambda argv, data: profile if argv[1:3] == ["people", "get_user_profile"] else data
                self.assertEqual(self.run_watch(), 1)
                self.assertEqual(self.fake.calls, [["gwscli", "people", "get_user_profile"]])
                self.assertEqual(self.fake.sends, [])
                self.assertNotIn("stranger@example.invalid", self.errors.getvalue())

    def test_selected_account_comparison_ignores_case_and_outer_space(self):
        self.fake.add(thread())
        args = self.args()
        args.account = " OWNER@EXAMPLE.INVALID "
        self.assertEqual(watch.run(args, runner=self.fake, now=lambda: NOW,
                                  output=self.output, errors=self.errors), 0)
        self.assertEqual(self.sessions(), ["pm-a"])

    def test_invalid_document_wrapper_never_sends(self):
        for response in ({}, {"content": None}, {"content": []}, {"content": "private text"}):
            with self.subTest(response=response):
                self.fake = FakeRunner()
                self.fake.add(thread())
                self.fake.transform = lambda argv, data: response if argv[1:3] == ["docs", "read_doc"] else data
                self.assertEqual(self.run_watch(), 1)
                self.assertEqual(self.fake.sends, [])
                self.assertNotIn("private text", self.errors.getvalue())

    def test_google_failure_never_sends_or_exposes_output(self):
        fake = self.fake
        self.fake.add(thread())
        def fail_document(argv, timeout, input=None):
            if argv[1:3] == ["docs", "read_doc"]:
                return subprocess.CompletedProcess(argv, 1, b"private document", b"private error")
            return fake(argv, timeout, input)
        self.assertEqual(watch.run(self.args(), runner=fail_document, now=lambda: NOW,
                                  output=self.output, errors=self.errors), 1)
        self.assertEqual(fake.sends, [])
        self.assertNotIn("private", self.errors.getvalue())

    def test_profile_is_loaded_for_the_gwscli_call_only(self):
        self.fake.add(thread())
        self.fake.cost = watch.COMMAND_SECONDS + 1
        self.assertEqual(self.run_watch(extra=["--profile", "~/fixture-profile"]), 1)
        self.assertIn("gwscli timed out", self.errors.getvalue())
        self.fake.cost = 0
        self.assertEqual(self.run_watch(extra=["--profile", "~/fixture-profile"]), 0)
        self.assertEqual(self.fake.profiles, [str(Path.home() / "fixture-profile")] * 3)
        self.assertTrue(all(call[0] == "/bin/bash" for call in self.fake.calls if "gwscli" in call))
        self.assertTrue(all(call[0] == "bellox" for call in self.fake.calls if "gwscli" not in call))
        self.assertEqual(self.sessions(), ["pm-a"])

    def test_profile_gives_a_real_gwscli_child_its_variable_and_hides_its_output(self):
        # Real bash, a fixture profile and a fixture gwscli; no Google call.
        folder = Path(self.temp.name) / "bin"
        folder.mkdir()
        gwscli = folder / "gwscli"
        gwscli.write_text("#!" + sys.executable + "\n"
                       "import json, os, sys\n"
                       "if os.environ.get('WATCHER_FIXTURE_KEY') != 'fixture-value':\n"
                       "    sys.exit('keyring is locked')\n"
                       "if sys.argv[1:3] == ['people', 'get_user_profile']:\n"
                       "    print(json.dumps({'emailAddress': 'owner@example.invalid', 'name': 'User'}))\n"
                       "else:\n"
                       "    print(json.dumps({'content': {'comments': [], 'tabs': []}}))\n")
        gwscli.chmod(0o755)
        profile = Path(self.temp.name) / "profile with space's.sh"
        profile.write_text("export WATCHER_FIXTURE_KEY=fixture-value\n"
                           "echo profile stdout must be hidden\n"
                           "echo profile stderr must be hidden >&2\n")
        with patch.dict(os.environ, {"PATH": str(folder) + os.pathsep + os.environ.get("PATH", "")}):
            os.environ.pop("WATCHER_FIXTURE_KEY", None)
            for extra, code in (((), 1), (("--profile", str(profile)), 0)):
                self.output, self.errors = io.StringIO(), io.StringIO()
                result = watch.run(self.args(tab=None, dry=True, extra=extra), output=self.output, errors=self.errors)
                self.assertEqual(result, code, self.errors.getvalue())
                self.assertNotIn("hidden", self.output.getvalue() + self.errors.getvalue())
                self.assertNotIn("keyring is locked", self.errors.getvalue())
        self.assertIn("Open threads: 0", self.output.getvalue())

    def test_times_with_any_fraction_and_zone(self):
        for value in ("2026-01-02T12:00:00Z", "2026-01-02T12:00:00.5Z", "2026-01-02T12:00:00.123Z",
                      "2026-01-02T12:00:00.123456789Z", "2026-01-02T07:00:00-05:00"):
            self.assertEqual(watch.parse_time(value).replace(microsecond=0), NOW)
        for value in ("2026-01-02", "yesterday", "", None):
            with self.assertRaises(ValueError):
                watch.parse_time(value)

    def test_command_line(self):
        help_text = watch.parser().format_help()
        for option in ("--tab", "--unowned", "--start", "--dry-run", "--state-dir", "--profile"):
            self.assertIn(option, help_text)
        base = ["--hub", HUB, "--account", "owner@example.invalid"]
        for argv in (base, base + ["--tab", "a", "--unowned"], base + ["--tab", "../x"],
                     base + ["--tab", ".hidden"], base + ["--unowned", "--start", "soon"],
                     ["--hub", "../x", "--account", "a", "--unowned"]):
            with self.subTest(argv=argv), patch("sys.stderr", io.StringIO()):
                with self.assertRaises(SystemExit):
                    watch.parser().parse_args(argv)
        parsed = watch.parser().parse_args(base + ["--tab", "t.fixture-tab"])
        self.assertEqual(parsed.tab, "t.fixture-tab")


if __name__ == "__main__":
    unittest.main()
