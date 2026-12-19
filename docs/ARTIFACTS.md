# HTML artifacts with comments

Task point [(m)](../ROADMAP.md#m-html-artifacts-with-comments-vercel). Pre-release: the code is in `packages/bellox/src/artifacts/`, and the commands join `bellox` when the imported command line tool is in `main`.

```text
 you or your agent                    your Vercel account                  a reviewer on your team
 ─────────────────                    ───────────────────                  ───────────────────────
 bellox artifact publish report.html ──► project bellox-report
                                           └─ preview of report.html ◄──── opens the link, signs in,
                                                                           presses c, comments on the page
 bellox artifact comments report --new ◄── new comments (BellOx polls)
 bellox artifact reply / resolve ───────► answer in the thread ──────────► sees the answer on the page
```

BellOx uses your own `vercel` command and your own Vercel account. It runs no server of its own, and only `publish` uploads anything.

## Set up once

| Step | Do | Check |
| --- | --- | --- |
| 1 | Create a Vercel account at [vercel.com](https://vercel.com/signup). The free Hobby plan is for personal, non-commercial use. | You can sign in |
| 2 | Install the Vercel CLI, version 64.7.0 or later: `npm install -g vercel@latest` | `vercel --version` |
| 3 | Sign in: `vercel login` | `vercel whoami` prints your name |
| 4 | Only if you belong to several Vercel teams: choose one with `vercel switch` | BellOx publishes to the team that `vercel` uses |

## Publish and review

| Command | What it does |
| --- | --- |
| `bellox artifact publish <path>` | Deploys an `.html` file, or a folder with an `index.html`, as a preview. Prints the link. |
| `bellox artifact list` | Your published artifacts: name, link, open threads at the last check, source path. |
| `bellox artifact comments <artifact>` | The open comment threads, with every message. |
| `bellox artifact comments <artifact> --new` | Only comments that no earlier `--new` call returned. Poll this one. |
| `bellox artifact reply <artifact> <thread> --message TEXT` | Answers in the thread. `--file PATH` reads the answer from a file, `--file -` from standard input. |
| `bellox artifact resolve <artifact> <thread> [--message TEXT]` | Resolves the thread, after an optional closing answer. |

`<artifact>` is a name from `list`, the link, or the path you published. Add `--json` to any command for one JSON document; a failure prints `{"error": "...", "code": "..."}`.

```sh
$ bellox artifact publish report.html
https://bellox-report-abc123-yourteam.vercel.app
New artifact report, a preview in the Vercel project bellox-report.
Comment on the page with the Vercel Toolbar. Read comments: bellox artifact comments report --new

$ bellox artifact comments report --new
Thread 8b1f2c on /
  [new] alex, 2026-12-19T12:03:00.000Z:
    The chart has no unit.

$ bellox artifact resolve report 8b1f2c --message 'Added the unit (ms).'
Resolved thread 8b1f2c, with a closing reply.
```

To change the page, edit it and run `publish` again: you get a new preview link in the same project. `comments` reads every open thread of the project, including threads on earlier previews.

## What `publish` does in your account

```text
 first publish of report.html                          every publish after that
 ────────────────────────────                          ────────────────────────
 1. vercel deploy  placeholder page                    vercel deploy  report.html
      → creates project bellox-report                    → preview, new link
      → first deployment = production (Vercel's rule)
 2. vercel deploy  report.html → preview, the link
```

- Each artifact gets its own project, `bellox-<name>`, so its comments are that project's comments.
- Vercel always makes a new project's first deployment a production deployment, and production addresses are public under the default protection ([first deployment](https://vercel.com/docs/deployments/environments#first-deployment), [protection](https://vercel.com/docs/deployment-protection#standard-protection)). So the first deployment is a one-line placeholder page, and your page is always a preview.
- BellOx uploads a copy of the file or folder, without `.git` and `.vercel` folders. It writes nothing next to your files.
- On your machine BellOx keeps one file, `artifacts/artifacts.json` in its home (`~/.bellox`, or `BELLOX_HOME_DIR`): name, source path, link, deployment, project, time, and which comments `--new` has already returned.

## Limits

| Limit | Source |
| --- | --- |
| By default only members of your Vercel team who can open the project can view the preview and comment. | [Sharing deployments](https://vercel.com/docs/deployments/sharing-deployments), [Comments](https://vercel.com/docs/comments) |
| Every commenter needs a Vercel account. Inviting reviewers from outside your team needs a Pro or Enterprise plan. | [Comments](https://vercel.com/docs/comments) |
| The free Hobby plan is for personal or non-commercial use only. | [Terms](https://vercel.com/legal/terms) |
| Vercel sends no webhook for comments, so BellOx polls with `comments --new`. | [`vercel comments`](https://vercel.com/docs/cli/comments) |
| BellOx runs `vercel` as you, so its replies show your name on the page. | BellOx |

Links read on 19 December 2026.

## When something is wrong

| BellOx says | Do |
| --- | --- |
| The Vercel CLI (`vercel`) is not installed or not on PATH. | `npm install -g vercel@latest`, then `vercel login` |
| Vercel CLI X is too old: BellOx needs 64.7.0 or later for `vercel comments`. | `npm install -g vercel@latest` |
| The Vercel CLI is not signed in. | `vercel login` |
| Vercel made … a production deployment, which can be public. | Run the `vercel remove` command it prints, then publish again |
