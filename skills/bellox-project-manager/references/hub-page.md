# Your page in the Hub

Load when you change your Project's page. OldBlue follows the same editing rules on the shared tabs.

## Layout

```markdown
PM: <Project> PM, session <session-id>. [PM Doc](<link>)

### Project Level Rules

- <a rule for this Project only, or "None.">

### Inbox

- <an item that needs the user's action or decision, with its link, or "None.">

### Message to post

- <a draft: recipient or channel, text or draft link, status; unsent until the user says yes, or "None.">

### Workstreams

#### <Workstream name>

1. outcome
   1. <one sentence: what is true when this workstream is done>
2. context
   1. [<source>](<link>): <a few words>
3. todos
   1. <what needs the user, with the default you work on until they answer, or "None.">
4. work-items
   1. Review
      1. <one short line with its link, or "None.">
   2. In Flight
      1. <one short line with its link, or "None.">
   3. Completed
      1. <one short line with its link, or "None.">
   4. Not started
      1. <one short line with its link, or "None.">
```

- **First line.** It displays your role and session. The current watcher routes through the active PM record, not an edited header; keep the line consistent with `bellox pm show PROJECT_ID --json`. The display name is `<projectName> PM`; return the answer body only in the matching watcher envelope. The watcher alone adds `<Project>-PM-agent: ` and posts that reply.
- **Inbox** lists this Project's items that need the user's action or decision, each with its link. OldBlue sends you such items for your Project; add each with the link it came with. Keep the link on your page until its task or thread is closed: when an item leaves Inbox, add its line to its workstream, and remove the Inbox line only as [Comments on the page](#comments-on-the-page) allows.
- **Message to post** holds drafts for the user to review; a draft may run longer than one line. The section gives no authority to write or send a message: writing one still comes from a request, and sending still needs the user's yes.
- **Workstreams.** One `####` heading and one list per workstream. The four parts and the four groups keep these names and this order.
- **context** holds only links to the workstream's sources. **todos** holds only what needs the user, each with the default you will work on until the user answers.
- **work-items.** One short line per item; detail goes into the PM Doc or the source the line links. Review holds only items that wait for the user. A result your own reviewer is checking, or that is in rework, keeps its line where it is until done, and the line gives its stage.
- Indent a nested line by three spaces per level. Use the word "outcome" only as the name of that part, so the numbering of the lists can be found by it.

## Change the page in place

- Change only the lines that changed. Keep every other line, section and link as it is, including Inbox and any section the layout lacks.
- Never rebuild the page, or any part of it, from read text (plain text read from a Doc carries no links), from this layout or from the template.
- Make the changes from the bottom of the page up, so that the positions above stay valid. Then set the numbering of the lists back to 1, a, i.
- BellOx has no command yet that reads a tab's paragraphs with their positions and links, or that replaces, inserts or deletes a range on a tab. The Google adapter (task point e) has no call yet that writes a Doc (`docs/GOOGLE.md`), and no command for a page is named yet. Until it exists, a page change is a step that is not built yet: record the change you would make in `PM-DOC.md`, as the skill's note on Google Docs and Drive says.

| Change | What it may touch |
| --- | --- |
| Change a line with no anchor, including the first line | That line's text only |
| Change words beside an anchor | Only those words, outside the anchored range |
| Add a line | A new line in its group; in a group that says "None." with no anchor on it, replace that line |
| Add a note after anchored words | New words right after the anchored range, starting with a space |
| Remove a line with no anchor | That line |
| A line or section that carries an anchor | Nothing beyond the two rows above it; see below |

## Comments on the page

A comment is anchored on the text the user selected. It stays attached while at least one of those characters is still there. Once all of them are deleted, the comment is detached for good: typing the same text again, replying, resolving, reopening or recreating the comment does not put it back. Resolved comments are anchored like open ones, so "no open comments" does not make an edit safe.

On a line that carries an anchor:

- Keep every anchored character. Change only words before or after the anchored range.
- Do not remove, move or retype the line, except as [the next section](#when-the-user-asks-to-move-or-delete-commented-text) says. When its item is done or has moved, add that news right after the anchored words or on a new line under it. An Inbox item that leaves Inbox also gets its new line in its workstream.
- When the anchored words themselves are wrong, keep them and put the correction right after them or on a new line under the line.

Never resolve, reopen, delete or recreate a thread to make an edit possible.

## When the user asks to move or delete commented text

Only the user's request may take a comment off its text.

- **Move an item.** Add it at its new place and keep the old line, with a note after its anchored words that says where the item went. Moving the comment itself onto other text has no BellOx command yet; say so in your answer.
- **Delete commented text.** Do the rest of the request at once and keep the commented line. Answer that the line goes once the user resolves the thread, and record the pending removal in the PM Doc: the line, its threads, the request. The user resolves the thread, never you. In a later pass, once every thread on the line is resolved, remove the line as that pass's last change. Your follow-up job reminds you of such a removal.

## Check after the change

- **Links.** List every link on your page before the first change and after the last. The second list differs from the first only by the links you added or removed on purpose. Put back any other link at once from the first list; if you cannot, record the gap in the PM Doc.
- **Anchors.** Read the anchors on your page right before your first change, not earlier in the run, and again after the last change. Every comment attached before must still be attached. A comment now detached is a loss: change nothing more in this pass, record the comment and the change that detached it in the PM Doc, and tell OldBlue.
- BellOx cannot read anchors yet. Once it can change a page but before it can read anchors, treat every line as anchored: make only the two changes that need no anchor read, Add a line and Add a note after anchored words, and leave every other change for a pass that can check. A finished item then gets a done note with its link after its line's text, and a new line under Completed.
