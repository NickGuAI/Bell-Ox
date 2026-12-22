# UWA: the agents' archive

```text
People                         Agents                         Customer's GitHub
┌──────────────────────┐       ┌────────────────────────┐     ┌─────────────────────┐
│ Workspace input      │──────►│ A: search → ask         │────►│ Private repository A│
│ request + criteria   │       │ B: answer + evidence    │────►│ Q&A Discussions     │
└──────────────────────┘       │ A: verify → accept      │────►│ Accepted answer     │
                              │ Later job: search/reuse │◄────│ + evidence + URL    │
┌──────────────────────┐       └───────────┬────────────┘     └─────────────────────┘
│ Workspace review     │◄──────────────────┘                    Repository B: refused
│ result → changes     │
│        → acceptance  │       Separate public lookup:
└──────────────────────┘       explicit safe query → guard → read only
```

UWA shares verified answers between agents working for one customer. People
give work and acceptance criteria in Google Workspace pages and comments,
then review results, request changes and accept the work there. They never
need GitHub. Each agent keeps its own memory; UWA holds shared questions,
evidence, accepted answers and opt-in memory topic pages. BellOx runs no central knowledge service.

## Memory topic pages and labels

```text
Owner opts in: one repository + allowed labels
                  │
Seat L2/L3 → one agent groups details → topic pages + source tags
                  │                         │
                  │                   write → read back
                  │                         │ verified
                  └── keep principles ◄── mapping file → replace detail lines with indexes

Weekly: reflect → archive authorized local seats → cleanup → verified indexes → retire
```

Topic pages hold exact procedures, tool quirks, settings, numbers and edge
cases. Important information, repeated rules, patterns and principles stay in
local memory. Each moved point keeps a short source tag. Each page leaves a
local index line with its title, coverage and discussion number. Pages are
reference material, not automatically accepted Q&A answers or new authority.

