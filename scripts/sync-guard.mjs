// Sync guard: keeps tests and docs/CI.md in step with the code. A pull request
// that changes source under packages/*/src/ must add or change a test in the
// same package, and one that adds a module folder, a package or a workflow must
// update docs/CI.md. A line "Mechanical change: <reason>" in the pull request
// description waives both rules; the job summary reports it. The map in
// docs/CI.md (section "What CI proves") must name every module folder and only
// paths that exist; the escape line does not waive that.
import { execFileSync } from 'node:child_process';
import { appendFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const TEST = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]*\.py$|_test\.py$/;
const SUPPORT = /(?:^|\/)(?:testing|fixtures|__fixtures__|__mocks__)\/|(?:^|\/)fakes?[-_.][^/]*$/;
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const ESCAPE = /^[ \t]*Mechanical change:[ \t]*(.*?)[ \t]*$/im;
export const CI_DOC = 'docs/CI.md';

export const isTest = (path) => TEST.test(path);
// Test helpers (fakes, fixtures) and Markdown are neither source nor tests.
export const isSource = (path) => /^packages\/[^/]+\/src\//.test(path) &&
  !isTest(path) && !SUPPORT.test(path) && !/\.md$/i.test(path);
const packageOf = (path) => /^packages\/([^/]+)\//.exec(path)?.[1];

// The reason given on the escape line: null without the line, '' without a reason.
export function escapeReason(body = '') {
  const match = ESCAPE.exec(body);
  return match ? match[1] : null;
}

