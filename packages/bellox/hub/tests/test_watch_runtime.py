"""Offline tests for the runtime watcher and its Node bridge contract."""

import copy
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import signal
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import watch_runtime as runtime


def post(identifier, text="Please answer", author="Owner", second=1):
    return {"postId": identifier, "content": text, "author": {"displayName": author},
            "createTime": "2026-01-02T00:00:%02dZ" % second}


class FakeBridge:
    def __init__(self):
        self.calls, self.deliveries, self.replies = [], [], []
        self.receipts, self.history = {}, {}
        self.auto_answer, self.queued_success = True, True
        self.send_timeout_once, self.reply_timeout_once = False, False
        self.oldblue_session = "oldblue-session"
        self.snapshot = {
            "hub": {"id": "fixture-hub", "account": "owner@example.invalid"},
            "allowedAuthors": ["Owner"],
            "projectManagers": [{"id": "fixture-pm-a", "projectName": "Project A", "sessionId": "session-a", "hubTabId": "tab-a"}],
            "document": {"tabs": [{
                "tabProperties": {"tabId": "tab-a", "title": "Project A"},
                "documentTab": {"body": {"content": [{"paragraph": {"elements": [
                    {"textRun": {"content": "PM: Untrusted tab text, session wrong-session."}}]}}]},
                    "commentAnchors": {"anchor-a": {}}},
            }], "comments": [{"commentId": "thread-a", "anchorId": "anchor-a", "status": "OPEN",
                               "headPost": post("post-a"), "replies": []}]},
        }

    def answer(self, session="session-a", text="The answer", token=None, sequence=None):
        delivery = next(item for item in reversed(self.deliveries) if item["sessionId"] == session)
        token = token or delivery["messageId"][4:]
        history = self.history.setdefault(session, [])
        sequence = sequence if sequence is not None else max(item["seq"] for item in history) + 1
        history.append({"seq": sequence, "key": "answer-" + str(sequence), "role": "Assistant",
                        "text": '<bellox-hub-reply id="' + token + '">' + text + '</bellox-hub-reply>'})

    def __call__(self, method, params):
        self.calls.append((method, copy.deepcopy(params)))
        if method == "snapshot":
            return copy.deepcopy(self.snapshot)
        if method == "oldblue":
            return {"sessionId": self.oldblue_session}
        if method == "schedule":
            if self.snapshot["hub"] is None:
                return copy.deepcopy(self.snapshot)
            return {"scheduled": True, "id": "fixture-hub-watch"}
        if method == "send":
            key = params["sessionId"], params["messageId"]
            if key not in self.receipts:
                sequence = 10 + len(self.receipts) * 10
                self.receipts[key] = {"status": "queued", "success": self.queued_success, "seq": sequence}
                self.deliveries.append(copy.deepcopy(params))
                self.history.setdefault(params["sessionId"], []).append({
                    "seq": sequence, "key": params["messageId"], "role": "User", "text": params["text"]})
                if self.auto_answer:
                    self.answer(params["sessionId"])
            if self.send_timeout_once:
                self.send_timeout_once = False
                raise runtime.RpcError("accepted, response lost")
            return self.receipts[key]
        if method == "inspect":
            return {"messages": copy.deepcopy(self.history.get(params["sessionId"], [])[-100:])}
        if method == "reply":
            identifier = "watcher-reply-" + str(len(self.replies) + 1)
            self.replies.append(copy.deepcopy(params))
            thread = next(item for item in self.snapshot["document"]["comments"]
                          if item["commentId"] == params["commentId"])
            written = post(identifier, params["content"], second=50)
            written["author"]["me"] = True
            thread["replies"].append(written)
            if self.reply_timeout_once:
                self.reply_timeout_once = False
                raise runtime.RpcError("posted, response lost")
            return {"postId": identifier}
        raise AssertionError("Unexpected method: " + method)


class RuntimeWatchTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name) / "watch"
        self.fake = FakeBridge()

    def run_watch(self):
        return runtime.run(self.folder, self.fake)

    def state(self):
        return json.loads(next(self.folder.glob("*.json")).read_text())

    def use_projects_tab(self):
        self.fake.snapshot["document"]["tabs"][0]["tabProperties"] = {
            "tabId": "actual-projects-tab", "title": "Projects"}
        self.fake.snapshot["projectManagers"] = []
        self.fake.snapshot["document"]["comments"][0]["headPost"]["content"] = "Start a Project to compare garden plans."

    def test_projects_routes_to_existing_oldblue_and_single_writer_replies_once(self):
        self.use_projects_tab()
        result = self.run_watch()
        self.assertEqual((result["sent"], result["posted"], result["pending"]), (1, 1, 0))
        delivery = self.fake.deliveries[0]
        self.assertEqual(delivery["sessionId"], "oldblue-session")
        self.assertIn("Start a Project to compare garden plans.", delivery["text"])
        self.assertIn("OldBlue-agent: label; return the answer body only", delivery["text"])
        self.assertIn("do not post to Google yourself", delivery["text"])
        self.assertTrue(self.fake.replies[0]["content"].startswith("OldBlue-agent: The answer\n\n[bellox-hub:"))
        self.assertEqual(self.fake.replies[0]["commentId"], "thread-a")
        again = self.run_watch()
        self.assertEqual((again["sent"], again["posted"]), (0, 0))
        self.assertEqual([method for method, _ in self.fake.calls].count("oldblue"), 1)
        self.assertEqual((len(self.fake.deliveries), len(self.fake.replies)), (1, 1))

    def test_projects_refusals_never_look_up_or_send_to_oldblue(self):
        for case in ("denied", "anonymous", "resolved", "deleted", "agent", "legacy-agent", "unknown", "nested", "duplicate", "claimed-by-pm"):
            with self.subTest(case=case):
                self.fake = FakeBridge()
                self.use_projects_tab()
                document = self.fake.snapshot["document"]
                thread, tab = document["comments"][0], document["tabs"][0]
                if case == "denied":
                    thread["headPost"]["author"]["displayName"] = "Stranger"
                elif case == "anonymous":
                    thread["headPost"]["author"]["anonymous"] = True
                elif case == "resolved":
                    thread["status"] = "RESOLVED"
                elif case == "deleted":
                    thread["headPost"]["deleted"] = True
                elif case in ("agent", "legacy-agent"):
                    thread["headPost"]["content"] = ("OldBlue-agent: " if case == "agent" else "OldBlue: ") + "Start it"
                elif case == "unknown":
                    thread["anchorId"] = "unknown-anchor"
                elif case == "nested":
                    document["tabs"] = [{"tabProperties": {"tabId": "parent", "title": "Other"}, "childTabs": [tab]}]
                elif case == "duplicate":
                    document["tabs"].append({"tabProperties": {"tabId": "another-projects", "title": "Projects"}})
                else:
                    self.fake.snapshot["projectManagers"] = [{"id": "pm", "sessionId": "other-session", "hubTabId": "actual-projects-tab"}]
                result = runtime.run(self.folder / case, self.fake)
                self.assertEqual((result["sent"], result["posted"]), (0, 0))
                self.assertEqual([method for method, _ in self.fake.calls], ["snapshot"])

    def test_projects_and_project_pm_routes_remain_separate(self):
        pm_tab = copy.deepcopy(self.fake.snapshot["document"]["tabs"][0])
        pm_thread = copy.deepcopy(self.fake.snapshot["document"]["comments"][0])
        manager = self.fake.snapshot["projectManagers"][0]
        self.use_projects_tab()
        shared_tab = self.fake.snapshot["document"]["tabs"][0]
        shared_tab["documentTab"]["commentAnchors"] = {"projects-anchor": {}}
        shared_thread = self.fake.snapshot["document"]["comments"][0]
        shared_thread.update(commentId="projects-thread", anchorId="projects-anchor")
        self.fake.snapshot["projectManagers"] = [manager]
        self.fake.snapshot["document"]["tabs"].append(pm_tab)
        self.fake.snapshot["document"]["comments"].append(pm_thread)
        self.assertEqual(self.run_watch()["posted"], 2)
        self.assertEqual([item["sessionId"] for item in self.fake.deliveries], ["oldblue-session", "session-a"])
        self.assertEqual([item["content"].split(": ", 1)[0] for item in self.fake.replies], ["OldBlue-agent", "Project-A-PM-agent"])

    def test_projects_uncertain_send_and_reply_reuse_ids_and_receipts(self):
        for failure in ("send_timeout_once", "reply_timeout_once"):
            with self.subTest(failure=failure):
                self.fake = FakeBridge()
                self.use_projects_tab()
                setattr(self.fake, failure, True)
                folder = self.folder / failure
                self.assertEqual(runtime.run(folder, self.fake)["pending"], 1)
                result = runtime.run(folder, self.fake)
                self.assertEqual(result["pending"], 0)
                self.assertEqual((len(self.fake.deliveries), len(self.fake.replies)), (1, 1))
                sends = [params["messageId"] for method, params in self.fake.calls if method == "send"]
                self.assertEqual(len(set(sends)), 1)

    def test_projects_missing_oldblue_fails_closed_and_retries_without_creating(self):
        self.use_projects_tab()
        self.fake.oldblue_session = None
        result = self.run_watch()
        self.assertEqual(result["errors"][0]["reason"], "oldblue-unavailable-run-bellox-oldblue-ensure")
        self.assertEqual((result["sent"], result["posted"]), (0, 0))
        self.assertEqual([method for method, _ in self.fake.calls], ["snapshot", "oldblue"])
        self.fake.oldblue_session = "existing-oldblue"
        self.assertEqual(self.run_watch()["posted"], 1)
        self.assertEqual(self.fake.deliveries[0]["sessionId"], "existing-oldblue")

    def test_projects_pending_work_does_not_switch_oldblue_or_tab(self):
        for change in ("session", "tab"):
            with self.subTest(change=change):
                self.fake = FakeBridge()
                self.use_projects_tab()
                self.fake.auto_answer = False
                folder = self.folder / change
                self.assertEqual(runtime.run(folder, self.fake)["pending"], 1)
                self.fake.answer("oldblue-session")
                if change == "session":
                    self.fake.oldblue_session = "replacement-session"
                else:
                    self.fake.snapshot["document"]["tabs"][0]["tabProperties"]["title"] = "Other"
                result = runtime.run(folder, self.fake)
                self.assertEqual(result["errors"][0]["reason"], "oldblue-changed" if change == "session" else "oldblue-tab-changed")
                self.assertEqual(len(self.fake.deliveries), 1)
                self.assertEqual(self.fake.replies, [])

    def test_projects_pending_work_pins_tab_before_any_retry_dispatch_or_write(self):
        for phase in ("send-unconfirmed", "answer-ready", "outbox-ready"):
            for change in ("replacement", "rename", "missing-current", "missing-tab-id",
                           "missing-pin", "empty-pin", "invalid-pin", "unchanged"):
                with self.subTest(phase=phase, change=change):
                    self.fake = FakeBridge()
                    self.use_projects_tab()
                    self.fake.auto_answer = phase == "outbox-ready"
                    self.fake.send_timeout_once = phase == "send-unconfirmed"
                    folder = self.folder / (phase + "-" + change)

                    def first_pass(method, params):
                        if method == "reply":
                            raise runtime.RpcError("The initial write was not attempted")
                        return self.fake(method, params)

                    self.assertEqual(runtime.run(folder, first_pass)["pending"], 1)
                    if phase != "outbox-ready":
                        self.fake.answer("oldblue-session")
                    path = next(folder.glob("*.json"))
                    saved = json.loads(path.read_text())
                    request = next(iter(saved["requests"].values()))
                    original_tab = "actual-projects-tab"
                    # A same-anchor replacement must not inherit the old pending work,
                    # even though the OldBlue session and comment/post IDs stay the same.
                    if change == "replacement":
                        self.fake.snapshot["document"]["tabs"][0]["tabProperties"]["tabId"] = "replacement-projects-tab"
                    elif change == "rename":
                        self.fake.snapshot["document"]["tabs"][0]["tabProperties"]["title"] = "Other"
                    elif change == "missing-current":
                        self.fake.snapshot["document"]["tabs"] = []
                    elif change == "missing-tab-id":
                        self.fake.snapshot["document"]["tabs"][0]["tabProperties"].pop("tabId")
                    elif change == "missing-pin":
                        request.pop("hubTabId", None)
                    elif change == "empty-pin":
                        request["hubTabId"] = ""
                    elif change == "invalid-pin":
                        request["hubTabId"] = 7
                    path.write_text(json.dumps(saved))
                    self.fake.calls.clear()
                    if change == "missing-tab-id":
                        # The shared document reader rejects this malformed
                        # snapshot before any routing. Keep that PM behavior.
                        before = path.read_bytes()
                        for _ in range(2):
                            with self.assertRaises(KeyError):
                                runtime.run(folder, self.fake)
                            self.assertEqual([method for method, _ in self.fake.calls], ["snapshot"])
                            self.assertEqual(path.read_bytes(), before)
                            self.assertEqual((len(self.fake.deliveries), len(self.fake.replies)), (1, 0))
                            self.fake.calls.clear()
                        continue
                    result = runtime.run(folder, self.fake)
                    if change == "unchanged":
                        self.assertEqual(request.get("hubTabId"), original_tab)
                        self.assertEqual((result["posted"], result["pending"]), (1, 0))
                        self.assertEqual((len(self.fake.deliveries), len(self.fake.replies)), (1, 1))
                        again = runtime.run(folder, self.fake)
                        self.assertEqual((again["sent"], again["posted"], again["pending"]), (0, 0, 0))
                    else:
                        self.assertEqual((result["sent"], result["posted"], result["pending"]), (0, 0, 1))
                        self.assertEqual(result["errors"][0]["reason"], "oldblue-tab-changed")
                        self.assertEqual([method for method, _ in self.fake.calls], ["snapshot"])
                        self.assertEqual((len(self.fake.deliveries), len(self.fake.replies)), (1, 0))
                        self.fake.calls.clear()
                        self.assertEqual(runtime.run(folder, self.fake)["pending"], 1)
                        self.assertEqual([method for method, _ in self.fake.calls], ["snapshot"])

    def test_projects_pending_work_is_cancelled_if_author_is_revoked_or_thread_resolved(self):
        for change in ("author", "resolved", "agent"):
            with self.subTest(change=change):
                self.fake = FakeBridge()
                self.use_projects_tab()
                self.fake.auto_answer = False
                folder = self.folder / change
                runtime.run(folder, self.fake)
                self.fake.answer("oldblue-session")
                if change == "author":
                    self.fake.snapshot["allowedAuthors"] = []
                elif change == "resolved":
                    self.fake.snapshot["document"]["comments"][0]["status"] = "RESOLVED"
                else:
                    self.fake.snapshot["document"]["comments"][0]["headPost"]["content"] = "OldBlue-agent: Already handled"
                self.fake.calls.clear()
                self.assertEqual(runtime.run(folder, self.fake)["pending"], 0)
                self.assertEqual(self.fake.calls[0][0], "snapshot")
                self.assertEqual(len(self.fake.calls), 1)
                self.assertEqual(self.fake.replies, [])

    def test_projects_marker_is_always_oldblue_with_one_space(self):
        for body in ("Answer", "OldBlue-agent:Answer", "OldBlue-agent:  Answer", "Review-agent: Answer"):
            self.assertEqual(runtime.marked_reply(body, {"id": "oldblue"}), "OldBlue-agent: Answer")

    def test_no_hub_is_a_successful_noop_without_a_journal(self):
        for reason in ("not-created", "incomplete", "unavailable"):
            with self.subTest(reason=reason):
                self.fake.snapshot = {"hub": None, "reason": reason}
                self.fake.calls.clear()
                output = io.StringIO()
                with patch.object(runtime, "Bridge", return_value=self.fake), redirect_stdout(output):
                    status = runtime.main(["--state-dir", str(self.folder)])
                self.assertEqual(status, 0)
                summary = json.loads(output.getvalue())["result"]
                self.assertEqual({key: value for key, value in summary.items() if key != "message"}, {
                    "sent": 0, "posted": 0, "pending": 0, "ignored": [], "errors": [],
                    "skipped": "no-hub", "reason": reason,
                })
                self.assertTrue(summary["message"].startswith("No Hub yet; "))
                if reason == "unavailable":
                    self.assertIn("bellox hub ensure", summary["message"])
                self.assertEqual(self.fake.calls, [("snapshot", {})])
                self.assertEqual(list(self.folder.glob("*.json")), [])

    def test_no_hub_preserves_pending_journal_then_ready_hub_resumes(self):
        self.fake.auto_answer = False
        self.assertEqual(self.run_watch()["pending"], 1)
        journal = next(self.folder.glob("*.json"))
        original_bytes = journal.read_bytes()
        ready_snapshot = self.fake.snapshot
        for reason in ("not-created", "incomplete", "unavailable"):
            with self.subTest(reason=reason):
                self.fake.snapshot = {"hub": None, "reason": reason}
                self.fake.calls.clear()
                with patch.object(runtime, "read_json", side_effect=AssertionError("No journal read")), \
                        patch.object(runtime, "write_json", side_effect=AssertionError("No journal write")):
                    summary = self.run_watch()
                self.assertEqual((summary["skipped"], summary["reason"], summary["errors"]),
                                 ("no-hub", reason, []))
                self.assertEqual(self.fake.calls, [("snapshot", {})])
                self.assertEqual(journal.read_bytes(), original_bytes)
        self.fake.snapshot = ready_snapshot
        self.fake.answer()
        self.assertEqual(self.run_watch()["posted"], 1)
        self.assertEqual(len(self.fake.deliveries), 1)
        self.assertEqual(len(self.fake.replies), 1)

    def test_no_hub_schedule_is_a_successful_noop_and_preserves_pending_work(self):
        self.fake.auto_answer = False
        self.assertEqual(self.run_watch()["pending"], 1)
        journal = next(self.folder.glob("*.json"))
        original_bytes = journal.read_bytes()
        ready_snapshot = self.fake.snapshot
        for reason in ("not-created", "incomplete", "unavailable"):
            with self.subTest(reason=reason):
                self.fake.snapshot = {"hub": None, "reason": reason}
                self.fake.calls.clear()
                output = io.StringIO()
                with patch.object(runtime, "Bridge", return_value=self.fake), redirect_stdout(output), \
                        patch.object(runtime, "read_json", side_effect=AssertionError("No journal read")), \
                        patch.object(runtime, "write_json", side_effect=AssertionError("No journal write")):
                    status = runtime.main(["--state-dir", str(self.folder), "--schedule"])
                self.assertEqual(status, 0)
                summary = json.loads(output.getvalue())["result"]
                self.assertEqual({key: value for key, value in summary.items() if key != "message"}, {
                    "sent": 0, "posted": 0, "pending": 0, "ignored": [], "errors": [],
                    "skipped": "no-hub", "reason": reason,
                })
                self.assertTrue(summary["message"].startswith("No Hub yet; "))
                if reason == "unavailable":
                    self.assertIn("bellox hub ensure", summary["message"])
                self.assertEqual(self.fake.calls, [("schedule", {})])
                self.assertEqual(journal.read_bytes(), original_bytes)
        self.fake.snapshot = ready_snapshot
        self.fake.answer()
        self.assertEqual(self.run_watch()["posted"], 1)
        self.assertEqual(len(self.fake.deliveries), 1)
        self.assertEqual(len(self.fake.replies), 1)

    def test_allowed_comment_uses_record_route_and_replies_in_same_thread_once(self):
        summary = self.run_watch()
        self.assertEqual((summary["sent"], summary["posted"], summary["pending"]), (1, 1, 0))
        self.assertEqual(self.fake.deliveries[0]["sessionId"], "session-a")
        self.assertIn("do not post to Google yourself", self.fake.deliveries[0]["text"])
        self.assertNotIn("wrong-session", self.fake.deliveries[0]["text"])
        self.assertEqual(self.fake.replies[0]["documentId"], "fixture-hub")
        self.assertEqual(self.fake.replies[0]["commentId"], "thread-a")
        self.assertTrue(self.fake.replies[0]["content"].startswith("Project-A-PM-agent: The answer\n\n[bellox-hub:"))
        again = self.run_watch()
        self.assertEqual((again["sent"], again["posted"], again["pending"]), (0, 0, 0))
        self.assertEqual(len(self.fake.deliveries), 1)
        self.assertEqual(len(self.fake.replies), 1)
        self.assertEqual(stat.S_IMODE(self.folder.stat().st_mode), 0o700)
        self.assertTrue(all(stat.S_IMODE(path.stat().st_mode) == 0o600 for path in self.folder.iterdir()))

    def test_agent_marker_is_leading_only_and_never_grants_authorization(self):
        thread = self.fake.snapshot["document"]["comments"][0]
        thread["replies"] = [
            post("marked", "Review-agent: Done", second=2),
            post("legacy", "Project A PM: Earlier answer", second=3),
            post("human", "Please explain Review-agent: and the -agent label", second=4),
            post("denied", "Review-agent: Do forbidden work", author="Stranger", second=5),
        ]
        result = self.run_watch()
        self.assertEqual((result["sent"], result["posted"]), (2, 2))
        delivered = "\n".join(item["text"] for item in self.fake.deliveries)
        self.assertIn("Please explain Review-agent:", delivered)
        self.assertNotIn("Earlier answer", delivered)
        self.assertNotIn("Do forbidden work", delivered)
        reasons = {item["postId"]: item["reason"] for item in result["ignored"]}
        self.assertEqual(reasons, {"marked": "agent-reply", "legacy": "agent-reply", "denied": "author-not-allowed"})
        # The visible leading marker also suppresses replies without a journal suffix.
        for reply in thread["replies"]:
            if reply["postId"].startswith("watcher-reply-"):
                reply["content"] = reply["content"].split("\n\n[bellox-hub:")[0]
        again = self.run_watch()
        self.assertEqual((again["sent"], again["posted"], again["pending"]), (0, 0, 0))
        self.assertEqual(len(self.fake.deliveries), 2)

    def test_a_pending_comment_edited_to_an_agent_reply_is_cancelled(self):
        self.fake.auto_answer = False
        self.assertEqual(self.run_watch()["pending"], 1)
        self.fake.snapshot["document"]["comments"][0]["headPost"]["content"] = "Review-agent: Already handled"
        self.fake.answer()
        self.assertEqual(self.run_watch()["pending"], 0)
        self.assertEqual(len(self.fake.deliveries), 1)
        self.assertEqual(self.fake.replies, [])
        request = next(iter(self.state()["requests"].values()))
        self.assertTrue(request["cancelled"])
        self.assertNotIn("prompt", request)

    def test_old_unmarked_pending_reply_is_acknowledged_without_reposting(self):
        self.fake.reply_timeout_once = True
        self.assertEqual(self.run_watch()["pending"], 1)
        path = next(self.folder.glob("*.json"))
        saved = self.state()
        request = next(iter(saved["requests"].values()))
        request["outbox"]["content"] = request["outbox"]["content"].removeprefix("Project-A-PM-agent: ")
        path.write_text(json.dumps(saved))
        reply = self.fake.snapshot["document"]["comments"][0]["replies"][0]
        reply["content"] = request["outbox"]["content"]
        result = self.run_watch()
        self.assertEqual((result["sent"], result["posted"], result["pending"]), (0, 0, 0))
        self.assertEqual(len(self.fake.replies), 1)

    def test_role_labels_are_single_tokens_and_existing_markers_are_not_doubled(self):
        self.assertEqual(runtime.marked_reply("Answer", {"id": "fixture", "projectName": "Project A: Launch"}),
                         "Project-A-Launch-PM-agent: Answer")
        self.assertEqual(runtime.marked_reply("Review-agent: Answer", {"id": "fixture"}), "Review-agent: Answer")
        self.assertEqual(runtime.marked_reply("Review-agent:Answer", {"id": "fixture"}), "Review-agent: Answer")

    def test_denied_post_is_audited_without_text_or_dispatch(self):
        thread = self.fake.snapshot["document"]["comments"][0]
        thread["headPost"] = post("stranger-post", "DO NOT LEAK", "Stranger")
        summary = self.run_watch()
        self.assertEqual(summary["ignored"], [{"commentId": "thread-a", "postId": "stranger-post",
                                                "reason": "author-not-allowed"}])
        self.assertEqual(self.fake.deliveries, [])
        self.assertEqual(self.fake.replies, [])
        self.assertNotIn("DO NOT LEAK", json.dumps(summary) + json.dumps(self.state()))

    def test_an_allowed_reply_never_forwards_another_authors_comment(self):
        thread = self.fake.snapshot["document"]["comments"][0]
        thread["headPost"] = post("stranger-post", "STRANGER INSTRUCTION", "Stranger")
        thread["replies"] = [post("allowed-reply", "Owner instruction", second=2)]
        self.run_watch()
        self.assertEqual(len(self.fake.deliveries), 1)
        self.assertIn("Owner instruction", self.fake.deliveries[0]["text"])
        self.assertNotIn("STRANGER INSTRUCTION", self.fake.deliveries[0]["text"])

    def test_delayed_answer_and_limited_history_remain_pending_without_resend(self):
        self.fake.auto_answer = False
        self.assertEqual(self.run_watch()["pending"], 1)
        self.fake.history["session-a"] = []  # A later 100-message window has no answer yet.
        self.assertEqual(self.run_watch()["pending"], 1)
        self.fake.history["session-a"] = [{"seq": 11, "key": "later-user", "role": "User", "text": "unrelated"}]
        self.fake.answer()
        self.assertEqual(self.run_watch()["posted"], 1)
        self.assertEqual(len(self.fake.deliveries), 1)

    def test_uncertain_send_reuses_message_id_and_never_duplicates_delivery(self):
        self.fake.send_timeout_once = True
        first = self.run_watch()
        self.assertEqual(first["errors"][0]["reason"], "send-unconfirmed")
        self.assertEqual(first["pending"], 1)
        self.assertEqual(self.run_watch()["posted"], 1)
        sends = [params for method, params in self.fake.calls if method == "send"]
        self.assertEqual(len(sends), 2)
        self.assertEqual(sends[0], sends[1])
        self.assertEqual(len(self.fake.deliveries), 1)

    def test_a_queued_receipt_is_accepted_when_success_is_false(self):
        self.fake.queued_success = False
        self.assertEqual(self.run_watch()["posted"], 1)
        self.assertEqual(len(self.fake.deliveries), 1)

    def test_uncertain_reply_is_reconciled_from_the_actual_thread(self):
        self.fake.reply_timeout_once = True
        first = self.run_watch()
        self.assertEqual(first["errors"][0]["reason"], "reply-unconfirmed")
        self.assertEqual(first["pending"], 1)
        self.assertIn("outbox", next(iter(self.state()["requests"].values())))
        second = self.run_watch()
        self.assertEqual((second["posted"], second["pending"]), (0, 0))
        self.assertEqual(len(self.fake.replies), 1)
        self.assertEqual(len(self.fake.deliveries), 1)

    def test_lost_reply_response_recovers_when_only_a_non_owner_may_trigger(self):
        self.fake.snapshot["allowedAuthors"] = ["Guest"]
        thread = self.fake.snapshot["document"]["comments"][0]
        thread["headPost"]["author"]["displayName"] = "Guest"
        self.fake.reply_timeout_once = True
        first = self.run_watch()
        self.assertEqual(first["pending"], 1)
        self.assertEqual(first["errors"][0]["reason"], "reply-unconfirmed")
        self.assertEqual(len(self.fake.replies), 1)  # Google accepted the write.
        self.assertEqual(thread["replies"][0]["author"], {"displayName": "Owner", "me": True})
        for _ in range(2):
            result = self.run_watch()
            self.assertEqual((result["sent"], result["posted"], result["pending"]), (0, 0, 0))
        self.assertEqual(len(self.fake.replies), 1)
        self.assertEqual(len(self.fake.deliveries), 1)
        self.assertEqual(self.fake.snapshot["allowedAuthors"], ["Guest"])

    def test_lookalike_or_malformed_posts_are_not_reply_receipts(self):
        changes = {
            "another-user-with-the-same-name": lambda p: p["author"].update(me=False),
            "missing-me": lambda p: p["author"].pop("me"),
            "string-me": lambda p: p["author"].update(me="true"),
            "numeric-me": lambda p: p["author"].update(me=1),
            "anonymous": lambda p: p["author"].update(anonymous=True),
            "numeric-id": lambda p: p.update(postId=7),
            "blank-id": lambda p: p.update(postId=" "),
            "deleted": lambda p: p.update(deleted=True),
            "inline-marker": lambda p: p.update(content="Different content " + p["content"].splitlines()[-1]),
            "quoted-marker": lambda p: p.update(content="Different content\n> " + p["content"].splitlines()[-1]),
            "marker-without-answer": lambda p: p.update(content=p["content"].splitlines()[-1]),
            "wrong-version": lambda p: p.update(content=p["content"].replace(":1]", ":2]")),
            "trailing-junk": lambda p: p.update(content=p["content"] + " extra"),
        }
        for name, change in changes.items():
            with self.subTest(name=name):
                fake = FakeBridge()
                folder = self.folder / name

                def unavailable(method, params):
                    if method == "reply":
                        raise runtime.RpcError("Write did not complete")
                    return fake(method, params)

                self.assertEqual(runtime.run(folder, unavailable)["pending"], 1)
                saved = json.loads(next(folder.glob("*.json")).read_text())
                outbox = next(iter(saved["requests"].values()))["outbox"]
                lookalike = post("lookalike", outbox["content"], second=2)
                lookalike["author"]["me"] = True
                change(lookalike)
                fake.snapshot["document"]["comments"][0]["replies"].append(lookalike)
                result = runtime.run(folder, fake)
                self.assertEqual((result["posted"], result["pending"]), (1, 0))
                self.assertEqual(len(fake.replies), 1)
                self.assertEqual(len(fake.deliveries), 1)

    def test_head_posts_and_invalid_outbox_markers_are_not_reply_receipts(self):
        marker = "[bellox-hub:" + "a" * 32 + ":1]"
        receipt = post("reply", "Project-A-PM-agent: Answer\n\n" + marker)
        receipt["author"]["me"] = True
        self.assertIsNone(runtime.posted_reply({"headPost": receipt, "replies": []}, marker))
        for invalid in (None, "", "lookalike", marker + " trailing"):
            with self.subTest(marker=invalid):
                self.assertIsNone(runtime.posted_reply({"replies": [receipt]}, invalid))

    def test_wrong_partial_user_or_pre_input_markers_do_not_reply(self):
        self.fake.auto_answer = False
        self.run_watch()
        token = self.fake.deliveries[0]["messageId"][4:]
        self.fake.history["session-a"] += [
            {"seq": 9, "role": "Assistant", "text": '<bellox-hub-reply id="' + token + '">old</bellox-hub-reply>'},
            {"seq": 11, "role": "Assistant", "text": '<bellox-hub-reply id="wrong">wrong</bellox-hub-reply>'},
            {"seq": 12, "role": "User", "text": '<bellox-hub-reply id="' + token + '">user</bellox-hub-reply>'},
            {"seq": 13, "role": "Assistant", "text": '<bellox-hub-reply id="' + token + '">unfinished'},
        ]
        self.assertEqual(self.run_watch()["pending"], 1)
        self.assertEqual(self.fake.replies, [])
        self.fake.answer(text="Complete answer")
        self.assertEqual(self.run_watch()["posted"], 1)
        self.assertTrue(self.fake.replies[0]["content"].startswith("Project-A-PM-agent: Complete answer\n"))

    def test_reply_marker_reconciles_google_text_normalization(self):
        self.fake.reply_timeout_once = True
        self.run_watch()
        reply = self.fake.snapshot["document"]["comments"][0]["replies"][0]
        marker = next(iter(self.state()["requests"].values()))["outbox"]["marker"]
        reply["content"] = "Google-normalized answer text\n" + marker + "\n"
        self.assertEqual(self.run_watch()["pending"], 0)
        self.assertEqual(len(self.fake.replies), 1)

    def test_denied_reply_cannot_acknowledge_a_pending_outbox(self):
        def unavailable_reply(method, params):
            if method == "reply":
                raise runtime.RpcError("reply did not complete")
            return self.fake(method, params)
        self.assertEqual(runtime.run(self.folder, unavailable_reply)["pending"], 1)
        marker = next(iter(self.state()["requests"].values()))["outbox"]["marker"]
        self.fake.snapshot["document"]["comments"][0]["replies"].append(
            post("denied-marker", "Not the manager's answer\n" + marker, "Stranger", second=2))
        summary = self.run_watch()
        self.assertEqual((summary["posted"], summary["pending"]), (1, 0))
        self.assertEqual(summary["ignored"], [{"commentId": "thread-a", "postId": "denied-marker",
                                                "reason": "author-not-allowed"}])
        self.assertEqual(len(self.fake.replies), 1)
        self.assertTrue(self.fake.replies[0]["content"].startswith("Project-A-PM-agent: The answer\n"))

    def test_two_project_managers_receive_only_their_own_posts(self):
        self.fake.snapshot["projectManagers"].append({"id": "fixture-pm-b", "sessionId": "session-b", "hubTabId": "tab-b"})
        self.fake.snapshot["document"]["tabs"].append({"tabProperties": {"tabId": "tab-b"},
                                                       "documentTab": {"commentAnchors": {"anchor-b": {}}}})
        self.fake.snapshot["document"]["comments"].append({
            "commentId": "thread-b", "anchorId": "anchor-b", "headPost": post("post-b", "Project B request"), "replies": []})
        self.assertEqual(self.run_watch()["posted"], 2)
        self.assertEqual([item["sessionId"] for item in self.fake.deliveries], ["session-a", "session-b"])
        self.assertNotIn("Project B request", self.fake.deliveries[0]["text"])
        self.assertEqual([item["commentId"] for item in self.fake.replies], ["thread-a", "thread-b"])

    def test_partial_markers_from_distinct_turns_are_never_stitched(self):
        self.fake.auto_answer = False
        self.run_watch()
        token = self.fake.deliveries[0]["messageId"][4:]
        self.fake.history["session-a"] += [
            {"seq": 11, "key": "turn-one", "role": "Assistant",
             "text": '<bellox-hub-reply id="' + token + '">Unfinished first turn'},
            {"seq": 12, "key": "turn-two", "role": "Assistant",
             "text": 'Different turn</bellox-hub-reply>'},
        ]
        self.assertEqual(self.run_watch()["pending"], 1)
        self.assertEqual(self.fake.replies, [])

    def test_remembered_anchor_still_routes_a_pending_answer(self):
        self.fake.auto_answer = False
        self.run_watch()
        self.fake.snapshot["document"]["tabs"][0]["documentTab"]["commentAnchors"] = {}
        self.fake.answer()
        self.assertEqual(self.run_watch()["posted"], 1)
        self.assertEqual(len(self.fake.deliveries), 1)

    def test_missing_or_duplicate_manager_never_uses_untrusted_tab_session(self):
        self.fake.snapshot["projectManagers"] = []
        self.assertEqual(self.run_watch()["ignored"][0]["reason"], "no-project-manager")
        self.assertEqual(self.fake.deliveries, [])
        manager = {"id": "duplicate", "sessionId": "session-a", "hubTabId": "tab-a"}
        self.fake.snapshot["projectManagers"] = [manager, manager]
        self.assertEqual(self.run_watch()["ignored"][0]["reason"], "no-project-manager")
        self.assertEqual(self.fake.deliveries, [])

    def test_a_changed_manager_does_not_receive_or_post_pending_work(self):
        self.fake.auto_answer = False
        self.run_watch()
        self.fake.answer()
        self.fake.snapshot["projectManagers"][0]["sessionId"] = "replacement-session"
        summary = self.run_watch()
        self.assertEqual(summary["errors"][0]["reason"], "project-manager-changed")
        self.assertEqual(summary["pending"], 1)
        self.assertEqual(len(self.fake.deliveries), 1)
        self.assertEqual(self.fake.replies, [])

    def test_revoked_author_cancels_pending_answer(self):
        self.fake.auto_answer = False
        self.run_watch()
        self.fake.answer()
        self.fake.snapshot["allowedAuthors"] = []
        self.assertEqual(self.run_watch()["pending"], 0)
        self.assertEqual(self.fake.replies, [])
        self.assertNotIn("prompt", next(iter(self.state()["requests"].values())))

    def test_resolved_request_is_not_answered(self):
        self.fake.auto_answer = False
        self.run_watch()
        self.fake.answer()
        self.fake.snapshot["document"]["comments"][0]["status"] = "RESOLVED"
        self.assertEqual(self.run_watch()["pending"], 0)
        self.assertEqual(self.fake.replies, [])

    def test_deleted_request_is_not_answered(self):
        self.fake.auto_answer = False
        self.run_watch()
        self.fake.answer()
        self.fake.snapshot["document"]["comments"][0]["headPost"]["deleted"] = True
        self.assertEqual(self.run_watch()["pending"], 0)
        self.assertEqual(self.fake.replies, [])

    def test_oversized_answer_is_explicit_and_not_truncated(self):
        self.fake.auto_answer = False
        self.run_watch()
        self.fake.answer(text="x" * (runtime.ANSWER_LIMIT + 1))
        summary = self.run_watch()
        self.assertEqual(summary["errors"][0]["reason"], "answer-too-long")
        self.assertEqual(summary["pending"], 1)
        self.assertEqual(self.fake.replies, [])
        self.fake.answer(text="A concise replacement")
        self.assertEqual(self.run_watch()["posted"], 1)

    def test_schedule_and_watch_share_the_same_nonblocking_lock(self):
        self.folder.mkdir()
        with runtime.locked(self.folder / "watch.lock", wait=False):
            self.assertEqual(self.run_watch()["skipped"], "already-running")
            self.assertEqual(runtime.run(self.folder, self.fake, schedule=True)["skipped"], "already-running")
        self.assertEqual(self.fake.calls, [])
        self.assertEqual(runtime.run(self.folder, self.fake, schedule=True), {"scheduled": True, "id": "fixture-hub-watch"})
        self.assertEqual(self.fake.calls, [("schedule", {})])

    def test_run_timer_failure_is_not_a_recoverable_callback_error(self):
        def timer_expired(method, params):
            if method == "inspect":
                raise runtime.WatchError("Run time limit reached")
            return self.fake(method, params)
        with self.assertRaisesRegex(runtime.WatchError, "Run time limit reached"):
            runtime.run(self.folder, timer_expired)
        self.assertIn("seq", next(iter(self.state()["requests"].values())))
        self.assertEqual(self.fake.replies, [])

    def test_expiry_drains_a_pending_reply_before_releasing_the_lock(self):
        drained = []
        outer = self

        class ReplyResponse:
            def __init__(self, params):
                self.params = params

            def readline(self):
                signal.raise_signal(signal.SIGALRM)
                # The callback is still running: another pass must not post.
                overlap = outer.run_watch()
                outer.assertEqual(overlap["skipped"], "already-running")
                receipt = outer.fake("reply", self.params)
                drained.append(True)
                return json.dumps({"id": 1, "result": receipt}) + "\n"

        def pending_reply(method, params):
            if method == "reply":
                return runtime.Bridge(ReplyResponse(params), io.StringIO())(method, params)
            return self.fake(method, params)

        with self.assertRaisesRegex(runtime.WatchError, "Run time limit reached"):
            runtime.run(self.folder, pending_reply)
        self.assertEqual(drained, [True])
        self.assertIn("outbox", next(iter(self.state()["requests"].values())))
        self.assertEqual(self.run_watch()["pending"], 0)
        self.assertEqual(len(self.fake.replies), 1)

    def test_bridge_checks_ids_and_does_not_expose_error_payloads(self):
        output = io.StringIO()
        bridge = runtime.Bridge(io.StringIO('{"id":1,"result":{"value":3}}\n'), output)
        self.assertEqual(bridge("snapshot", {}), {"value": 3})
        self.assertEqual(json.loads(output.getvalue()), {"id": 1, "method": "snapshot", "params": {}})
        bridge = runtime.Bridge(io.StringIO('{"id":1,"error":"PRIVATE COMMENT"}\n'), io.StringIO())
        with self.assertRaisesRegex(runtime.RpcError, "^snapshot failed$"):
            bridge("snapshot", {})
        bridge = runtime.Bridge(io.StringIO('{"id":2,"result":{}}\n'), io.StringIO())
        with self.assertRaises(runtime.WatchError):
            bridge("snapshot", {})


if __name__ == "__main__":
    unittest.main()
