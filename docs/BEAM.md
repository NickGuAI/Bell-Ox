# BEAM-128K memory pilot

**17/40 full-credit answers · 66.6% mean across ten abilities**

[Evaluated source](https://github.com/NickGuAI/Bell-Ox/commit/672b31cae7e2a7d5021ebc9f94a2b3f79218afa69518ca57f738e908167de13d) · [BEAM conversations](https://github.com/mohammadtavakoli78/BEAM/tree/b2da22eac88bb0874c64665f13457eb99835774a/chats/100K) · [Memory guide](MEMORY.md)

This single run used the first two synthetic conversations in the 128K group,
with all 20 questions in each. The source directory is named `100K`.
The 388 messages used 132,613 and 132,737 tokens
in the two serialized inputs. BellOx moved 130 lines to 49 private topic
pages. The two managers' combined L2 and L3 load fell from 55,749 to 20,957 bytes
(62.4% smaller). Reading selected details added 606.9 tokens
per request on average.

The system earned full credit on all four knowledge-update questions.
It earned full credit on one of four questions that required recognizing
missing information and on none of the four event sequences. Each ability has only
four examples, so these scores describe this sample.

## What the managers remembered

| Ability | Full credit | Score |
|---|---:|---:|
| Abstention | 1/4 | 25.0% |
| Contradiction resolution | 0/4 | 62.5% |
| Event ordering | 0/4 | 35.2% |
| Information extraction | 2/4 | 87.5% |
| Instruction following | 3/4 | 87.5% |
| Knowledge update | 4/4 | 100.0% |
| Multi-session reasoning | 2/4 | 68.8% |
| Preference following | 3/4 | 87.5% |
| Summarization | 0/4 | 62.3% |
| Temporal reasoning | 2/4 | 50.0% |
| **All ten** | **17/40** | **66.6%** |

The run returned 40 answers. The blind judge graded 40 complete
rubric sets. A missing answer or rating earns zero. Each criterion receives
zero, half or full credit. For nine abilities the score averages the criterion
credits within a question, then averages the questions. Event ordering uses
normalized Kendall tau, following BEAM's reporting script. A full-credit
answer meets every criterion. For ordering it must also have perfect event
coverage and order. The mean gives each ability equal weight.

Of 103 individual criteria, the judge marked
57 satisfied and 25 partially satisfied. The judge flagged
6 low-confidence criteria and 2 low-confidence event alignments.
All ratings stand as returned. The event-coverage F1 was
30.0% across the four ordering questions.

## What the agent loaded

| Measurement | Before reflection | After reflection | After archiving |
|---|---:|---:|---:|
| L2 working memory, bytes | 55,489 | 55,489 | 20,697 |
| L3 durable memory, bytes | 260 | 260 | 260 |
| **Total bytes for both managers** | **55,749** | **55,749** | **20,957** |

| Context cost | Tokens |
|---|---:|
| First manager, local memory before → after | 5,988 → 1,838 |
| Second manager, local memory before → after | 5,898 → 2,475 |
| Retrieved passages across all questions | 24,275 |
| Retrieved passages per question, median | 584.5 |
| Retrieved passages per question, maximum | 1,177 |

The 40 answers used 103 page selections across both managers.
With 20 requests per manager, the local notes plus selected passages
averaged 2,763.4 tokens per answer. The original
working notes averaged 5,943.0 tokens per manager before reflection.

Counts use `o200k_base` on each text segment. They
exclude prompts, model output, preparation, routing, judging and transport
metadata. They measure context size.

## How the pilot worked

1. **Freeze the notes.** A fresh model turn for each conversation saw the
   full history alone. It wrote working notes for an isolated manager. Neither
   the probes nor the grading keys were available to these turns.
2. **Organize and archive.** The locally installed CLI ran `bellox memory reflect`.
   The installed weekly archive module grouped details, wrote them under two
   distinct project labels in one private GitHub Discussions repository and
   verified each page before replacing local details with index entries. Search
   returned 49 of 49 pages. The managers had 49 verified local page copies.
3. **Answer once.** A catalogue turn per project assigned up to four pages
   per question from titles and summaries. Each answer came from a fresh
   turn with the question, the corresponding manager's rules and index,
   and only the selected passages. Original histories and grading keys
   stayed out of those turns.
4. **Grade blind.** Separate turns received disjoint batches of ten questions,
   answers and original rubrics, with no product name, chat history or
   memory store. Separate Codex sessions with `gpt-6-astra` handled preparation, routing,
   answering and grading. Answers used low reasoning effort and ratings
   used medium effort.

## Scope

This small sample measures recall through the installed memory pipeline.
The harness used a restricted GitHub CLI transport for the private repository
and an isolated Codex planner. The archive first creates an empty topic,
verifies its project label and fills it with content. The harness resumed
one saved plan after a local pre-dispatch stop. No question, model plan or
page creation was repeated. This pilot did not exercise credential onboarding,
a system timer, a second tenant, or a live customer workspace. The same
model family supplied answers and ratings. Batched grading and the small
sample limit comparison with public benchmark results. There was no
full-history comparison run, so the score cannot establish a change in
accuracy.

The managers started from empty private directories. Reflection ran once and completed with all checks
passing. Migration of existing installations, failed-run recovery,
cross-project promotion and weekly duplicate cleanup were outside the
measurement. The score applies to the [evaluated build](https://github.com/NickGuAI/Bell-Ox/commit/672b31cae7e2a7d5021ebc9f94a2b3f79218afa69518ca57f738e908167de13d).
The additional safeguards for retired records, concurrent edits and lock
handling in the integrated code have a separate source review.

The public report contains aggregate measures only. The source and package
review covered 108 package entries and checked the source changes for
private identifiers, credential patterns and matching 14-word sequences from the evaluation. The archive
review checked project labels, page ownership and the passages supplied to
each manager. Checks found no exposed private markers, copied evaluation passages
or cross-project page assignments in that scope. They cannot exclude all
paraphrases or establish isolation between customers.
