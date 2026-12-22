# BellOx project memory on BEAM-128K

**BellOx used 83.2% fewer tokens per answer and passed one more question out of 40.** Both systems used Claude Opus 5.5. One read the entire conversation for every question. The other used BellOx to organize the project once, consolidate its memory, and look up details as needed.

![Original rubric. BellOx used 36,592 tokens per answer against 218,396 with full history. Pass@3 rose from 24 to 25 questions.](beam-memory.svg)

[中文结果图 · PNG](beam-128k-zh.png)

## How project memory works

1. **Organize the project.** Before seeing the questions or grading keys, a project manager reads the conversation. It writes decisions to the project document, records durable facts in memory, and indexes topics in the [archive](UWA.md).
2. **Consolidate.** The scheduled memory routines run once. Across both projects, working and long-term memory shrink from 11,790 to 6,132 tokens, measured with the o200k tokenizer. All 166 summaries remain in the archive. Original messages are available separately so the manager can recover details a summary left out.
3. **Answer on demand.** The manager gets global rules, project rules, project records and compact memory. It decides whether to search or open project pages. Across 120 answers, it used no lookup for 70, one round for 40, and multiple rounds for 10.

For example, a summary recorded that a sprint plan existed but omitted which tasks belonged to each week. The manager opened the original plan in all three attempts. This is why BellOx keeps the source alongside the summary.

## Accuracy and consistency

Each question got three independent attempts. **Pass@3** counts a question once if any attempt earns full credit. **All three** counts it only if every attempt earns full credit. The mean score also gives partial credit.

| Scoring | Measure | Claude with full history | Claude with BellOx |
| --- | --- | ---: | ---: |
| Original | Pass@3 | 24/40 | **25/40** |
| Original | All three | 20/40 | **21/40** |
| Original | Full-credit answers | 67/120 | **69/120** |
| Original | Mean score | 79.49% | **80.37%** |
| Revised | Pass@3 | 28/40 | **29/40** |
| Revised | All three | 25/40 | 25/40 |
| Revised | Full-credit answers | 79/120 | **81/120** |
| Revised | Mean score | **87.39%** | 86.01% |

On the original rubric, BellOx scored higher and answered more questions consistently. With the revised rubric, it kept its one-question Pass@3 lead. Both systems got 25 questions right every time, and full history earned more partial credit overall.

### Why there are two scores

We kept the original scores and reviewed the grading keys against the source conversations. Two reviewers worked from the questions, keys and source histories without the candidate answers. The local revision changes 42 of 103 criteria across 18 questions. It distinguishes proposals from completed work, corrects dates and event order, and clarifies which metric a number describes.

For instance, the elapsed time between two milestones was 60 days, or eight weeks and four days. The original key asked for eight weeks. The revised key accepts the precise interval and requires dates consistent with the schedule being cited.

The same blind judge rescored both systems' existing answers to the affected questions. The other 22 questions kept their original ratings. The change between rows reflects grading, including variation between judge calls. The models generated no new answers for this revision.

## Tokens per answer

| API usage, averaged over 120 answers per system | Full history | BellOx |
| --- | ---: | ---: |
| Input | 217,631 | 35,906 |
| Output | 765 | 686 |
| **Input + output** | **218,396** | **36,592** |

Input fell **83.5%**. Total answer tokens fell **83.2%**. The counts include system context, cache reads and writes, and repeated input across tool rounds. Each value is rounded independently. The comparison covers answering only. Initial ingestion, periodic consolidation and grading are outside these totals.

## Run details

- [Evaluated BellOx source](https://github.com/NickGuAI/Bell-Ox/commit/a0fabdd2c0ed48c4e393f0aaaaac63a84fdca743494e860766f81e5b50a84773) · [BEAM source conversations](https://github.com/mohammadtavakoli78/BEAM/tree/b2da22eac88bb0874c64665f13457eb99835774a/chats/100K) · [Memory guide](MEMORY.md)
- The sample used the first two synthetic histories in the 128K group, 388 messages and all 20 questions per history. Each history represented one project. We ran one ingestion and one consolidation, then used frozen, read-only snapshots.
- Both conditions used Claude Code with Claude Opus 5.5 at low effort, the same project rules and the same questions in fresh sessions. The full-history condition received all messages inline. The BellOx condition could read or search its authorized project pages, with credential-like values masked. The harness ran BellOx memory and context code with local stand-ins for Google Docs and GitHub Discussions.
- A separate GPT-6 Astra judge at medium effort saw the question, answer and criteria without the system label. Each criterion earned zero, half or full credit. Ordering scores use normalized Kendall tau. Full credit on an ordering question also requires perfect coverage and order. The mean weights each of the ten abilities equally.
- The figures describe this two-project sample. The earlier [single-run archive pilot](https://github.com/NickGuAI/Bell-Ox/blob/a0fabdd2c0ed48c4e393f0aaaaac63a84fdca743494e860766f81e5b50a84773/docs/BEAM.md) used a different model and protocol.
