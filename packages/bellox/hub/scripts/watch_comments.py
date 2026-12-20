#!/usr/bin/env python3
"""Send the User's new comments on one hub tab to that tab's PM, once.

A run reads the hub once (the Docs API with comments and their anchors), runs
no model, and sends only when a thread has a new entry from the User.
Python 3.9, standard library only.
"""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
import html
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time


DEFAULT_STATE = Path.home() / ".local/state/bellox-pm-comments"
PASS_SECONDS = 47  # A run starts every minute; end before the next one.
COMMAND_SECONDS = 8
SEND_SECONDS = 30  # A send may first have to resume a stopped session.
CLEANUP_SECONDS = 2
QUOTE_CHARS = 200
MESSAGE_CHARS = 90000  # bellox session send takes at most 100,000.
SHOWN_REPLIES = 30  # A post holds at most 2,048 characters.
# Loads a shell profile, hiding its output, then runs the command unchanged.
WITH_PROFILE = 'source "$1" >/dev/null 2>&1; shift; exec "$@"'
PM_LINE = re.compile(r"PM: ([^,]+), session ([\w-]+)\.(?:\s|$)")
TIME = re.compile(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)")


class WatchError(Exception):
    """An error that is safe to print: never child output or comment text."""


def utcnow():
    return datetime.now(timezone.utc)


def stamp(value):
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def parse_time(value):
    """RFC 3339 with any number of fraction digits (Google sends 3 to 9)."""
    match = TIME.fullmatch(value or "")
    if not match:
        raise ValueError("Not an RFC 3339 time: %r" % (value,))
    base, fraction, zone = match.groups()
    zone = "+00:00" if zone == "Z" else zone
    return datetime.fromisoformat(base + "." + (fraction or "")[:6].ljust(6, "0") + zone)


def run_command(argv, timeout, input=None):
    """Keep child output private, and kill the whole child group on timeout."""
    with subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, start_new_session=True) as child:
        try:
            out, err = child.communicate(input=input, timeout=timeout)
        except BaseException:
            child.poll()  # Reap an exited child before signalling its group (macOS).
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            try:
                child.communicate(timeout=CLEANUP_SECONDS)
            except subprocess.TimeoutExpired:
                pass  # A process outside the group still holds a pipe; leave it.
            raise
        return subprocess.CompletedProcess(argv, child.returncode, out, err)


class Commands:
    def __init__(self, runner, monotonic=time.monotonic):
        self.runner = runner
        self.monotonic = monotonic
        self.deadline = monotonic() + PASS_SECONDS

    def json(self, argv, label=None, seconds=COMMAND_SECONDS, receipt=False):
        """Run a command and return its JSON answer. With receipt, a failed
        exit still returns the JSON the command printed, for the caller."""
        remaining = self.deadline - self.monotonic()
        if remaining <= 0:
            raise WatchError("Run time limit reached")
        label = label or (" ".join(argv[:3]) if argv[0] == "bellox" else argv[0])
        try:
            result = self.runner(argv, timeout=min(seconds, remaining))
        except subprocess.TimeoutExpired:
            raise WatchError(label + " timed out") from None
        except OSError:
            raise WatchError(label + " could not start") from None
        failed = WatchError(label + " failed (exit %s; child output omitted)" % result.returncode)
        if result.returncode and not receipt:
            raise failed
        try:
            output = result.stdout.decode("utf-8")
            value = json.loads(output[output.index("{"):])  # skip noise lines before the JSON
            if not isinstance(value, dict):
                raise ValueError()
            return value
        except (ValueError, UnicodeError):
            raise (failed if result.returncode else WatchError(label + " returned invalid JSON")) from None


@contextmanager
def run_timer():
    """Bound Python work and lock waits too, not only the children, and clean
    up (the message file holds comment text) when the run is stopped."""
    def expired(signum, frame):
        raise WatchError("Run time limit reached" if signum == signal.SIGALRM else "Run stopped by a signal")

    previous = signal.signal(signal.SIGALRM, expired), signal.signal(signal.SIGTERM, expired)
    signal.setitimer(signal.ITIMER_REAL, PASS_SECONDS)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous[0])
        signal.signal(signal.SIGTERM, previous[1])