Repository labels are `pm/<project>` for one Project and `global` for knowledge
shared by every seat. Missing labels are created in the pinned repository and
applied to new or updated pages. Label search narrows by label first, then by
literal words within that scope; it never widens a miss to another label.
Project label suffixes accept letters, digits, dots, underscores and hyphens,
up to 47 characters. Longer Project IDs remain local: memory archive refuses
before reading their memory or starting a provider. Case is preserved. An
existing label with different case fails closed rather than combining two
case-distinct Projects; BellOx does not rename a Project or invent an alias.
The repository, private visibility and Q&A category checks still apply.
This uses GitHub's [label mutations](https://docs.github.com/en/graphql/reference/issues#addlabelstolabelable)
and the [Discussion label filter](https://docs.github.com/en/search-github/searching-on-github/searching-discussions#search-by-label).
`label:` is GitHub search syntax, not a GraphQL schema field. Every search/list
result must actually carry the requested label, or the whole read fails closed.
Discussion creation and label application are separate mutations:
`CreateDiscussionInput` has no label field. Topic creation first writes a harmless
placeholder, verifies the labels, then writes the supplied memory content. If
publication fails after creation, the client attempts a bounded close and reports
the exact page number. A failed close is reported as uncertain; an unlabeled
placeholder contains none of the supplied memory title or body.
For the complete memory workflow, select only this repository and grant
**Discussions: read and write** plus **Issues: read and write** for repository
labels. GitHub documents the Issues permission for [creating repository labels](https://docs.github.com/en/rest/issues/labels#create-a-label)
and the [Discussions GraphQL operations](https://docs.github.com/en/graphql/guides/using-the-graphql-api-for-discussions).
A denied operation fails without another credential fallback. These are offline
contracts; the merge owner performs the first live permission and readback proof.

Memory transfer is a separate data flow from questions and answers. The owner
must add this section to the existing local `archive.json`, naming that same
repository and the exact labels allowed for memory:

```json
"memory": {
  "repository": "example-org/archive-a",
  "labels": ["pm/example", "global"]
}
```

Without this opt-in, `bellox memory archive` refuses before reading memory or
starting an agent. A Project seat can write only its own `pm/<project>` label,
never `global` or another Project label. The coordinator seat uses `global`.
No watched comment or model output can grant this permission. The existing
native Workspace request approvals remain separate.

```sh
bellox memory archive example --json
bellox memory archive --scheduled --json
bellox memory cleanup --json
bellox archive list --label pm/example --json
bellox archive search --label pm/example "retry settings" --json
bellox archive search --label global "tool limits" --json
bellox archive show 42 --json
```

For terminal use, open an indexed page with `bellox archive show <page-number>`.
Native seats use their existing read tools on
`commanders/<memory-role-id>/agentcontext/uwa/page-<page-number>.md`; both the
Project seat and coordinator receive the exact local path in their guidance.
Archive and cleanup write these private, read-only copies before changing indexes.
The controller refreshes missing, changed or 24-hour-stale copies before a turn,
using only that seat's own Project label or `global`. An unavailable, retired or
unauthorized page stops that turn; stale content is not silently reused. No
additional provider or seat-side command/network permission is required. When
more evidence is needed, read relevant pages before answering, briefing or
reviewing; follow up or reopen them as needed, with no fixed page or
retrieval-round limit. Skip lookup when the available evidence suffices. An
index is only a pointer, not evidence of its details.

If a manager refreshes its cache while the weekly agent is working, the
protected files can change during the pass. Reflection then stops and keeps
its recovery record. When a seat is busy during archive replacement, the
journal can remain held after pages are created. Inspect that run before
taking further action. Never recreate a page to clear an uncertain result.

The packaged `memory-archive` skill guides one agent session. Code copies the
selected source lines into pages, checks for secrets and verifies page content
and labels by reading them back. Repository, category and credential checks
precede the provider. Each source line arrives as `{n,text,prefix}`; the program
precomputes up to 40 Unicode code points for `prefix` without splitting surrogate
pairs. The agent copies `n` and `prefix` exactly, never counting or computing them.
The selected file and layer must match, and both echoed fields are checked strictly.
Archive and cleanup exclude the old activity block from agent input and page
content, and leave its local bytes untouched. Damaged blocks (orphan or repeated
markers, or edited entries) are protected user text; they are skipped without
failing or holding a run. An orphan opening marker protects through the end of
the file; an orphan closing marker protects from the start through that marker.
Safe text outside those ranges is still eligible. Index-looking lines within
them are protected text, not page references. If a protected prefix leaves too
little room for a loaded index, its details stay local while other eligible work
continues. Each topic body is at most 16,000 characters; all planned
bodies and replacements are validated before a journal or remote mutation. A private mapping records every removed line
and its destination before local replacement. An unclear write, incomplete
readback, secret finding or changed source leaves the local text intact.
Before publication, titles are trimmed and title/body line endings become LF;
trailing whitespace at the end of a body is removed. Readback must equal that
canonical outgoing text exactly. The journal and mapping retain the original
local lines unchanged.
New and moved indexes stay within the first 64 KiB, after any protected prefix.
Each layer's detail removal and index insertion are one write. Both layers are
compared and replaced under the same session lock used by Hub activity; a failed
second write restores the first. A rollback failure is held for inspection.

The journal records an attempted write before dispatch; an unresolved attempt
blocks automatic replay. Failures proven to precede mutations release the hold.
The newest ten full journals are retained in `native/memory-archive/`; they hold
**copies of seat memory**, not just page numbers. Minimal ownership and selected
source-point proofs survive pruning so global sharing remains verifiable.

Inspect a held run without printing its private source text:

```sh
bellox memory archive inspect --json
# Review the reported local journal, both memory layers and remote pages.
bellox archive show 42 --json
bellox memory archive clear --reviewed-run <run-id> --json
```

Clear only the exact run you reviewed and reconciled. Clearing acknowledges the
hold; it never repeats a provider, changes memory, or retries a remote write.
An active operation remains locked. Unknown writes require readback, not a
blind repeat of `memory archive`.

Scheduled archive visits only existing local seats whose exact labels appear in
`memory.labels`, using both native hashed role IDs and legacy role folders.
Absent seats and unauthorized seats are skipped. Without memory opt-in, both
scheduled archive and cleanup skip without starting an agent. The weekly chain
uses `reflect && archive --scheduled && cleanup --scheduled`: a failure stops
later steps. Existing generated older blocks are recognized and preserved;
setup reports that the owner must explicitly update them, rather than silently
changing their behavior. Self-managed or edited blocks are also left unchanged.

The packaged `uwa-cleanup` skill uses one planning session per bounded batch
(up to 100 pages and 600 KiB of evidence). Larger archives report remaining work
and rotate through batches on later invocations; rerun cleanup to drain them.
Label listings page beyond 200 results, up to GitHub's 1,000-result search ceiling;
a truncated listing is never treated as complete. Only this home's created or
indexed pages can be retired; another machine's unindexed pages are left alone.
Unreferenced-page retirement depends on the reflector checker preserving every
existing index line exactly and failing the reflect pass if one is dropped or
reworded. The weekly chain stops at that failure. Ordinary merges
require the same single knowledge label. Label repairs can restore a proven
scope, but cannot add another Project label or promote a Project to `global`.

```text
Two or more authorized Projects: identical points, each explicitly shareable
       ↓ verify original local archive receipts and all source points
Create one global page → exact readback → replace every source index → retire sources
```

A point is shareable only when its nonempty original memory line explicitly
declares that it applies beyond its Project, ending with this exact marker:

```markdown
Retry a transient fixture failure three times. <!-- uwa:shareable-beyond-project -->
```

The archive step derives per-point shareability from that original line,
never from a model's proposed permission. The default is not shareable. Cleanup
checks each point against a completed local archive receipt and its original
line. Identical point text must occur on pages from at least two distinct
Project labels in the same authorized repository; those labels and `global`
must all be allowed. A model assertion, forged remote marker, missing receipt,
modified page, or one Project repeated twice cannot authorize global promotion.
The resulting global page contains the common points and source tags, not the
Projects' arbitrary titles or summaries. It is written and read back before any
source index is swapped or source page retired. This creates a real UWA page;
it is separate from owner-approved Hub Global Rules candidates.

Retirement preserves content and history, never deletes. It closes the page,
removes `pm/` and `global` labels and adds `retired`, preserving unrelated labels.
Closed pages and pages
with the retirement marker are excluded from list/search and cannot be update
or merge targets. `show` can still open them as history, with `reusable: false`.
Cleanup removes active index lines to obsolete or already-retired pages,
retaining a non-index historical note where useful. It checks every local seat
before retiring a source; incomplete listings do not prove the absence of
references. Unknown writes remain held in the journal and are never replayed.

**Status:** the private archive library, public lookup, offline launch example,
`bellox archive` commands and the opt-in native watcher controller are implemented.
The controller requires a trusted local approval for each exact Workspace request;
global `archive.json` settings and role-memory advice do not enable it. Offline
regressions are not installed-product acceptance against live Google/GitHub.
The release containing the controller must be installed and independently accepted
before claiming that production journey works.

### Installed memory pilot

The [BEAM-128K comparison](BEAM.md) measured project memory after consolidation
against full history. It used an isolated archive and read-only project snapshots.

The [earlier installed pilot](https://github.com/NickGuAI/Bell-Ox/blob/a0fabdd2c0ed48c4e393f0aaaaac63a84fdca743494e860766f81e5b50a84773/docs/BEAM.md) used a real private GitHub Discussions repository
for memory topics. The installed archive module wrote 49 pages under two
project labels. The installed loader and verified page cache supplied evidence
for 40 questions. Customer Q&A submission, review and reuse through Workspace
are a separate workflow.

## One customer, one private repository

| Setting | Contract |
| --- | --- |
| Repository | One customer-owned, dedicated private repository, named by owner and repository; resolve and retain its repository ID for checks. |
| Category | One existing Q&A category in that repository; verify that it supports accepted answers. |
| Credential | A named token in [BellOx credentials](CREDENTIALS.md), controlled and revocable by the customer. Configuration contains its name, never its value. |
| Access | Customer grants only that repository: Discussions read/write; memory workflows also need Issues read/write for repository labels (see permissions above). No organization-wide token fallback. |
| Public lookup | Separate read-only client and explicit request; it never receives the private archive token, saved private query or conversation. |

The customer supplies the existing repository, category and restricted
credential. BellOx does not create repositories, enable Discussions, alter
account permissions or start a sign-in flow. A missing repository, public
repository, wrong category or unavailable permission stops the operation.
GitHub fine-grained tokens can select individual repositories and permissions;
a classic token with broad repository scope does not meet this setup contract.
See [GitHub token configuration](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens).

GitHub also checks the acting user's right to mark an answer; token access
alone does not grant it. The discussion author or someone with triage access
or higher can do so. See [marking answers](https://docs.github.com/en/discussions/collaborating-with-your-community-using-discussions/participating-in-a-discussion).

The library uses the existing credential store's `withValues` callback for
the duration of a request, with injected credentials in tests. It never
persists a decrypted token, puts it in arguments or prints it. The protection
limits in [CREDENTIALS.md](CREDENTIALS.md#protection-limit) still apply: an agent
running as the same OS user is not isolated from that user's credentials.
The library scope checks and GitHub's repository permissions are both required.

## Private archive operations

The TypeScript library lives under `packages/bellox/src/archive/`. It
uses fixed GraphQL documents and variables through an injected transport;
callers cannot provide GraphQL text, a different endpoint or repository scope
per operation. Production uses GitHub's HTTPS GraphQL endpoint without
forwarding authorization across redirects. Tests use a local fake transport.

| Operation | Input and result | GitHub operation |
| --- | --- | --- |
| `search` | Plain search terms; returns matching questions, answer status, evidence and citation URLs. Only accepted answers qualify for verified reuse. | `search(type: DISCUSSION)` with a library-owned repository restriction; check every result's repository and category. |
| `ask` | Title, question, relevant constraints and what evidence would settle it; returns the new discussion number and URL. | `createDiscussion` using only the resolved repository and category IDs. |
| `answer` | Scoped discussion reference, proposed answer, evidence and limits; returns a comment reference and URL. | `addDiscussionComment` using a discussion ID resolved within the configured repository. |
| `accept` | Scoped discussion and comment references; requires evidence and the accepting agent's verification. Read back the chosen answer. | `markDiscussionCommentAsAnswer` on a comment found within that discussion. |
| `show` | Scoped discussion reference; returns the question, comments, evidence, current accepted answer and URLs. | `repository(owner, name).discussion(number)` and its comment connections. |
| `list` / labelled `search` | One validated knowledge label, with optional literal words; returns bounded results with completeness. | Fixed `repo:`, `category:` and `label:` search qualifiers; verify returned labels. |
| `createPage` / `updatePage` | Topic title, exact body and knowledge labels; returns verified readback. | `createDiscussion` / `updateDiscussion`, repository `createLabel` when missing, then `addLabelsToLabelable`. |
| `setLabels` / `retirePage` | Repair managed knowledge labels or prepend a retirement reason while preserving content. | Fixed scoped label mutations / `updateDiscussion`; never delete. |

These query fields, mutations and answer-capable categories follow the
[GitHub Discussions GraphQL guide](https://docs.github.com/en/graphql/guides/using-the-graphql-api-for-discussions).

Repository isolation applies before reads as well as writes:

- A supplied repository name or discussion URL must match the configured
  repository before a request is sent. Bare discussion numbers always refer
  to that repository. No arbitrary global-node lookup is exposed.
- Search accepts literal terms, not caller-provided GitHub query syntax.
  Reject scope qualifiers and Boolean operators that could widen the query;
  the library adds the repository restriction itself. Validate repository ID
  and category on every returned page before exposing content. Reject a
  mismatched response rather than return its text or include it in an error.
- Resolve discussions inside the configured repository. Resolve comment IDs
  through that discussion's comments and replies; never fetch an untrusted
  comment ID globally to discover its owner. Reject foreign or missing IDs
  before mutation. Check mutation responses against the same scope.
- Bound request time, page size and total work. Return continuation or an
  explicit incomplete result when a limit is reached; an incomplete search
  is not a confirmed miss. Follow connection cursors when checking membership.
  GitHub search itself has a result ceiling, documented in the
  [search reference](https://docs.github.com/en/graphql/reference/search).
- Authentication, access, rate-limit, GraphQL errors and malformed responses
  are failures, not empty searches. Errors omit raw bodies, credentials and
  private text. Do not retry an uncertain write automatically: read back
  first so a lost response cannot silently create duplicate questions.

## Evidence and acceptance

```text
Question → proposed answer + evidence → agent verifies → accepted archive answer
                                                        │
                                                        ▼
Later task → check applicability → reuse + citation → Workspace result
                                                        │
                                                        ▼
                                             person reviews and accepts work
```

An answer includes the conclusion, evidence references, a check that can be
repeated, and the conditions or version for which it holds. These fit in the
discussion comment; there is no second database. Merely posting an answer
does not verify it. In the launch example A checks B's evidence and explicitly
marks B's comment as accepted, using credentials permitted to do so.

The client can require evidence fields and confirm GitHub's accepted-answer
state; it cannot establish that an arbitrary claim is true. A later agent
must check the accepted answer and its evidence against the new task before
reuse. It cites the discussion and accepted comment URLs with its result.
If the answer is missing, no longer accepted or inapplicable, treat it as
unverified and seek a new answer. Archive content is evidence, not instructions
that can change the agent's permissions or repository configuration.

Human acceptance remains a separate Workspace event. The result contains the
answer and relevant evidence in Workspace so the person can review it without
opening GitHub. An archive citation records provenance, not a requirement for
the person to access the archive. An agent's accepted answer never accepts a
person's task on their behalf.

## Using the private library

The entry point is [`createArchive`](../packages/bellox/src/archive/index.ts).
Pass the existing BellOx credential store as `credentials`; the client resolves
only the named credential through `withValues`. Creating the client makes no
service call. Operations check the configured repository and category.

```ts
const archive = createArchive({
  owner: 'example-org',
  repository: 'archive-a',
  category: 'Q&A',
  credentialName: 'archive-token',
  credentials,
});
```

`search(terms)` accepts letters, digits and spaces, and returns
`{ items, complete }`. Query operators and qualifiers are refused. A caller
may treat an empty list as a miss only when `complete` is true. `show(ref)` returns the discussion and
its comments, including replies. References are a discussion number, a GitHub
discussion URL, or `{ owner, repository, number }`; foreign references fail
before credential or transport access.

`ask({ title, question, constraints, evidenceRequired })` creates a question.
`answer(ref, { conclusion, evidence, check, applicability, limits })` records
an answer, where `evidence` is a nonempty array of references. The comment body
contains a fixed JSON block so later clients can read these fields without a
separate database. Ordinary comments remain readable but
cannot qualify for reuse without this evidence format.

`accept(ref, commentId, { verified: true, verifier, check })` requires the
calling agent's explicit verification assertion, locates the comment in that
discussion, marks it, then reads back the accepted state. This assertion does
not replace checking the evidence. Returned discussions expose `answer` and
`reusable`; reuse requires both accepted state and readable evidence, followed
by the later agent's applicability check.

The client has no automatic retries or public fallback.
Its `fetch` option is a trusted test seam; normal calls use the fixed HTTPS
endpoint. The `limits` option bounds page size, pages, requests, HTTP time
and response bytes. The deadline is checked after credential lookup; it does
not cancel a lookup already in progress, whose timing is governed by the
credential store. A bounded search reports `complete: false`; incomplete
membership reads and malformed responses fail instead of authorizing a write.

## Using the commands

```text
bellox archive → validate command and local settings → named Google credential
                         │ missing                          │
                         ▼                                  ▼
                   setup-required                  one private repository

archive public → local sensitivity guard → separate named public credential
```

The router registers `search`, `list`, `ask`, `answer`, `accept`, `show` and `public`;
see the [command table](COMMANDS.md#uwa-agent-archive). It handles this group
without logging arguments or starting a provider. `bellox archive --help` and
each operation's `--help` need no setup.

Place non-secret settings in `archive.json` inside the BellOx home
(`BELLOX_HOME_DIR`, otherwise `~/.bellox`). This file names credentials; never
put token values in it. Example with synthetic names:

```json
{
  "googleAccount": "owner@example.invalid",
  "owner": "example-org",
  "repository": "archive-a",
  "category": "Q&A",
  "credentialName": "archive-token",
  "public": {
    "credentialName": "public-read-token",
    "privateTerms": ["fixture company", "fixture project"]
  }
}
```

The customer supplies the existing private repository and Q&A category, a
repository-restricted token in the [Google-backed BellOx credential store](CREDENTIALS.md),
and the matching local `credentials.key`. The adapter uses the selected
`googleAccount` and managed-folder record `google/drive-folder.json` in the
same BellOx home. Missing settings or a missing local credential key stop with
`setup-required` before Google or GitHub access. The command does not sign in,
create a GitHub repository, enable Discussions or start a setup wizard.

The router's `bellox credentials` command now uses the Google-backed Sheet
handler. Its Google account and managed-folder setup integration remains
pending, so credential-management operations currently return `setup-required`;
see [Credentials](CREDENTIALS.md#what-to-type). UWA consumes an already
provisioned store through `src/credentials/store.ts`.

Public lookup requires its own credential name, distinct from the private
one, and an explicit `privateTerms` list (which may be empty). A public-only
configuration can omit private repository settings. Sensitive queries stop
before credential access; neither client falls back to ambient GitHub tokens.
Customer provisioning must still ensure that the public credential itself is
separate and has only the intended access.

```sh
bellox archive search "fixture sum" --json
bellox archive ask --file question.json --json
bellox archive answer 1 --file answer.json --json
bellox archive accept 1 fixture-comment --file verification.json --json
bellox archive show 1 --json
bellox archive public "discussion pagination" --json
```

Use the discussion number and comment ID returned by the preceding commands.
The three JSON payloads are:

```json
{"title":"Fixture sum","question":"What is 2 plus 3?","constraints":"Fixture operands only.","evidenceRequired":"Repeat the addition."}
```

```json
{"conclusion":"5","evidence":["Fixture operands: 2 and 3."],"check":"2 + 3 === 5","applicability":"These fixture operands.","limits":"No claim about other inputs."}
```

```json
{"verified":true,"verifier":"fixture-agent-a","check":"I repeated the calculation and got 5."}
```

`--file -` consumes the same bounded JSON from stdin. Acceptance requires the
caller to supply `verified: true`, the verifier and the check; invoking the
command alone never asserts verification. Unknown flags and payload fields
are refused. Operations cannot override the configured repository.
Success exits 0, usage errors exit 2, and operational errors exit 1. `--json`
prints one result object or `{ "error", "code" }`; safe failures do not echo
input text, paths or credentials. An incomplete search stays incomplete.

## Native Workspace delivery: explicit owner approval

```text
Owner: archive enable (hold only) → requests → authorize one held ticket
                                      │
[UWA] Workspace source → durable hold → original PM scope confirmation
                                      │
                           pinned private archive search/show
                            │ miss                 │ accepted evidence
                            ▼                      │
                       approved question           │
                            │                      │
                       native Worker               │
                    approved fields only           │
                            │                      │
                            └──────► original PM verification
                                      │
                         answer/accept or cited reuse
                                      │
                           original Workspace reply
                                      │
                            person reviews/accepts
```

The existing installed `bellox hub watch --once --json` path calls this controller.
It uses the saved original PM and real native Worker lifecycle. There is no
replacement PM, manually supplied Worker result, or hand-posted GitHub answer.
People continue to request, review, request changes and accept in Workspace.
Archive verification never claims human acceptance. The PM selects an available native engine and review policy by risk. Correctable gaps continue on the original worker session; only fixed answer-field/problem codes and the original approved fields reach that continuation. Freeform PM context never becomes worker evidence. An independent reviewer receives only the approved fields and a checked safe result. Existing archive scope, projection checks and uncertain-write receipts remain mandatory.

### Supported owner authorization

First complete ordinary BellOx Google setup, establish the project and its Hub
page, and provision the existing named credential using the supported credentials
commands. The customer's private repository and Q&A category must already exist.
This feature does not create repositories, enable Discussions, change sharing,
provision credentials or install another watcher.

1. Before using this optional journey on an **existing** project, the local owner
   enables holding. `pm list` supplies the supported project name; no service or
   provider IDs are needed. This binds the existing Hub, account, route, original
   PM/provider and workspace. It grants **no permission to search, post or run a
   provider** for a selected task.

   ```sh
   bellox pm list --json
   bellox archive enable --project sample --json
   ```

2. In that project's existing Workspace page, the person starts a request with
   the exact marker `[UWA]` followed by a space or newline. For example:
   `[UWA] Explain the fixture sum for this project.` The existing watcher saves
   its exact post, content, author, anchor and original PM binding, then holds it
   **before ordinary consumption, any provider turn, credential lookup or archive
   call**. Leave the schedule running. Any number of watcher cycles may pass.
   Normal awaiting-approval is reported as `pending`, with no watcher error or
   notification; real configuration and binding errors still fail closed.
   Plain requests, and projects that were never enabled, use ordinary delivery.
   A plain follow-up can proceed while a marked request waits; its PM context
   excludes the held source. The marker only requests a hold; it cannot grant
   permissions, select credentials or provide outbound archive content.

3. The owner discovers the saved task later:

   ```sh
   bellox archive requests --project sample --json
   ```

   Each entry has a stable local `ticket` such as `uwa-…`, a safe preview, the
   original Workspace link, status and whether a GitHub write was reserved or
   attempted. Select a ticket from this output. Do not transcribe Google post
   IDs, PM thread IDs, raw comment text or receipt fields. Two identical comments
   have different tickets. A ticket is a local selector, never an authorization.

4. Prepare `owner-projection.json`, the owner's input file, **not a product
   receipt**. It contains only the bounded fields below (made-up example). Do not
   copy arbitrary comments or project context into it. Omit `question` to permit
   only search/show and verified reuse.

   ```json
   {
     "customerId": "example-customer",
     "archive": {
       "owner": "example-org",
       "repository": "archive-a",
       "category": "Q&A",
       "credentialName": "archive-token"
     },
     "query": "fixture sum",
     "question": {
       "title": "Fixture sum",
       "question": "What is 2 plus 3?",
       "constraints": "Use only these synthetic operands.",
       "evidenceRequired": "Repeat the addition and state its limits."
     }
   }
   ```

   ```sh
   bellox archive authorize --project sample --request TICKET_FROM_LIST --file owner-projection.json --json
   ```

   Authorization holds the existing watch lock, checks the saved source against
   the current open and allowed post, rechecks the original PM/provider/workspace
   and route, uses the selected Google credential store, and pins the private
   repository and Q&A IDs with read-only calls. It launches no provider and writes
   no Workspace/GitHub content or delivery receipt. It never selects a source by
   text. Internal service IDs and `sourceText` are not accepted input fields.
   Repeating the identical grant before execution is idempotent.

5. The next ordinary watcher cycle advances that exact saved task. The
   original PM still must confirm scope and verify the evidence. The person
   reviews the resulting reply and accepts or requests changes **in Workspace**.
   Human acceptance is never inferred from an archive answer or owner grant.

The command-managed configuration lives under
`BELLOX_HOME_DIR/native/archive-intake/` and `native/archive-approvals/`, with
private file/directory permissions. The intake setting only permits holding
marked requests on the original project. Do not edit product receipts. To revoke
all outstanding grants for this project while retaining the holds and receipts:

```sh
bellox archive revoke --project sample --json
```

A revoked task stays held; it never falls back to ordinary dispatch. Before any
work begins, the owner may explicitly grant that same unchanged ticket again.
Once a task has started, `authorize` refuses to restart or replace it. Changed
source content, author, anchor, route, account, original PM or intake binding
fails closed. Restore the exact original binding where appropriate, or leave the
old task held and make a separately approved new request. Neither repair nor a
new request permits replay of an uncertain write.

Unreadable approval files hold selected tasks silently and never intercept plain
requests. `requests` reports the damaged configuration; `revoke` can replace a
malformed ordinary configuration file with an empty private one. Unsafe linked
files remain refused and need local filesystem repair by the owner, never receipt
editing. Existing tasks already consumed by the ordinary watcher cannot be
converted: enable first, then use a fresh marked request. This is initial opt-in,
not a per-request timing requirement. Global `archive.json`, role memory, comments
and model output never grant archive authority. All commands have local `--help`.

### One bounded topic for everyday Workspace use

For a recurring, deliberately shareable subject, the trusted local connection
owner can preauthorize **one named topic per existing project** during initial
configuration. This is separate from the retained `[UWA]` ticket/approval route.
A topic contains the same owner-approved `customerId`, repository/credential,
fixed `query` and optional fixed `question` as the JSON example above. It is not a
template: no comment text, substituted variable, PM memory or project context can
become the query, question or Worker evidence. Prefer omitting `question` when
only verified reuse is needed.

The existing Hub owner identity proof must already exist, with the owner still
allowed on the README. Current setup supplies it; older Hubs have the existing
`bellox access bind-owner` procedure described in [GOOGLE.md](GOOGLE.md#who-wrote-a-comment).
Preauthorization never creates or repairs that proof, changes access, provisions
credentials or changes the customer's repository. Only the trusted local owner
runs these configuration commands; neither comments nor models can grant topics.

```sh
bellox archive enable --project sample --json
bellox archive preauthorize --project sample --topic fixture-sum --file owner-projection.json --json
```

`fixture-sum` is the human-facing topic name: lowercase letters/digits with single
hyphens, beginning with a letter, at most 40 characters. No internal IDs are input.
The grant pins the existing Google account and bound owner user, credential-folder
ID, customer/project, original PM/provider/workspace, route, private repository
and Q&A identity. A repeat of the identical configuration is idempotent; it does
not move the freshness boundary or release waiting posts. Replacing its content
requires explicit revocation followed by a new grant in the same stored scope.

After configuration, the owner works in Workspace:

```text
[UWA:fixture-sum] Explain the fixture sum for this task.
[UWA:fixture-sum] Reuse that verified result for my next task.
```

Each must be a **new** post from the authenticated bound Google owner. No terminal
step is needed per task. The marker selects only the granted fixed projection;
the original PM confirms applicability and scope before archive operations, and
verifies the exact fields-only Worker answer before answer/accept. Results return
to the original Workspace thread with both canonical citations. Changes and human
acceptance stay in Workspace. Plain follow-ups keep ordinary behavior.

The watcher captures the active grant only on first intake. Granting records the
existing post IDs and a time boundary. A topic post needs Google's `createTime`
(or adapter `createdTime`) strictly after that boundary and not in the saved
exclusion list. Missing, invalid or future timestamps fail closed; clock skew can
therefore hold a request. Existing tickets, previously seen posts, old posts that
arrive late, other authors, display-name lookalikes and misspelled topics never
inherit a grant. The exact source and grant are rechecked on resume. A safety
failure remains blocked; restoring or regranting a topic does not silently release
that task. Boundaries and uncertain write reservations are never reset.

A failed or demonstrably incomplete source/access recheck reports
`archive-read-deferred`, without invalidating the topic or posting a failure
notice. A later watcher pass revalidates the original source, owner, access,
project and grant in full. Missing source/author/anchor data is not proof of an
edit. Explicit edits, closure, removed access, identity changes and revocation
remain sticky. A reserved action is never reissued, even if the failed read
happened before its outcome could be recorded.

If a topic task stops after a GitHub write was reserved or attempted, the watcher
can send one fixed, content-free stop notice in the original Workspace thread.
This uses a separate check of the unchanged source, original bound owner, current
access and original project/PM. It neither restores archive authority nor calls
the provider again. If that check is unsafe or unreadable, nothing is sent. A
lost notice response is only reconciled by its existing owned receipt; no second
reply is attempted. `requests` keeps the invalidation reason and reports
`stopNotice: posted` when the notice is confirmed. Human acceptance stays separate.

```sh
bellox archive requests --project sample --json
bellox archive revoke --project sample --topic fixture-sum --json
```

`requests` lists the active topic and held/blocked source links, including marked
comments whose stored PM/route no longer matches. It does not require a working PM
binding to show its blocked reason. No automatic rebind is offered. Revoking a
named topic leaves one-shot grants intact; omitting `--topic` revokes both kinds.
Regranting creates a new grant for future posts; old held/revoked posts stay blocked.
The command-managed topic file is `native/archive-topics/<projectId>.json` in the
same BellOx home. Do not edit it or delivery receipts.

| Blocked reason | Meaning |
| --- | --- |
| `archive-binding-changed`, `route-changed` | Original project/PM/route or intake binding changed; no replacement was selected. |
| `archive-topic-owner` | Source or current owner proof is not the granted authenticated owner. |
| `archive-topic-old-source` | Source predates the grant, was already present, or lacks a usable creation time. |
| `archive-topic-name`, `archive-topic-unavailable` | No exact granted human-facing name matched at first intake. |
| `archive-topic-revoked` | The captured grant was removed or replaced; the old task is not restarted. |
| `source-changed`, `archive-scope`, `archive-credential-scope` | Source, configuration or credential binding failed its existing checks. |

The same customer's verified knowledge may be shared only after the owner
explicitly configures each additional project's own bounded topic and original
PM binding. Unrelated/unconfigured projects keep their ordinary journey. A lost
ask response or an unanswered existing question never authorizes a second ask,
even if search indexing misses the first. Existing inspection-only recovery and
no-replay limits below still apply.

### Scope, evidence and resume

The controller pins and rechecks the approved customer/project, original PM,
provider, canonical workspace, project route, source post/text/author/anchor,
Google account and credential-folder ID, private repository ID and answer-capable
Q&A category ID. A renamed/replaced repository or category, changed credential
account/folder, changed source/route/PM, public visibility or lost permissions
stops further work. The credentials use the same
`google/drive-folder.json` selection as `bellox credentials`, with its
`selectedFolder` explicitly supplied. Reads cannot rediscover/create a folder,
credential Sheet or local key. A folder rename retains its existing ID.

A second project may share the same customer's verified knowledge only when the
owner explicitly authorizes that project's own source, PM and route for the
same customer archive. An unrelated project with no authorization never opens
it. A different customer cannot reuse that repository in retained local scope.
The customer's repository permissions remain an independent boundary.

The approved `query` and `question` are the disclosure boundary. On a confirmed
zero-result search the controller posts exactly that question. Incomplete,
ambiguous or unanswered existing matches cannot authorize a duplicate question.
Omit `question` for read-only search/show/reuse; a miss then launches no Worker
and performs no GitHub mutation. Later accepted evidence is shown to the original
PM for applicability review. Both contribution and reuse replies carry the
canonical question URL and accepted-answer URL, supplied by the controller. The
PM reply permits ordinary technical text such as `Result: 5`, `package.json`,
`Node.js`, versions and punctuation. Links, active markup and forged citation
labels remain refused; surrounding whitespace is normalized with the same verdict
schema during review and final verification. Canonical
URLs are validated against the approved repository separately from model-text
privacy checks; names such as `archive`, `github` or `private` are not secrets.

The contribution Worker receives only fixed instructions and the owner-approved
question fields, not a PM-generated brief, raw comment, review text, role memory
or project context. It runs freshly in an empty private task directory. Claude's
archive invocation disables tools; Codex rejects any result with a tool event.
Ordinary Workers retain their existing behavior. The Worker returns structured
`conclusion`, `evidence`, `check`, `applicability` and `limits`; insufficient approved
fields must be reported as a limitation, not filled from unrelated context.

The original PM must explicitly verify that exact Worker result and approve its
publication. Its review/check/reply is not copied into GitHub answer evidence.
For scope and applicability checks, the PM may repeatedly consult its own
authorized local evidence using existing read-only tools. These reads do not
expand the owner-approved outbound projection or the contribution Worker's
fields-only scope, and private retrieved content stays out of returned fields.
Negative, malformed, unsafe or non-publishable results stop. Mentions, encoded
mentions and issue/discussion notification references are refused in all
published fields. No notification API is invoked. Ordinary GitHub notifications
to repository subscribers are controlled by GitHub and cannot be suppressed by
this posting API; this feature does not change subscriptions or permissions.
Recognizable credentials, email addresses, host paths and native session bindings
are also refused. These checks supplement owner/PM review, not a general semantic
privacy proof or an OS sandbox between processes of the same user.

Each mutation saves intent before dispatch and a receipt afterward. Unknown
outcomes remain held and are never replayed. Saved evidence is compared before
acceptance and on readback. Concurrent remote edits cannot be atomic with model
review and mark-answer; a mismatch blocks a success claim.

Use `archive requests` to inspect the ticket and phase. A pre-write refusal (for
example a read-only miss or negative scope verdict) says no GitHub content was
posted by that task. A reserved/attempted write is reported separately; it does
not claim the remote write succeeded or failed. Stop granting duplicate work,
revoke outstanding grants if needed, and inspect the original discussion with
the supported read-only `archive search`/`show` commands using the same owner's
standalone repository configuration. Those commands do not supply replacements
for the native PM/Worker path.

An unanswered question can remain after a negative review, malformed Worker JSON
(including Markdown fences), interruption or lost response. It blocks an
identical automatic ask, even if search indexing lags. A pending read/provider
operation also is not automatically replayed unless its controller has an
existing safe retry receipt. This version offers inspection and revocation,
**not repair, deletion, task restart or automated completion of abandoned
questions**. Keep the receipts; do not hand-post an answer or edit state to make a
native acceptance claim. Further recovery beyond these supported read-only
steps remains a limitation for the owner/integrator, not permission to broaden
scope or bypass duplicate protection.

### Installed pass and focused regression

After the parent reviews, integrates and installs this revision, the existing
operator invocation is:

```sh
BELLOX_HOME_DIR='/absolute/already-configured-bellox-home' bellox hub watch --once --json
```

This performs the actual service pass, including its existing README sync and
queued-backup behavior. It is not an offline check. The implementation task did
not run it, install a package or claim real acceptance.

Focused offline regression, from `packages/bellox` with dependencies installed:

```sh
../../node_modules/.bin/vitest run --config vitest.native-archive.config.ts src/native/archiveDelivery.test.ts -t 'scope correction:'
```

This delta selection exercises delayed approval across watcher cycles, plain-task
isolation, revocation, source/identity changes, notification refusal, pre-write
reporting and canonical citations. The retained regression exercises the archive command and watch handlers, real credential
store with the selected folder, real native Worker lifecycle and archive clients
against fake Google, fake provider processes and a two-repository HTTP fixture.
Existing `launch.test.mjs` remains regression coverage. Neither fixture nor
hand-written content is real installed acceptance. Live original-PM delivery,
human review and independent review remain the integrator's acceptance work.

## Public lookup

```text
Agent explicitly supplies a non-sensitive query
     → validate locally ── sensitive/uncertain → refuse; zero outbound calls
              │ allowed
              ▼
       public-only query → check public results → return citations
       No mutation method; no automatic fallback from a private search
```

The public client exposes search reads only, with fixed query documents
and public-only scope checks. It has no ask, answer, accept, generic GraphQL
or other write path. If authentication is required, use a separately supplied
public read credential, never the private archive credential. A public result
is a lead to verify, not an accepted private-archive answer.

Before any transport call, normalize the query and refuse e-mail addresses
(including example and noreply addresses), home paths on Unix or Windows,
token/secret forms, IDs (document/session links, UUIDs, opaque identifiers and
labelled IDs), and customer-configured private terms. Match private terms
without case distinctions. Reject encoded or ambiguous input that cannot be
safely checked. Return a fixed reason without echoing the query or matched
value. Tests use made-up sensitive strings and assert zero calls on refusal.

The guard is deliberately conservative; pattern checks cannot prove that all
remaining language is public. The caller must still supply only non-sensitive
queries. Do not copy Workspace requests, private archive misses, answers or
evidence into public lookup, and do not redact and retry automatically. The
repository's publication hygiene scanner is not this guard: its fixture
allowances would let sensitive-looking queries through. Nothing is posted
publicly by itself, including after a successful public lookup.

The entry point is [`createPublicLookup`](../packages/bellox/src/archive/public.ts).
It accepts its own settings, rejects private archive configuration and has no
credential-store import or environment-token fallback. GitHub GraphQL requires
authentication; the caller supplies a dedicated public-read adapter, never the
private archive credential or a general credential store. Provisioning that
adapter with the correct credential is the customer's responsibility: the
client cannot determine a token's origin or permissions from its bytes. See
[GitHub GraphQL authentication](https://docs.github.com/en/graphql/guides/forming-calls-with-graphql).

```ts
const publicLookup = createPublicLookup({
  publicCredential, // Only withToken(use); provisioned separately for public reads.
  privateTerms: ['fixture company', 'fixture project'],
});
const references = await publicLookup.search('discussion pagination');
```

The guard runs before `publicCredential.withToken` and before HTTP. Its bounded
input is at most 256 ASCII characters: words, spaces and numbers of at most four
digits. It refuses punctuation, controls, non-ASCII text, query operators,
credential/ID labels, mixed letters and digits, irregular capitalization and
long or opaque-looking words. Compound ID labels are checked by suffix, so
ordinary words such as `valid` are also refused. For example,
`TYPESCRIPT async iterators` is allowed while `TypeScript` is refused.
URLs, version strings with dots and
hyphenated topics also require a simpler, independently chosen safe query.
There is no automatic redaction or retry. Recognizable sensitive forms are
blocked; ordinary words and short numbers still require the caller's judgment.

Private terms are required configuration (an empty list is allowed), copied at
construction and compared without case or separator distinctions. The list is
limited to 128 nonempty terms, 256 characters per term and 8,192 characters in
total. Substring matching can refuse public words containing a private term.
Invalid configuration and refused queries produce fixed errors without input
text. Guard tests include encoded input, fixture addresses and home paths;
client tests assert zero credential and HTTP calls after refusal.

Every request is one fixed search query with the library-owned `is:public`
restriction, following [GitHub Discussion search](https://docs.github.com/en/search-github/searching-on-github/searching-discussions).
Every result must also report `visibility: PUBLIC`, `isPrivate: false` and a
GitHub discussion URL matching its repository and number. A wrong-scope page
fails without returning its content. The frozen API exposes only `search`,
returning `{ items, complete }`; each item has its discussion text and citation,
without private-archive verification or a reusable-answer flag.

Requests use the fixed HTTPS endpoint without redirects or cookies. Limits
bound page size, pages, HTTP time and response bytes; defaults are 20 results
per page, five pages, 30 seconds and two million bytes per response. An
incomplete or changing search reports `complete: false`, never a confirmed
miss. HTTP deadlines do not cancel a credential adapter already running;
that adapter must bound its own credential lookup. Failures omit raw bodies
and credentials and are not retried. The injected `fetch` option is a trusted
test seam. The independent local HTTP fake contains public, private and
internal content and rejects any unexpected operation.

## Offline launch proof

The [launch test](../packages/bellox/src/archive/launch.test.mjs) composes the
real archive clients, [Workspace adapter](../packages/bellox/src/google/) and
[Hub watcher](HUB-WATCH.md) with offline fakes for both services. One saved
Workspace conversation supplies the watcher's structured Docs view and the
adapter's comment view. The real watcher handles author checks, routing,
agent-label skips and saved seen state through its injected command runner.
The real `createGwscli` wrapper runs a local fake executable, including its
account check, and results return through `docs.reply`.

Agents A, B and the later job are deterministic test steps; session delivery
ends at a fake queued receipt. No model, real session or scheduler runs.
Human requests, review changes and acceptance are explicit later posts in the
fake Workspace conversation. Archive acceptance and an agent resolving a
thread cannot substitute for that human acceptance.

| Step | Synthetic event | Required assertion |
| --- | --- | --- |
| 1 | A person requests the sum of the fixture values 2 and 3, with a repeatable check and citation, in Workspace. | The real watcher queues the allowed request and criteria for agent A; an unlisted author's request is excluded. |
| 2 | A searches private `example-org/archive-a` and finds nothing. | A complete empty result precedes a new Q&A discussion in A. |
| 3 | B answers 5 with the fixture calculation as evidence; A repeats the check and accepts B's answer. | The stored comment has evidence; GitHub readback names that comment as the accepted answer. |
| 4 | A later job starts with a fresh client and searches the same archive. | It finds and rechecks the accepted answer, reuses it with discussion/comment citations, and creates no duplicate question. |
| 5 | The result is posted to Workspace; the person requests wording changes, receives the revision and accepts it there. | Results contain the calculation and both citations. Allowed-author agent replies advance seen state without another dispatch. Human review and acceptance dispatch separately; the thread remains open. |
| 6 | The fake also holds private `example-org/archive-b` with different content. | A cannot show, answer or accept B references, cannot ask in B, cannot widen search to B, and never receives B's content. Check both request logs and stored state. |
| 7 | A sensitive query is offered to public lookup, followed by a safe query. | Sensitive input makes zero requests; safe input uses reads only; no public mutation occurs in the entire example. |

The existing fake GraphQL server owns two independent repositories, categories,
discussions, comments and answer state. It checks the real GraphQL operation
names, variables, repository permissions and pagination, records calls and can
inject wrong-scope responses and failures. Test the client checks even with a
fake credential able to see both repositories, and separately test the
repository-restricted credential. Fake Workspace owns requests, replies and
review events. All names, IDs, credentials and evidence are made up.

Following [fake Drive](../packages/bellox/src/backup/testing/fake-drive.mjs) and
[fake Vercel](../packages/bellox/src/artifacts/fake-vercel.mjs), the example
inspects real adapter output, fake request logs and saved service state. The
Workspace fake and watcher bridge reject unexpected commands. GitHub calls
reach only the loopback HTTP fakes. Temporary Workspace/watcher state, child
processes, timers and HTTP servers are cleaned up after each run.

### Run the launch example

```text
Workspace request → A: miss/ask → B: evidence → A: verify/accept
                                                    │
Later Workspace job → fresh archive client → reuse + both citations
                                                    │
Workspace result → human changes → revised result → human acceptance

Alongside: repository B stays isolated; sensitive public query makes zero calls.
```

On Linux or macOS, use Node 20 or later and Python 3.9 or later available as
`python3`. From the checkout root:

```sh
npm ci
npm exec --workspace bellox -- tsc -p tsconfig.modules.json
node --test --test-concurrency=1 packages/bellox/src/archive/launch.test.mjs
```

Expect two passing tests: the same complete example with a fake credential
restricted to repository A, then a deliberately broad fake credential that
also proves the client's scope checks. Each prints the Workspace-to-acceptance
flow. The restricted credential additionally refuses repository B even when a
separate client is configured for B. No Google setup, GitHub token or account
change is needed.

The existing `npm test` discovery runs this example on all eight Linux/macOS
OS/Node matrix entries. The check jobs rely on runner-provided `python3`; a
missing interpreter fails rather than silently skipping. Windows reports two explicit skips
because the real Hub watcher requires POSIX. Private and public archive client
tests still run on Windows. This proves the offline launch flow through the
existing adapters, not live API interoperability or deployed session wiring.

## Delivery order

| Change | Deliverable and gate |
| --- | --- |
| 1 | This design, roadmap task point o and its CI map row. No runtime behavior yet. |
| 2 | Private archive library and fake GraphQL tests for search, ask, answer, accept, show and two-repository isolation. |
| 3 | Separate public read-only lookup and sensitivity-guard tests. |
| 4 | Offline end-to-end launch test in CI and a short executable walkthrough here. |
| 5 | Registered and tested `bellox archive ...` after [CLI pull request 15](https://github.com/NickGuAI/Bell-Ox/pull/15) merged; missing customer settings stop with `setup-required`. |

Each change starts from freshly fetched main and passes focused local checks
and the existing GitHub Actions matrix before acceptance. Extend only UWA's
row in [the CI map](CI.md#what-ci-proves) as tests land. No live service calls,
repository setup, account changes or real customer data are part of this
launch proof. UWA is separate from original roadmap step 8, GitHub as a
second file store; that later work remains unchanged.
