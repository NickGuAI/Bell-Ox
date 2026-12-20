#!/usr/bin/env python3
"""Hub runtime pass; external operations belong to the Node JSON-lines bridge."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import sys

from watch_comments import (WatchError, agent_name, author_name, entries, locked, read_hub,
                            read_json, run_timer, write_json)


OWN_REPLY = re.compile(r"\[bellox-hub:[0-9a-f]{32}:1\]$")
ANSWER_LIMIT = 1900


class RpcError(Exception):
    """A recoverable external-operation failure, unlike a run timer expiry."""


class Bridge:
    def __init__(self, source=sys.stdin, output=sys.stdout):
        self.source, self.output, self.next_id = source, output, 0

    def __call__(self, method, params):
        self.next_id += 1
        # Drain the active callback before an expired run releases its lock.
        # Restoring the mask delivers a pending alarm before the next operation.
        previous = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGALRM})
        try:
            print(json.dumps({"id": self.next_id, "method": method, "params": params}),
                  file=self.output, flush=True)
            raw = self.source.readline()
        except OSError:
            raise WatchError("Invalid response from Hub bridge") from None
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, previous)
        try:
            response = json.loads(raw)
        except (ValueError, OSError):
            raise WatchError("Invalid response from Hub bridge") from None
        if not isinstance(response, dict) or response.get("id") != self.next_id:
            raise WatchError("Invalid response from Hub bridge")
        if "error" in response:
            raise RpcError(method + " failed")
        if "result" not in response:
            raise WatchError("Invalid response from Hub bridge")
        return response["result"]


def token_for(hub, comment, post):
    return hashlib.sha256(json.dumps([hub, comment, post]).encode()).hexdigest()[:32]


def complete_answer(messages, request):
    pattern = re.compile(r'<bellox-hub-reply id="' + re.escape(request["token"])
                         + r'">(.*?)</bellox-hub-reply>', re.S)
    eligible = [message for message in messages if isinstance(message, dict)
                and isinstance(message.get("seq"), (int, float))
                and message["seq"] > request["seq"]]
    answer = None
    for message in sorted(eligible, key=lambda item: item["seq"]):
        if message.get("role") != "Assistant":
            continue
        text = message.get("text")
        if not isinstance(text, str):
            continue
        # Node groups chunks from the same turn. Never join distinct turns here.
        for match in pattern.finditer(text):
            if "<bellox-hub-reply" not in match.group(1):
                value = match.group(1).strip()
                if value:
                    answer = value
    return answer


def role_label(manager):
    if manager["id"] == "oldblue":
        return "OldBlue-agent"
    name = manager.get("projectName") or manager["id"]
    return (re.sub(r"[^\w.-]+", "-", name).strip("-.") or manager["id"]) + "-PM-agent"


def marked_reply(content, manager):
    marked = agent_name({"content": content}, [])
    if manager["id"] == "oldblue":
        body = content[len(marked) + 1:].lstrip() if marked else content
        return "OldBlue-agent: " + body
    if marked:
        return marked + ": " + content[len(marked) + 1:].lstrip()
    return role_label(manager) + ": " + content


def posted_reply(thread, marker):
    """A write receipt is not a permission to trigger a session.

    Docs PostAuthor.me identifies the account that read the document, which
    the Node bridge binds to the account used to post. Display names and the
    trigger list cannot identify our write. Require an actual, undeleted reply
    and an exact standalone marker, allowing Google's trailing whitespace.
    """
    if not isinstance(marker, str) or not OWN_REPLY.fullmatch(marker):
        return None
    for entry in thread.get("replies") or []:
        if not isinstance(entry, dict) or entry.get("deleted"):
            continue
        identifier, author, content = entry.get("postId"), entry.get("author"), entry.get("content")
        if (not isinstance(identifier, str) or not identifier.strip()
                or not isinstance(author, dict) or author.get("me") is not True or author.get("anonymous")
                or not isinstance(content, str)):
            continue
        body, separator, last_line = content.rstrip().rpartition("\n")
        if separator and body.strip() and last_line == marker:
            return entry
    return None


def prompt(post, token, manager):
    return ("An allowed person wrote this Hub comment. Answer only this comment. "
            "BellOx will post your answer in its thread; do not post to Google yourself. "
            "BellOx adds the leading " + role_label(manager) + ": label; return the answer body only. "
            "Return your final answer in exactly this envelope, at most 1900 characters inside it:\n"
            '<bellox-hub-reply id="' + token + '">your answer</bellox-hub-reply>\n\n'
            "Comment:\n" + (post.get("content") or ""))


def no_hub_summary(reason):
    if reason not in ("not-created", "incomplete", "unavailable"):
        raise WatchError("Invalid Hub record")
    if reason == "unavailable":
        message = "No Hub yet; the saved Hub is unavailable. Run bellox hub ensure before watching."
    else:
        message = ("No Hub yet; create and fill the Hub before watching." if reason == "not-created"
                   else "No Hub yet; finish filling the Hub before watching.")
    return {"sent": 0, "posted": 0, "pending": 0, "ignored": [], "errors": [],
            "skipped": "no-hub", "reason": reason, "message": message}


def watch(snapshot, folder, rpc):
    hub = snapshot["hub"]
    if hub is None:
        return no_hub_summary(snapshot.get("reason"))
    if not isinstance(hub.get("id"), str) or not hub["id"]:
        raise WatchError("Invalid Hub record")
    document = snapshot["document"]
    if not isinstance(document, dict):
        raise WatchError("Invalid Hub document")
    allowed = {name.strip() for name in snapshot["allowedAuthors"]
               if isinstance(name, str) and name.strip()}
    routes = {}
    legacy_names = {"OldBlue"}
    for manager in snapshot["projectManagers"]:
        if all(isinstance(manager.get(key), str) and manager[key]
               for key in ("id", "sessionId", "hubTabId")):
            tab = manager["hubTabId"]
            routes[tab] = None if tab in routes else manager
            if manager.get("projectName"):
                legacy_names.add(manager["projectName"] + " PM")
    path = folder / (hashlib.sha256(hub["id"].encode()).hexdigest()[:32] + ".json")
    state = read_json(path, {"version": 1, "hubId": hub["id"], "places": {}, "requests": {}})
    if (state.get("version") != 1 or state.get("hubId") != hub["id"]
            or not isinstance(state.get("places"), dict) or not isinstance(state.get("requests"), dict)):
        raise WatchError("Invalid Hub watcher state; keep it for inspection")
    summary = {"sent": 0, "posted": 0, "pending": 0, "ignored": [], "errors": []}

    def save():
        write_json(path, state)

    def note(collection, comment, post, reason):
        summary[collection].append({"commentId": comment, "postId": post, "reason": reason})

    _pages, anchors = read_hub(document)
    # The template's shared Projects tab is top-level. A PM header, an unknown
    # tab, a nested namesake or an ambiguous title must never choose OldBlue.
    projects = [(tab.get("tabProperties") or {}).get("tabId")
                for tab in document.get("tabs") or []
                if (tab.get("tabProperties") or {}).get("title") == "Projects"]
    projects_tab = projects[0] if len(projects) == 1 and isinstance(projects[0], str) and projects[0] else None
    if projects_tab in routes:
        routes[projects_tab] = None  # A PM record claiming the shared tab is ambiguous.
        projects_tab = None
    oldblue_loaded, oldblue = False, None

    def route(tab):
        nonlocal oldblue_loaded, oldblue
        if not projects_tab or tab != projects_tab:
            return routes.get(tab)
        if not oldblue_loaded:
            oldblue_loaded = True
            try:
                result = rpc("oldblue", {})
                session = result.get("sessionId") if isinstance(result, dict) else None
                if isinstance(session, str) and session.strip():
                    oldblue = {"id": "oldblue", "sessionId": session, "hubTabId": projects_tab}
            except RpcError:
                pass
        if oldblue is None:
            raise RpcError("OldBlue is unavailable; run bellox oldblue ensure before watching Projects")
        return oldblue

    threads = {thread["commentId"]: thread for thread in document.get("comments") or []
               if isinstance(thread, dict) and isinstance(thread.get("commentId"), str)}
    posts = {}
    for comment_id, thread in threads.items():
        if thread.get("anchorId") in anchors:
            state["places"][comment_id] = anchors[thread["anchorId"]]
        posts[comment_id] = {post["postId"]: post for post in entries(thread)}
        if thread.get("status") == "RESOLVED":
            continue
        for post_id, post in posts[comment_id].items():
            author = author_name(post)
            if not author or author not in allowed:
                note("ignored", comment_id, post_id, "author-not-allowed")
                continue
            if (agent_name(post, legacy_names)
                    or OWN_REPLY.search((post.get("content") or "").rstrip())):
                note("ignored", comment_id, post_id, "agent-reply")
                continue
            token = token_for(hub["id"], comment_id, post_id)
            if token in state["requests"]:
                continue
            try:
                manager = route(state["places"].get(comment_id))
            except RpcError:
                note("errors", comment_id, post_id, "oldblue-unavailable-run-bellox-oldblue-ensure")
                continue
            if not manager:
                note("ignored", comment_id, post_id, "no-project-manager")
                continue
            if token not in state["requests"]:
                state["requests"][token] = {
                    "token": token, "commentId": comment_id, "postId": post_id,
                    "author": author, "pmId": manager["id"], "sessionId": manager["sessionId"],
                    "messageId": "hub-" + token, "prompt": prompt(post, token, manager),
                }
                if manager["id"] == "oldblue":
                    state["requests"][token]["hubTabId"] = manager["hubTabId"]
    save()  # Requests and anchor locations survive an uncertain first send.

    for request in state["requests"].values():
        if request.get("done") or request.get("cancelled"):
            continue
        comment_id, post_id = request["commentId"], request["postId"]
        thread = threads.get(comment_id)
        post = posts.get(comment_id, {}).get(post_id)
        if (not thread or thread.get("status") == "RESOLVED" or not post
                or author_name(post) != request["author"] or request["author"] not in allowed
                or agent_name(post, legacy_names)
                or OWN_REPLY.search((post.get("content") or "").rstrip())):
            request["cancelled"] = True
            request.pop("prompt", None)
            request.pop("outbox", None)
            note("ignored", comment_id, post_id, "request-no-longer-allowed-or-open")
            save()
            continue
        if request["pmId"] == "oldblue":
            # A replacement Projects tab must not inherit an old request,
            # even when its comment anchor and OldBlue session are unchanged.
            pinned_tab = request.get("hubTabId")
            if (not isinstance(pinned_tab, str) or not pinned_tab
                    or pinned_tab != projects_tab or pinned_tab != state["places"].get(comment_id)):
                note("errors", comment_id, post_id, "oldblue-tab-changed")
                continue
        try:
            manager = route(state["places"].get(comment_id))
        except RpcError:
            note("errors", comment_id, post_id, "oldblue-unavailable-run-bellox-oldblue-ensure")
            continue
        if not manager or (manager["id"], manager["sessionId"]) != (request["pmId"], request["sessionId"]):
            note("errors", comment_id, post_id, "oldblue-changed" if request["pmId"] == "oldblue" else "project-manager-changed")
            continue
        if "seq" not in request:
            try:
                receipt = rpc("send", {"sessionId": request["sessionId"],
                                       "messageId": request["messageId"], "text": request["prompt"]})
            except RpcError:
                note("errors", comment_id, post_id, "send-unconfirmed")
                continue
            if (receipt.get("status") != "queued" or not isinstance(receipt.get("seq"), int)
                    or isinstance(receipt.get("seq"), bool)):
                note("errors", comment_id, post_id, "send-unconfirmed")
                continue
            request["seq"] = receipt["seq"]
            summary["sent"] += 1
            save()
        if "outbox" not in request:
            try:
                history = rpc("inspect", {"sessionId": request["sessionId"]})
            except RpcError:
                note("errors", comment_id, post_id, "session-unavailable")
                continue
            answer = complete_answer(history.get("messages") or [], request)
            if answer is None:
                continue
            if len(answer) > ANSWER_LIMIT:
                note("errors", comment_id, post_id, "answer-too-long")
                continue
            marker = "[bellox-hub:" + request["token"] + ":1]"
            request["outbox"] = {"marker": marker, "content": answer + "\n\n" + marker}
            save()
        outbox = request["outbox"]
        # Existing pending outboxes retain their dedup marker. If an old post
        # already landed, the marker below acknowledges it without reposting.
        marked = marked_reply(outbox["content"], manager)
        if marked != outbox["content"]:
            outbox["content"] = marked
            save()
        existing = posted_reply(thread, outbox["marker"])
        if existing:
            outbox["postId"] = existing["postId"]
        else:
            try:
                reply = rpc("reply", {"documentId": hub["id"], "commentId": comment_id,
                                      "content": outbox["content"]})
            except RpcError:
                note("errors", comment_id, post_id, "reply-unconfirmed")
                continue
            if not isinstance(reply.get("postId"), str) or not reply["postId"]:
                note("errors", comment_id, post_id, "reply-unconfirmed")
                continue
            outbox["postId"] = reply["postId"]
            summary["posted"] += 1
        request["done"] = True
        request.pop("prompt", None)
        outbox.pop("content", None)
        save()
    summary["pending"] = sum(not item.get("done") and not item.get("cancelled")
                             for item in state["requests"].values())
    return summary


def run(folder, rpc, schedule=False):
    folder = Path(folder)
    if not folder.is_absolute():
        raise WatchError("Watcher state directory must be absolute")
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(folder, 0o700)
    with run_timer():
        with locked(folder / "watch.lock", wait=False) as acquired:
            if not acquired:
                return {"sent": 0, "posted": 0, "pending": 0, "ignored": [], "errors": [],
                        "skipped": "already-running"}
            os.chmod(folder / "watch.lock", 0o600)
            if schedule:
                result = rpc("schedule", {})
                if isinstance(result, dict) and "hub" in result and result["hub"] is None:
                    return no_hub_summary(result.get("reason"))
                return result
            return watch(rpc("snapshot", {}), folder, rpc)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state-dir", required=True, type=Path)
    parser.add_argument("--schedule", action="store_true")
    args = parser.parse_args(argv)
    try:
        result = run(args.state_dir, Bridge(), args.schedule)
    except (WatchError, RpcError) as error:
        print(json.dumps({"error": str(error)}), flush=True)
        return 1
    except (OSError, KeyError, TypeError, ValueError, AttributeError):
        print(json.dumps({"error": "Invalid Hub data or unavailable watcher state"}), flush=True)
        return 1
    print(json.dumps({"result": result}), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