@contextmanager
def locked(path, wait):
    with open(str(path), "a") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            yield False
            return
        try:
            yield True
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


@contextmanager
def not_locked():
    yield True


def read_json(path, empty):
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(value, dict):
            raise ValueError()
        return value
    except FileNotFoundError:
        return empty
    except (ValueError, OSError):
        raise WatchError("Cannot read %s; keep it for inspection" % path.name) from None


def write_json(path, value):
    with tempfile.NamedTemporaryFile(mode="w", dir=str(path.parent), encoding="utf-8",
                                     prefix="." + path.stem + "-", delete=False) as handle:
        temporary = Path(handle.name)
        try:
            json.dump(value, handle, ensure_ascii=False, sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
            os.replace(str(temporary), str(path))
        finally:
            temporary.unlink(missing_ok=True)


def walk_tabs(tabs):
    for tab in tabs or []:
        yield tab
        yield from walk_tabs(tab.get("childTabs"))


def first_line(tab):
    body = (tab.get("documentTab") or {}).get("body") or {}
    for block in body.get("content") or []:
        paragraph = block.get("paragraph") or {}
        text = "".join((element.get("textRun") or {}).get("content") or ""
                       for element in (paragraph.get("elements") or [])).strip()
        if text:
            return text
    return ""


def read_hub(document):
    """Each tab with the PM session its first line names, and each anchor's tab."""
    pages, anchors = {}, {}
    for tab in walk_tabs(document.get("tabs")):
        props = tab["tabProperties"]
        match = PM_LINE.match(first_line(tab))
        pages[props["tabId"]] = {"title": props.get("title") or props["tabId"],
                                 "session": match.group(2) if match else None}
        for anchor in (tab.get("documentTab") or {}).get("commentAnchors") or {}:
            anchors.setdefault(anchor, props["tabId"])
    return pages, anchors



def allowed_authors(document, owner):
    """Read the README list each run. Names are display names, not identities."""
    if not isinstance(owner, str) or not owner.strip():
        raise WatchError("gwscli did not report the owner's display name")
    owner = owner.strip()
    readmes = [tab for tab in walk_tabs(document.get("tabs"))
               if (tab.get("tabProperties", {}).get("title") or "").strip() == "README"]
    if len(readmes) > 1:
        raise WatchError("The hub has more than one README tab")
    if not readmes:
        return {owner}
    body = (readmes[0].get("documentTab") or {}).get("body") or {}
    found, names = False, set()
    for block in body.get("content") or []:
        paragraph = block.get("paragraph") or {}
        elements = [element for element in paragraph.get("elements") or []
                    if not element.get("suggestedInsertionIds")
                    and not (element.get("textRun") or {}).get("suggestedInsertionIds")
                    and not (element.get("person") or {}).get("suggestedInsertionIds")]
        text = "".join((element.get("textRun") or {}).get("content") or ""
                       for element in elements).strip()
        heading = text.lstrip("#").strip()
        if heading == "Who may trigger agents":
            if found:
                raise WatchError("The README has more than one author list")
            found = True
            continue
        if not found:
            continue
        style = (paragraph.get("paragraphStyle") or {}).get("namedStyleType") or ""
        if style.startswith("HEADING_") or re.match(r"^#{1,6}\s", text):
            break
        people = [(element.get("person") or {}).get("personProperties") or {}
                  for element in elements if element.get("person")]
        bullet = "bullet" in paragraph or bool(re.match(r"^[-*]\s", text))
        if people and (bullet or not text.strip("-*,; \t\n")):
            for person in people:
                value = person.get("name")
                if isinstance(value, str) and value.strip():
                    names.add(value.strip())
        elif bullet:
            value = re.sub(r"^[-*]\s+", "", text).strip()
            if value:
                names.add(owner if value == "{{OWNER}}" else value)
    return names if found else {owner}


def author_name(post):
    author = post.get("author") or {}
    value = author.get("displayName")
    return value.strip() if isinstance(value, str) and not author.get("anonymous") else ""


def authorized_thread(thread, allowed):
    """Unauthorized posts never become instructions or thread context."""
    posts = [thread.get("headPost") or {}] + list(thread.get("replies") or [])
    posts = [post for post in posts if author_name(post) in allowed]
    return dict(thread, headPost=posts[0], replies=posts[1:]) if posts else None


def entries(thread):
    """Posts in creation order, without deleted ones. Editing an old reply
    does not make it new; replies may come in any order."""
    posts = [thread.get("headPost") or {}] + list(thread.get("replies") or [])
    return sorted((post for post in posts if post.get("postId") and not post.get("deleted")),
                  key=lambda post: parse_time(post["createTime"]))


def mark(entry):
    return {"entry": entry["postId"], "time": entry["createTime"]}


def quoted(thread):
    """The text the thread was made on. Google sends it HTML-escaped."""
    return html.unescape(thread.get("plainTextQuote") or "")


def agent_name(entry, names):
    content = entry.get("content") or ""
    # A role marker is a leading label, never a mention later in human text.
    # Keep commander-name labels for callers that already use the old helper.
    marked = re.match(r"^([\w.-]+-agent):", content)
    if marked:
        return marked.group(1)
    return next((name for name in names if content.startswith(name + ":")), None)


class Watcher:
    def __init__(self, args, commands, now, output):
        self.args, self.commands, self.now, self.output = args, commands, now, output
        self.folder = args.state_dir / args.hub
        self.name = ("tab-" + args.tab) if args.tab else "unowned"
        self.sent, self.names, self.saved = None, [], None

    def save(self, state):
        """Write this watcher's own state when it differs from what is on disk."""
        if not self.args.dry_run and json.dumps(state, sort_keys=True) != self.saved:
            write_json(self.state_path, state)
            self.saved = json.dumps(state, sort_keys=True)

    @property
    def state_path(self):
        return self.folder / (self.name + ".json")

    def google(self, *arguments):
        argv = ["gwscli", *arguments]
        if self.args.profile:
            # Load the optional shell environment without exposing its output.
            argv = ["/bin/bash", "-c", WITH_PROFILE, "bash", str(self.args.profile)] + argv
        return self.commands.json(argv, label="gwscli")

    def read_document(self):
        # gwscli has one signed-in account, not an --account selector.
        account = self.args.account.strip()
        if not account:
            raise WatchError("No Google account selected")
        profile = self.google("people", "get_user_profile")
        email = profile.get("emailAddress")
        if not isinstance(email, str) or not email:
            raise WatchError("gwscli did not report its signed-in account")
        if email.casefold() != account.casefold():
            raise WatchError("gwscli is signed in as a different Google account")
        self.owner_name = profile.get("name")
        response = self.google("docs", "read_doc", "--documentId=" + self.args.hub,
                               "--commentsIncluded")
        document = response.get("content")
        if not isinstance(document, dict):
            raise WatchError("gwscli returned invalid document content")
        return document

    def update_hub(self, places=(), seen=()):
        """The record that all watchers of the hub share: the tab of every
        thread seen (so a reply still finds its tab after the anchored text is
        gone) and the newest entry handled (so an entry goes out once, also
        when a thread moves to another watcher). A dry run records tabs too,
        never entries: a page rewritten right after it keeps its threads."""
        path = self.folder / "hub.json"
        with locked(self.folder / "hub.lock", wait=True):
            hub = read_json(path, {})
            hub.setdefault("places", {})
            hub.setdefault("seen", {})
            changed = False
            for key, tab in dict(places).items():
                if hub["places"].get(key) != tab:
                    hub["places"][key], changed = tab, True
            for key, value in dict(seen).items():
                old = hub["seen"].get(key)
                if not old or parse_time(old["time"]) < parse_time(value["time"]):
                    hub["seen"][key], changed = value, True
            if changed:
                write_json(path, hub)
        return hub

    def section(self, thread, tab, pages):
        page = pages.get(tab) if tab else None
        if self.args.tab:
            intro = "User wrote on your project page %s." % page["title"]
        elif page:
            intro = "User wrote on the hub page %s, which names no project manager." % page["title"]
        else:
            intro = "User wrote on a hub page that I cannot tell: the text of the thread is no longer in the hub."
        lines = ["From the comment watcher, a script. " + intro, "",
                 'Thread %s, on the text "%s"' % (thread["commentId"], quoted(thread)[:QUOTE_CHARS])]
        ordered = entries(thread)
        shown = ordered if len(ordered) <= SHOWN_REPLIES + 1 else [ordered[0]] + ordered[-SHOWN_REPLIES:]
        for number, entry in enumerate(shown):
            if number == 1 and len(shown) < len(ordered):
                lines.append("  (%d earlier replies are left out; read them in the hub)" % (len(ordered) - len(shown)))
            lines.append("  %s, %s: %s" % (agent_name(entry, self.names) or author_name(entry),
                                           entry["createTime"], entry.get("content") or ""))
        lines += ["", 'Do what the section "Comments on your page" of the bellox-project-manager skill says.'
                  if self.args.tab else
                  "This is yours: act on it, or pass it on to the project manager it belongs to."]
        lines += ["This legacy watcher delivers only: post the answer in this thread yourself. "
                  "Start every agent comment or reply with <role-name>-agent: and a space; "
                  "use dashes between role words (for example Project-A-PM-agent:)."]
        return "\n".join(lines)

    def message(self, items, pages):
        return "\n\n".join(self.section(thread, tab, pages) for thread, tab in items) + "\n"

    def batch(self, state, session, items, pages):
        """Retry an unconfirmed batch with its own message ID before new work.

        Only entry IDs are stored, never comment text. A new thread or reply
        waits for the next run while an earlier batch is unconfirmed. A new
        batch takes threads in ID order while the message stays short enough."""
        pending = state.get("pending")
        if pending and pending["session"] == session:
            selected = []
            for thread, tab in items:
                ordered = entries(thread)
                ids = [entry["postId"] for entry in ordered]
                last = pending["entries"].get(thread["commentId"])
                if last in ids:
                    snapshot = dict(thread, headPost=ordered[0], replies=ordered[1:ids.index(last) + 1])
                    selected.append((snapshot, tab))
            if selected:
                return selected, pending["message_id"]
        chosen = []
        for item in sorted(items, key=lambda item: item[0]["commentId"]):
            if chosen and len(self.message(chosen + [item], pages)) > MESSAGE_CHARS:
                break
            chosen.append(item)
        entry_ids = sorted((thread["commentId"], entry["postId"]) for thread, _ in chosen for entry in entries(thread))
        state["pending"] = {"session": session,
                            "message_id": "hubc-" + hashlib.sha256(json.dumps(entry_ids).encode()).hexdigest()[:24],
                            "entries": {thread["commentId"]: entries(thread)[-1]["postId"] for thread, _ in chosen}}
        return chosen, state["pending"]["message_id"]

    def send(self, state, session, items, pages):
        """Send one message; return the newest entry sent of each thread."""
        items, message_id = self.batch(state, session, items, pages)
        message = self.message(items, pages)
        if self.args.dry_run:
            print("Would send to session %s (message ID %s):\n%s" % (session, message_id, message),
                  end="", file=self.output)
            return {}
        self.save(state)  # keep the retry identity before the send
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=str(self.folder),
                                         prefix=".message-%s-" % self.name, suffix=".txt") as handle:
            handle.write(message)
            handle.flush()
            receipt = self.commands.json(["bellox", "session", "send", session, "--text-file",
                                          str(Path(handle.name).resolve()), "--message-id", message_id, "--json"],
                                         seconds=SEND_SECONDS, receipt=True)
        # "queued" means the session holds the message, also when the daemon
        # could not start a stopped session (then success is false).
        if receipt.get("status") != "queued":
            raise WatchError("bellox session send did not queue the message")
        self.sent = (session, [thread["commentId"] for thread, _ in items],
                     "" if receipt.get("success") is True else " (queued; the session is not running)")
        return {thread["commentId"]: mark(entries(thread)[-1]) for thread, _ in items}

    def run_once(self, state):
        document = self.read_document()
        pages, anchors = read_hub(document)
        allowed = allowed_authors(document, self.owner_name)
        threads = [thread for thread in document.get("comments") or [] if thread.get("commentId")]
        hub = self.update_hub(places={thread["commentId"]: anchors[thread["anchorId"]]
                                      for thread in threads if thread.get("anchorId") in anchors})
        permitted = []
        for thread in threads:
            filtered = authorized_thread(thread, allowed)
            pending = state.get("pending") or {"entries": {}}
            last_id = pending["entries"].get(thread["commentId"])
            if last_id:
                last = next((post for post in entries(thread) if post["postId"] == last_id), None)
                if last and author_name(last) not in allowed:
                    # Keep the retry identity: the previous send may have queued.
                    # Revocation removes text but cannot retract a queued message.
                    retained = [post for post in entries(filtered or {})
                                if parse_time(post["createTime"]) <= parse_time(last["createTime"])]
                    if retained:
                        pending["entries"][thread["commentId"]] = retained[-1]["postId"]
                    else:
                        pending["entries"].pop(thread["commentId"], None)
            if filtered is not None:
                permitted.append(filtered)
        threads = permitted
        if self.args.tab:
            page = pages.get(self.args.tab)
            if not page:
                raise WatchError("Tab %s is not in the hub" % self.args.tab)
            if not page["session"]:
                raise WatchError("The first line of tab %s names no PM session; the --unowned watcher takes its threads"
                                 % self.args.tab)

        def owned(tab):
            if self.args.tab:
                return tab == self.args.tab
            return not tab or not (pages.get(tab) or {}).get("session")

        start = parse_time(state["start"])
        listed, changed = [], []
        for thread in threads:
            tab = hub["places"].get(thread["commentId"])
            if thread.get("status") == "RESOLVED" or not owned(tab):
                continue
            listed.append((thread, tab))
            seen = hub["seen"].get(thread["commentId"])
            after = parse_time(seen["time"]) if seen else None
            new = [entry for entry in entries(thread) if
                   (parse_time(entry["createTime"]) > after if after else parse_time(entry["createTime"]) >= start)]
            if new:
                changed.append((thread, tab, new))
        if changed:
            names = self.commands.json(["bellox", "commander", "list", "--json"])
            self.names = [item["name"] for item in (names.get("commanders") or [])]
        pending = state.get("pending") or {"entries": {}}
        for key in set(pending["entries"]) - {thread["commentId"] for thread, _, _ in changed}:
            del pending["entries"][key]  # resolved, moved or handled elsewhere: nothing to retry
        handled, items, labels = {}, [], {}
        for thread, tab, new in changed:
            key, ordered = thread["commentId"], entries(thread)
            waiting = next((entry for entry in ordered if entry["postId"] == pending["entries"].get(key)), None)
            if pending["entries"].get(key) and not waiting:
                del pending["entries"][key]  # its last entry was deleted; nothing to retry
            later = [entry for entry in ordered
                     if parse_time(entry["createTime"]) > parse_time(waiting["createTime"])] if waiting else new
            if later and all(agent_name(entry, self.names) for entry in later):
                # Only agents wrote since: nothing to send. An agent's answer
                # after an unconfirmed send also settles that send.
                handled[key] = mark(ordered[-1])
                pending["entries"].pop(key, None)
                labels[key] = "only agents wrote since"
            else:
                items.append((thread, tab))
                labels[key] = "a send to retry" if waiting else "a new entry from User"
        if state.get("pending") and not state["pending"]["entries"]:
            del state["pending"]
        if self.args.dry_run:
            self.describe(pages, listed, labels)
        if items:
            if self.args.tab:
                session = pages[self.args.tab]["session"]
            elif self.args.dry_run:
                session = "<OldBlue>"  # a dry run does not look up or start the Assistant
            else:
                session = self.commands.json(["bellox", "session", "ensure-assistant", "--json"])["sessionId"]
            sent = self.send(state, session, items, pages)
            handled.update(sent)
            if sent:
                self.update_hub(seen=handled)
                state.pop("pending", None)
                return
        if handled and not self.args.dry_run:
            self.update_hub(seen=handled)

    def describe(self, pages, listed, labels):
        if self.args.tab:
            page = pages[self.args.tab]
            print("Tab %s (%s), PM session %s." % (self.args.tab, page["title"], page["session"]), file=self.output)
        else:
            unowned = ", ".join(page["title"] for page in pages.values() if not page["session"]) or "none"
            print("Unowned: the tabs that name no PM (%s), and threads with no known tab." % unowned,
                  file=self.output)
        print("Open threads: %d" % len(listed), file=self.output)
        for thread, tab in listed:
            where = ""
            if not self.args.tab:
                where = ", tab %s" % pages[tab]["title"] if tab in pages else ", no known tab"
            print('  %s, on the text "%s"%s: %s' % (
                thread["commentId"], quoted(thread)[:60].replace("\n", " "), where,
                labels.get(thread["commentId"], "nothing new")), file=self.output)
        if not any(label != "only agents wrote since" for label in labels.values()):
            print("Nothing to send.", file=self.output)


