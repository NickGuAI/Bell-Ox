"""Run the actual POSIX Hub watcher with a strict, entirely offline runner."""

import copy
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys


sys.dont_write_bytecode = True
SCRIPT = Path(__file__).resolve().parents[2] / "hub/scripts/watch_comments.py"
SPEC = importlib.util.spec_from_file_location("uwa_launch_watch_comments", SCRIPT)
watch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(watch)


def structured_post(post):
    return {"postId": post["postId"], "content": post["content"],
            "author": {"displayName": post["authorName"]},
            "createTime": post["createTime"], "modifiedTime": post["modifiedTime"]}


def document(state):
    result = copy.deepcopy(state["document"])
    result["comments"] = [dict(thread, headPost=structured_post(thread["headPost"]),
                               replies=[structured_post(post) for post in thread["replies"]])
                          for thread in state["threads"]]
    return result


def main():
    if len(sys.argv) != 3:
        raise AssertionError("Fake watcher needs its Workspace state and watcher directory.")
    state_path, watcher_directory = map(Path, sys.argv[1:])
    if watcher_directory.resolve() != state_path.parent.resolve() / "watcher":
        raise AssertionError("Fake watcher state must stay inside its fixture directory.")
    state = json.loads(state_path.read_text(encoding="utf-8"))
    calls, sends = [], []

    def runner(argv, timeout):
        calls.append(list(argv))
        state["calls"].append(list(argv))
        limit = watch.SEND_SECONDS if argv[:3] == ["bellox", "session", "send"] else watch.COMMAND_SECONDS
        if not 0 < timeout <= limit:
            raise AssertionError("Fake watcher command has no bounded timeout.")
        if argv == ["gwscli", "people", "get_user_profile"]:
            result = {"emailAddress": state["account"], "name": state["owner"]}
        elif argv == ["gwscli", "docs", "read_doc", "--documentId=" + state["documentId"], "--commentsIncluded"]:
            result = {"content": document(state)}
        elif argv == ["bellox", "commander", "list", "--json"]:
            result = {"commanders": [{"name": state["pm"], "id": "fixture-commander-a"}]}
        elif (len(argv) == 9 and argv[:4] == ["bellox", "session", "send", state["session"]]
              and argv[4] == "--text-file" and argv[6] == "--message-id" and argv[8] == "--json"):
            message_path = Path(argv[5])
            expected_folder = watcher_directory.resolve() / state["documentId"]
            if not message_path.is_absolute() or message_path.resolve().parent != expected_folder:
                raise AssertionError("Watcher message file escaped its fixture directory.")
            send = {"session": argv[3], "text": message_path.read_text(encoding="utf-8"), "id": argv[7]}
            sends.append(send)
            state["sends"].append(send)
            result = {"schemaVersion": 1, "type": "session-message", "sessionId": send["session"],
                      "messageId": send["id"], "success": True, "status": "queued", "seq": len(state["sends"])}
        else:
            raise AssertionError("Unexpected fake watcher command.")
        return subprocess.CompletedProcess(argv, 0, json.dumps(result).encode("utf-8"), b"")

    args = watch.parser().parse_args([
        "--hub", state["documentId"], "--account", state["account"], "--tab", state["tabId"],
        "--state-dir", str(watcher_directory), "--start", state["start"],
    ])
    output, errors = io.StringIO(), io.StringIO()
    try:
        code = watch.run(args, runner=runner, now=lambda: watch.parse_time(state["start"]),
                         output=output, errors=errors)
    finally:
        state_path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    if code:
        raise AssertionError("Actual Hub watcher failed: " + errors.getvalue()[:1000])
    print(json.dumps({"sends": sends, "calls": calls}))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("Fake watcher bridge failed: %s: %s" % (type(error).__name__, str(error)[:1000]), file=sys.stderr)
        sys.exit(1)