const splitRow = (line) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim());
const codeSpans = (cell = '') => [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
const withoutSlash = (path) => path.replace(/\/+$/, '');

// The map: area tables under "## What CI proves" in docs/CI.md. The old flat
// table also works. Stop at the next level-one or level-two heading so tables
// elsewhere in the document cannot supply missing map entries.
export function readMap(markdown) {
  const lines = markdown.split(/\r?\n/);
  let index = lines.findIndex((line) => /^##\s+What CI proves/i.test(line));
  if (index < 0) return null;
  const map = { rows: 0, folders: [], tests: [] };
  const orderProblems = [];
  let area = 'What CI proves';
  for (index += 1; index < lines.length && !/^#{1,2}\s/.test(lines[index]);) {
    if (/^###\s/.test(lines[index])) area = lines[index].replace(/^###\s+/, '');
    if (!lines[index].startsWith('|')) {
      index += 1;
      continue;
    }
    const rows = [];
    while (index < lines.length && lines[index].startsWith('|')) rows.push(splitRow(lines[index++]));
    const header = (rows[0] ?? []).map((cell) => cell.toLowerCase());
    const folders = header.findIndex((cell) => cell.includes('module folder'));
    const tests = header.findIndex((cell) => cell === 'tests');
    if (rows.length < 3 || folders < 0 || tests < 0) continue;
    const entries = rows.slice(2);
    const seen = new Set();
    let previous;
    for (const [key] of entries) {
      if (seen.has(key)) orderProblems.push(`${CI_DOC} map area "${area}" has duplicate row "${key}"`);
      else if (previous !== undefined && Buffer.compare(Buffer.from(previous), Buffer.from(key)) > 0) {
        orderProblems.push(`${CI_DOC} map area "${area}" is not in byte order: "${key}" follows "${previous}"`);
      }
      seen.add(key);
      previous = key;
    }
    map.rows += entries.length;
    map.folders.push(...entries.flatMap((row) => codeSpans(row[folders])));
    map.tests.push(...entries.flatMap((row) => codeSpans(row[tests])));
  }
  if (map.rows === 0) return null;
  if (orderProblems.length > 0) map.orderProblems = orderProblems;
  return map;
}

// Problems of the map against the tree at head: headPaths holds every file and directory.
export function checkMap(map, headPaths) {
  if (map === null) return [`${CI_DOC} has no map: a "## What CI proves" section with a Module folders and a Tests column`];
  const problems = [...(map.orderProblems ?? [])];
  const mapped = new Set(map.folders.map(withoutSlash));
  const modules = [...headPaths].filter((path) => /^packages\/[^/]+\/src\/[^/]+$/.test(path) &&
    [...headPaths].some((other) => other.startsWith(`${path}/`)));
  for (const module of modules.sort()) {
    if (!mapped.has(module)) problems.push(`${module} has no row in the map in ${CI_DOC}`);
  }
  for (const path of [...map.folders, ...map.tests]) {
    if (!headPaths.has(withoutSlash(path))) problems.push(`The map in ${CI_DOC} names ${path}, which does not exist`);
  }
  return problems;
}

const enoughReason = (reason) => reason !== null && reason.split(/\s+/).filter(Boolean).length >= 3;

// changes: [{ status, path }] with git's status letter and, for renames and
// copies, the new path. baseDirectories: every directory that existed at the base.
export function evaluate({ changes, baseDirectories, body = '', map, headPaths }) {
  const live = changes.filter((change) => change.status !== 'D');
  const sources = new Map();
  const tests = new Map();
  for (const { path } of live) {
    const name = packageOf(path);
    const into = isSource(path) ? sources : name && isTest(path) ? tests : null;
    if (into) into.set(name, [...(into.get(name) ?? []), path]);
  }
  const newFolders = new Set();
  for (const { path } of live) {
    const match = /^(packages\/[^/]+)\/(?:(src\/[^/]+)\/.)?/.exec(path);
    if (!match) continue;
    if (!baseDirectories.has(match[1])) newFolders.add(match[1]);
    else if (match[2] && !baseDirectories.has(`${match[1]}/${match[2]}`)) newFolders.add(`${match[1]}/${match[2]}`);
  }
  const newWorkflows = live.filter((change) => change.status !== 'M' && WORKFLOW.test(change.path))
    .map((change) => change.path);
  const ciDocChanged = live.some((change) => change.path === CI_DOC);

  const problems = [];
  for (const [name, files] of sources) {
    if (!tests.has(name)) {
      problems.push(`Source in packages/${name}/src changed without a test change in packages/${name}: ${files.join(', ')}`);
    }
  }
  const added = [...newFolders, ...newWorkflows];
  if (added.length > 0 && !ciDocChanged) {
    problems.push(`${added.join(', ')} added without a change to ${CI_DOC}`);
  }
  const reason = escapeReason(body);
  const waived = problems.length > 0 && enoughReason(reason);
  const mapProblems = map === undefined ? [] : checkMap(map, headPaths);
  return {
    sources, tests, newFolders: [...newFolders], newWorkflows, ciDocChanged, problems, reason, waived,
    map, mapProblems, passed: (problems.length === 0 || waived) && mapProblems.length === 0,
  };
}

const list = (items) => (items.length ? items.map((item) => `\`${item}\``).join(', ') : 'none');
const cell = (text) => text.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');

export function summarize(result) {
  const sourceRows = [...result.sources].map(([name, files]) =>
    `packages/${name}: ${files.length} source file(s), ${(result.tests.get(name) ?? []).length} test file(s)`);
  const testsMark = result.sources.size === 0 ? 'no source change' :
    result.problems.some((problem) => problem.startsWith('Source')) ? 'fail' : 'pass';
  const added = [...result.newFolders, ...result.newWorkflows];
  const docMark = added.length === 0 ? 'nothing added' : result.ciDocChanged ? 'pass' : 'fail';
  let escape = 'not used';
  if (result.reason !== null) {
    if (result.waived) escape = `**used**: Mechanical change: ${result.reason}`;
    else if (result.problems.length === 0) escape = `present but not needed: ${result.reason}`;
    else escape = `rejected: the line needs a reason of at least three words (got "${result.reason}")`;
  }
  const out = [
    '## Sync guard', '',
    `**${result.passed ? (result.waived ? 'Passed by the escape line' : 'Passed') : 'Failed'}**`, '',
    '| Rule | Result | Details |', '| --- | --- | --- |',
    `| Source changes come with tests | ${testsMark} | ${cell(sourceRows.join('; ') || 'no file under packages/*/src changed')} |`,
    `| New module folders, packages and workflows update \`${CI_DOC}\` | ${docMark} | added: ${cell(list(added))}; \`${CI_DOC}\` changed: ${result.ciDocChanged ? 'yes' : 'no'} |`,
    `| Escape line | ${cell(escape)} | |`,
  ];
  if (result.map !== undefined) {
    const mapped = result.map ? `${result.map.rows} task point row(s), ${result.map.folders.length + result.map.tests.length} path(s)` : 'no map';
    out.splice(out.length - 1, 0,
      `| The map in \`${CI_DOC}\` names every module folder and only existing paths (not waivable) | ${result.mapProblems.length ? 'fail' : 'pass'} | ${mapped} |`);
  }
  if (result.problems.length > 0) {
    out.push('', result.waived ? 'Waived:' : 'Problems:', ...result.problems.map((problem) => `- ${problem}`));
  }
  if (result.mapProblems?.length > 0) {
    out.push('', 'Map problems:', ...result.mapProblems.map((problem) => `- ${problem}`));
  }
  if (!result.passed) {
    out.push('', 'Add or change a test in the same package, and update the map in `docs/CI.md`. For a mechanical change only,',
      'add the line `Mechanical change: <reason>` to the pull request description. See `docs/CI.md`, section Sync guard.');
  }
  return `${out.join('\n')}\n`;
}

function git(args) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const isCommit = (ref) => {
  try {
    return Boolean(ref) && !/^0+$/.test(ref) && Boolean(git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]));
  } catch {
    return false;
  }
};

// Changes between the merge base and head, the directories under packages/ at
// the merge base, and the map with every path of tree: in CI the result of
// merging the pull request, so a branch cut before a map change is judged by
// what main will hold.
export function readChanges(base, head, tree = head) {
  const from = isCommit(base) ? git(['merge-base', base, head]).trim() : `${head}^`;
  const fields = git(['diff', '--name-status', '-z', '--find-renames', from, head]).split('\0');
  const changes = [];
  for (let i = 0; i < fields.length - 1;) {
    const status = fields[i][0];
    const path = status === 'R' || status === 'C' ? fields[i + 2] : fields[i + 1];
    changes.push({ status, path });
    i += status === 'R' || status === 'C' ? 3 : 2;
  }
  const paths = (ref, ...scope) => {
    const all = new Set();
    for (const file of git(['ls-tree', '-r', '--name-only', ref, '--', ...scope]).split('\n').filter(Boolean)) {
      const parts = file.split('/');
      for (let depth = 1; depth <= parts.length; depth += 1) all.add(parts.slice(0, depth).join('/'));
    }
    return all;
  };
  const headPaths = paths(tree);
  const map = headPaths.has(CI_DOC) ? readMap(git(['show', `${tree}:${CI_DOC}`])) : null;
  return { changes, baseDirectories: paths(from, 'packages'), map, headPaths };
}

function main() {
  const base = process.env.GUARD_BASE || process.argv[2] || 'origin/main';
  const head = process.env.GUARD_HEAD || process.argv[3] || 'HEAD';
  const tree = process.env.GUARD_TREE || process.argv[4] || head;
  const result = evaluate({ ...readChanges(base, head, tree), body: process.env.PR_BODY ?? '' });
  const summary = summarize(result);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  if (process.env.GITHUB_ACTIONS === 'true') {
    const level = result.waived ? 'warning' : 'error';
    for (const problem of result.problems) console.log(`::${level}::Sync guard: ${problem.replace(/[\r\n%]/g, ' ')}`);
    for (const problem of result.mapProblems) console.log(`::error::Sync guard: ${problem.replace(/[\r\n%]/g, ' ')}`);
  }
  console.log(summary.trim());
  process.exitCode = result.passed ? 0 : 1;
}

// The real path: run through a symbolic link, the command must still run, never pass silently.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href) {
  main();
}
