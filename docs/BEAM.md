# OxBell project memory on BEAM-128K

**OxBell passed 54 of 80 questions at Pass@3 and used 82.1% fewer tokens per answer.** Claude Code with the full conversation passed 53. Both used Claude Opus 5.5 at low effort, with three independent attempts per question.

![BEAM-128K on 80 questions. OxBell averaged 38,679 tokens per answer versus 216,100 with full history. Pass@3 was 54/80 versus 53/80.](beam-memory.svg)

## Accuracy and consistency

| Original rubric | Claude Code with full history | Claude Code with OxBell |
| --- | ---: | ---: |
| Pass@3 | 53/80 (66.25%) | **54/80 (67.50%)** |
| All three attempts correct | 39/80 | **40/80** |
| Full-credit answers | 138/240 | **141/240** |
| Mean score across ten abilities | 78.28% | **79.86%** |

Pass@3 counts a question once if at least one of its three answers earns full credit. Both systems passed the same 48 questions. OxBell alone passed six more, and full history alone passed five. That gives OxBell a **1.25 percentage point lead**.

## How we selected the 80 questions

| Sample | Full history, Pass@3 | OxBell, Pass@3 |
| --- | ---: | ---: |
| First two histories, all 40 questions | 24/40 | 25/40 |
| Random draw from the remaining 360 questions | 29/40 | 29/40 |
| **Combined, 19 histories** | **53/80** | **54/80** |

We reused all three answers and their original grades for each of the first 40 questions in both conditions. We excluded those questions from the draw and ran only the 40 new questions. We used the original grading criteria across both samples. The [first 40-question report](https://github.com/NickGuAI/OxBell/blob/c671b716b44d5e63552efb49fd450a259b004f34515925eb10366e476b35ac67/docs/BEAM.md) also includes a separate grading revision for that sample.

To reproduce the draw, order the [BEAM histories](https://github.com/mohammadtavakoli78/BEAM/tree/b2da22eac88bb0874c64665f13457eb99835774a/chats/100K) by numeric ID and keep the original question order within each. Remove histories 1 and 2, then draw without replacement with Python’s `random.Random(8697877877300131611).sample(remaining, 40)`.

## What OxBell did

1. **Organize each project.** Before seeing questions or grading keys, a project manager read the conversation, wrote decisions to the project document and indexed topics in the [archive](UWA.md).
2. **Consolidate memory.** The manager ran the scheduled memory routines once. We froze the resulting project records and compact memory for the evaluation. The original messages remained available through the archive.
3. **Retrieve on demand.** The manager read global and project rules, then decided whether to search or open project pages. Of 240 attempts, 136 needed no lookup, 78 used one round and 26 used multiple rounds.

The full-history condition received all conversation messages inline. Each condition used the same rules and questions in fresh sessions. The harness used [OxBell’s memory and context code](https://github.com/NickGuAI/OxBell/commit/a0fabdd2c0ed48c4e393f0aaaaac63a84fdca743494e860766f81e5b50a84773) with isolated, read-only snapshots and local stand-ins for Google Docs and GitHub Discussions.

## Token usage

| Answer stage | Full history | OxBell |
| --- | ---: | ---: |
| Input tokens | 51,687,438 | 9,122,482 |
| Output tokens | 176,591 | 160,596 |
| Total for 240 answers | 51,864,029 | 9,283,078 |
| **Average per answer** | **216,100** | **38,679** |

The **82.1% reduction** uses the unrounded totals. Counts include system context, cache reads and writes, output and repeated input across tool rounds. They exclude initial ingestion, memory consolidation and grading.

## Scoring

A separate GPT-6 Astra judge at medium effort saw the question, answer and criteria without the system label. Our local adaptation of BEAM scoring awards zero, half or full credit per criterion. Ordering scores use normalized Kendall tau and require perfect coverage and order for full credit. We pooled the questions by ability, then averaged the ten ability scores with equal weight.