def run(args, runner=run_command, now=utcnow, monotonic=time.monotonic, output=sys.stdout, errors=sys.stderr):
    commands = Commands(runner, monotonic)
    watcher = Watcher(args, commands, now(), output)
    try:
        watcher.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        lock = not_locked() if args.dry_run else locked(watcher.folder / (watcher.name + ".lock"), wait=False)
        with lock as acquired:
            if not acquired:
                print("Another run of this watcher is running; skipped.", file=errors)
                return 0
            if not args.dry_run:
                for leftover in watcher.folder.glob(".message-%s-*" % watcher.name):
                    leftover.unlink()  # from a run that was killed mid-send
            state = read_json(watcher.state_path, {})
            if state:
                watcher.saved = json.dumps(state, sort_keys=True)
            # --start is a floor. A later --start moves a stored start forward
            # (after the shared record was lost), never back; without one, a
            # first run starts at its own time.
            starts = ([parse_time(state["start"])] if state.get("start") else []) + ([args.start] if args.start else [])
            state["start"] = stamp(max(starts) if starts else watcher.now)
            watcher.save(state)  # a first run keeps its start even if it fails
            with run_timer():
                watcher.run_once(state)
            watcher.save(state)
    except WatchError as error:
        print(str(error), file=errors)
        return 1
    except (KeyError, TypeError, ValueError, AttributeError):
        print("Unexpected data in a tool response or in the state", file=errors)
        return 1
    except OSError:
        # No raw OS error: it may hold private paths or arguments.
        print("Cannot write the watcher state", file=errors)
        return 1
    if watcher.sent:
        session, sent, note = watcher.sent
        print("Sent %d thread(s) to session %s%s: %s" % (len(sent), session, note, ", ".join(sent)), file=errors)
    return 0


def start_time(value):
    try:
        return parse_time(value)
    except ValueError:
        raise argparse.ArgumentTypeError("Use an RFC 3339 time, for example 2026-11-21T18:00:00Z") from None


def name(pattern, what):
    def check(value):
        if not re.fullmatch(pattern, value) or value.startswith("."):
            raise argparse.ArgumentTypeError("Not a valid %s: %r" % (what, value))
        return value
    return check


def parser():
    result = argparse.ArgumentParser(
        description="Read the hub once and send the User's new comments on one tab to the session named in "
                    "that tab's first line, once. A run that finds nothing new sends nothing.")
    result.add_argument("--hub", required=True, type=name(r"[A-Za-z0-9_-]+", "document ID"), help="Hub document ID")
    result.add_argument("--account", required=True, help="Google account that gwscli must be signed in with")
    which = result.add_mutually_exclusive_group(required=True)
    which.add_argument("--tab", type=name(r"[A-Za-z0-9_.-]+", "tab ID"),
                       help="A PM's tab: take the threads anchored on it")
    which.add_argument("--unowned", action="store_true",
                       help="For OldBlue: threads on tabs whose first line names no PM, and threads with no known "
                            "tab; send them to OldBlue's session")
    result.add_argument("--start", type=start_time,
                        help="Entries made before this time are never sent. A later value moves a stored start "
                             "forward, an earlier one does not move it back (default: the first run's time)")
    result.add_argument("--profile", type=lambda value: Path(value).expanduser(), metavar="FILE",
                        help="Shell profile to load for gwscli, for example ~/.bashrc")
    result.add_argument("--state-dir", type=lambda value: Path(value).expanduser().resolve(),
                        default=DEFAULT_STATE, help="Folder for what was seen and where (default: %(default)s)")
    result.add_argument("--dry-run", action="store_true",
                        help="Print the open threads this watcher takes and what it would send. Sends nothing, and "
                             "saves only the tab of each thread, which all watchers of the hub share")
    return result


def main(argv=None, runner=run_command, output=sys.stdout, errors=sys.stderr):
    return run(parser().parse_args(argv), runner=runner, output=output, errors=errors)


if __name__ == "__main__":
    sys.exit(main())
