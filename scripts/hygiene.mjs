// Hygiene check: fails when a change carries a private literal. It scans the
// added lines and new file names of the diff, every commit message and commit
// identity in the range, and the pull request's title and description.
// Patterns are generic; scripts/hygiene-allow.txt lists the accepted exceptions.
// A file imported unchanged from an accepted upstream commit (same Git blob, by
// the mapping of an upstream-import.json manifest) is exempt, except for
// ordinary e-mail address, home path and document link checks.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gitBlobId, gitObjectFormat } from './git-blob.mjs';

const HOME_PATH_UNIX = /(?<=^|[\s"'`([{<>=,;:|*])(?<!(?:^|[^A-Za-z0-9])[A-Za-z]:)(?:file:\/\/)?(?:\/(?:var|usr|export|mnt\/[A-Za-z]))?\/(?:home|Users)\/[A-Za-z0-9._-]+/g;
const HOME_PATH_WINDOWS = /(?<![A-Za-z0-9])[A-Za-z]:(?:\\+|\/)(?:Users|Documents and Settings)(?:\\+|\/)[A-Za-z0-9._-]+/gi;
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,24}(?![A-Za-z0-9-])/g;
const IPV4 = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\d|\.\d|\/\d)/g;
const EC2_HOSTNAME = /(?<![A-Za-z0-9-])ip-(\d{1,3})-(\d{1,3})-(\d{1,3})-(\d{1,3})(?![0-9])/g;
const IPV6_PRIVATE = /(?<![0-9A-Za-z:])(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):[0-9a-f:]*[0-9a-f](?![0-9A-Za-z:]|\/\d)/gi;
const PRIVATE_HOST = /(?<![\w.-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+(?:local|localdomain|internal|lan|intranet|corp|home\.arpa|ts\.net)(?![\w-]|\.[\w-])/gi;
const UUID = /(?<![0-9A-Za-z])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9A-Za-z])/gi;
const CUID = /(?<![0-9A-Za-z_])c[a-z0-9]{24}(?![0-9A-Za-z_])/g;
const HEX32 = /(?<![0-9A-Za-z_])[0-9a-f]{32}(?![0-9A-Za-z_])/gi;
const PREFIXED_ID = /(?<![0-9A-Za-z_])(?:session|sess|thread|conv|chat|msg|doc|run)_[A-Za-z0-9]{16,}(?![0-9A-Za-z_])/g;
const DOCUMENT_LINK = new RegExp(`(?:${[
  String.raw`docs\.google\.com\/(?:document|spreadsheets|presentation|forms|drawings)\/(?:u\/\d+\/)?d\/`,
  String.raw`drive\.google\.com\/(?:file\/d\/|drive\/(?:u\/\d+\/)?folders\/|open\?id=)`,
  String.raw`[a-z0-9-]+\.slack\.com\/(?:archives|files)\/`,
  String.raw`(?:[a-z0-9-]+\.)?notion\.(?:so|site)\/`,
  String.raw`claude\.ai\/(?:chat|share|project|artifact)\/`,
  String.raw`claude\.ai\/code\/(?:session_|artifact\/)`,
  String.raw`(?:chatgpt\.com|chat\.openai\.com)\/(?:c|share|g)\/`,
].map((host) => `(?:${host})`).join('|')})([A-Za-z0-9_-]{8,})[^\\s"'<>)\\]]*`, 'gi');
const SECRETS = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/g,
  /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/g,
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9])xox[abposr]-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9])sk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}/g,
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g,
  /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/g,
];
// In an import manifest only: a classification reason says why a file differs
// from upstream, not who changed it, so a worker label fails there: B and digits
// as a word, or the agent label that signs a worker's comments (B and digits,
// then -agent, in any case). Other agents' labels, such as OldBlue-agent, pass.
export const IMPORT_MANIFEST = /(?:^|\/)upstream-import\.json$/;
const WORKER_LABELS = [
  /(?<![A-Za-z0-9_-])B\d+(?![A-Za-z0-9_-])/g,
  /(?<![A-Za-z0-9_-])B\d+-agent(?![A-Za-z0-9_-])/gi,
];

const PLACEHOLDER_USER = /^(?:user|username|you|me|name|someone|alice|bob|foo|bar|runner|runneradmin|nobody|guest|shared|public|default)$/i;
const count = (token, pattern) => (token.match(pattern) ?? []).length;
const isMixed = (token) => count(token, /\d/g) >= 2 && count(token, /[A-Za-z]/g) >= 2;

const PLACEHOLDER_WORD = /example|fixture|synthetic|placeholder|sample|dummy|fake|mock|test/i;

// Synthetic fixtures (all zeros, repeated or counting characters, placeholder
// words) are not identifiers.
export function looksSynthetic(token) {
  const body = token.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  if (new Set(body).size <= 8 || /(.)\1{5}/.test(body) || PLACEHOLDER_WORD.test(body)) return true;
  const order = '0123456789abcdefghijklmnopqrstuvwxyz';
  for (let i = 1, run = 1; i < body.length; i += 1) {
    run = order.indexOf(body[i]) === order.indexOf(body[i - 1]) + 1 ? run + 1 : 1;
    if (run >= 6) return true;
  }
  return false;
}

export function isPrivateIPv4(octets) {
  const [a, b, , d] = octets.map(Number);
  if (octets.some((octet) => Number(octet) > 255)) return false;
  // A host part of 0 or 255 is a range boundary, as in a definition of private ranges.
  if (d === 0 || d === 255) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

// GitHub noreply addresses, other no-reply addresses, the ssh user git, and
// reserved example domains (RFC 2606, RFC 6761) are not personal addresses.
export function isAcceptedEmail(address) {
  const lower = address.toLowerCase();
  const at = lower.lastIndexOf('@');
  const local = lower.slice(0, at);
  const domain = lower.slice(at + 1);
  return domain === 'users.noreply.github.com' ||
    /^(?:no-?reply|do-?not-?reply|git)$/.test(local) ||
    /(?:^|\.)(?:example\.(?:com|org|net)|example|test|invalid|localhost)$/.test(domain);
}

export const normalize = (text) => text.toLowerCase().replace(/^file:\/\//, '').replace(/\\+/g, '/');

const UPSTREAM_LINE = /^upstream\s+(\S+)\s+([0-9a-f]{40}|[0-9a-f]{64})$/;

// The allow list: literals, plus "upstream <repository> <commit>" lines naming
// the accepted sources of imported files.
export function parseConfig(text) {
  const config = { allow: new Set(), upstreams: [] };
  for (const line of text.split(/\r?\n/).map((entry) => entry.trim())) {
    if (!line || line.startsWith('#')) continue;
    const upstream = UPSTREAM_LINE.exec(line);
    if (upstream) config.upstreams.push({ repository: upstream[1], commit: upstream[2] });
    else config.allow.add(normalize(line));
  }
  return config;
}

export const parseAllowList = (text) => parseConfig(text).allow;

function* matches(pattern, line) {
  for (const match of line.matchAll(pattern)) yield match;
}

// Returns every private literal on one line of text, except allowed ones. On a
// line of an exempt file, e-mail, home path and document link checks remain. On
// a line of an import manifest, worker labels are checked too.
export function scanLine(line, allow = new Set(), { exempt = false, manifest = false } = {}) {
  const found = [];
  const add = (kind, value) => {
    const alwaysChecked = ['e-mail address', 'home path', 'document or session link'].includes(kind);
    if ((!exempt || alwaysChecked) && !allow.has(normalize(value))) {
      found.push({ kind, value });
    }
  };
  for (const pattern of [HOME_PATH_UNIX, HOME_PATH_WINDOWS]) {
    for (const [value] of matches(pattern, line)) {
      const user = value.split(/[\\/]+/).pop();
      if (!/^\.+$/.test(user) && !PLACEHOLDER_USER.test(user) && !PLACEHOLDER_WORD.test(user)) add('home path', value);
    }
  }
  for (const [value] of matches(EMAIL, line)) {
    if (!isAcceptedEmail(value)) add('e-mail address', value);
  }
  for (const pattern of [IPV4, EC2_HOSTNAME]) {
    for (const [value, ...octets] of matches(pattern, line)) {
      if (isPrivateIPv4(octets)) add('private network address', value);
    }
  }
  for (const [value] of matches(IPV6_PRIVATE, line)) {
    if (value.split(':').length > 2) add('private network address', value);
  }
  for (const [value] of matches(PRIVATE_HOST, line)) {
    // Code such as flags.local is a property, not a host; machine names carry a hyphen or a digit.
    if (/[-\d]/.test(value) || /\.(?:ts\.net|home\.arpa)$/i.test(value)) add('private host name', value);
  }
  for (const [value, id] of matches(DOCUMENT_LINK, line)) {
    if (isMixed(id) && !looksSynthetic(id)) add('document or session link', value);
  }
  for (const pattern of [UUID, CUID, HEX32, PREFIXED_ID]) {
    for (const [value] of matches(pattern, line)) {
      if (isMixed(value) && !looksSynthetic(value)) add('session or document identifier', value);
    }
  }
  for (const pattern of SECRETS) {
    for (const [value] of matches(pattern, line)) {
      if (value.startsWith('-----') || (isMixed(value) && !looksSynthetic(value))) add('secret', value);
    }
  }
  if (manifest) {
    for (const pattern of WORKER_LABELS) {
      for (const [value] of matches(pattern, line)) add('worker label', value);
    }
  }
  return found;
}

export function scanIdentity(role, name, email, allow = new Set()) {
  const found = scanLine(name, allow);
  if (!isAcceptedEmail(email) && !allow.has(normalize(email))) {
    found.push({ kind: `${role} e-mail is not a GitHub noreply address`, value: email });
  }
  return found;
}

const sameRepository = (a, b) => {
  const key = (url) => url.trim().toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '');
  return key(a) === key(b);
};

// Which changed files are byte-identical to their upstream file. Each manifest
// ({ path, data: { repository, commit, mappings: [{ source, target }] } }) must
// name an accepted upstream; a changed file under a mapping's target is exempt
// when its blob equals the blob of the same file under the mapping's source.
// upstreamTree(repository, commit) returns a Map of path to blob, or throws.
export function findExempt({ changed, manifests, headBlobs, upstreams, upstreamTree, headBlob = (file) => headBlobs.get(file) }) {
  const exempt = new Map();
  const report = [];
  for (const { path, data } of manifests) {
    const entry = { manifest: path, upstream: `${data?.repository}@${String(data?.commit).slice(0, 7)}`, files: 0, differ: 0, note: '' };
    report.push(entry);
    const mappings = Array.isArray(data?.mappings) ? data.mappings.filter((mapping) =>
      typeof mapping?.source === 'string' && typeof mapping?.target === 'string' && mapping.target) : [];
    if (!upstreams.some((accepted) => typeof data?.repository === 'string' &&
      sameRepository(accepted.repository, data.repository) && accepted.commit === data?.commit)) {
      entry.note = 'not an accepted upstream commit; its files are scanned';
      continue;
    }
    const mapped = [];
    for (const file of changed) {
      const mapping = mappings.filter((candidate) => file === candidate.target || file.startsWith(`${candidate.target.replace(/\/+$/, '')}/`))
        .sort((a, b) => b.target.length - a.target.length)[0];
      if (mapping && !exempt.has(file)) mapped.push([file, `${mapping.source.replace(/\/+$/, '')}${file.slice(mapping.target.replace(/\/+$/, '').length)}`]);
    }
    if (mapped.length === 0) continue;
    let tree;
    try {
      tree = upstreamTree(data.repository, data.commit);
    } catch (error) {
      entry.note = `could not read the upstream (${String(error.message).split('\n')[0]}); nothing is exempt`;
      entry.differ = mapped.length;
      continue;
    }
    for (const [file, source] of mapped) {
      if (headBlobs.has(file) && tree.get(source) === headBlob(file, data.commit)) {
        exempt.set(file, { manifest: path, source });
        entry.files += 1;
      } else {
        entry.differ += 1;
      }
    }
  }
  return { exempt, report };
}

// Added lines of a unified diff produced with --unified=0, with their new line numbers.
export function addedLines(diff) {
  const lines = [];
  let file = null;
  let next = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      const path = raw.slice(4);
      file = path === '/dev/null' ? null : path.replace(/^b\//, '');
    } else if (raw.startsWith('@@')) {
      next = Number(/\+(\d+)/.exec(raw)?.[1] ?? 0);
    } else if (raw.startsWith('+') && file !== null) {
      lines.push({ file, line: next, text: raw.slice(1) });
      next += 1;
    }
  }
  return lines;
}

function git(args, input) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, input, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function isCommit(ref) {
  if (!ref || /^0+$/.test(ref)) return false;
  try {
    git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

// Reads what the range base..head adds. Without a usable base it reads the head commit alone.
export function readRange(base, head) {
  const notes = [];
  let diffBase;
  let logRange;
  if (isCommit(base)) {
    diffBase = git(['merge-base', base, head]).trim();
    logRange = [`${base}..${head}`];
  } else {
    if (base) notes.push(`Base ${base} is not a commit here; only the head commit was scanned.`);
    diffBase = isCommit(`${head}^`) ? `${head}^` : git(['hash-object', '-t', 'tree', '--stdin'], '').trim();
    logRange = ['-1', head];
  }
  const diff = git(['diff', '--no-color', '--no-ext-diff', '--unified=0', '--find-renames', diffBase, head]);
  const paths = git(['diff', '--name-only', '-z', '--diff-filter=ACR', '--find-renames', diffBase, head])
    .split('\0').filter(Boolean);
  const commits = git(['log', '--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B%x1e', ...logRange])
    .split('\x1e').map((entry) => entry.replace(/^\n/, '')).filter(Boolean).map((entry) => {
      const [sha, authorName, authorEmail, committerName, committerEmail, message] = entry.split('\x1f');
      return { sha, authorName, authorEmail, committerName, committerEmail, message };
    });
  return { lines: addedLines(diff), paths, commits, notes };
}

function lsTree(ref, directory) {
  const blobs = new Map();
  const where = directory ? ['-C', directory] : [];
  for (const entry of git([...where, 'ls-tree', '-r', '-z', ref]).split('\0')) {
    const match = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
    if (match) blobs.set(match[2], match[1]);
  }
  return blobs;
}

// The upstream's file listing at one commit: from HYGIENE_UPSTREAM_DIR when set
// (a local clone that has the commit), else fetched without file contents.
export function fetchUpstreamTree(repository, commit) {
  if (process.env.HYGIENE_UPSTREAM_DIR) return lsTree(commit, process.env.HYGIENE_UPSTREAM_DIR);
  const directory = mkdtempSync(join(tmpdir(), 'bellox-hygiene-upstream-'));
  try {
    git(['init', '--quiet', '--bare', `--object-format=${gitObjectFormat(commit)}`, directory]);
    git(['-C', directory, 'remote', 'add', 'upstream', repository]);
    git(['-C', directory, 'fetch', '--quiet', '--depth=1', '--filter=blob:none', 'upstream', commit]);
    return lsTree(commit, directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// Exemptions for the files a change touches, from every upstream-import.json at head.
export function readExemptions(head, changed, upstreams, upstreamTree = fetchUpstreamTree) {
  const headBlobs = lsTree(head);
  const manifests = [...headBlobs.keys()].filter((path) => IMPORT_MANIFEST.test(path)).map((path) => {
    try {
      return { path, data: JSON.parse(git(['show', `${head}:${path}`])) };
    } catch {
      return { path, data: null };
    }
  });
  if (manifests.length === 0) return { exempt: new Map(), report: [] };
  const hashes = new Map();
  const headBlob = (file, commit) => {
    const blob = headBlobs.get(file);
    const key = `${gitObjectFormat(commit)}:${blob}`;
    if (!hashes.has(key)) {
      const bytes = execFileSync('git', ['cat-file', 'blob', blob], { maxBuffer: 512 * 1024 * 1024 });
      hashes.set(key, gitBlobId(bytes, commit));
    }
    return hashes.get(key);
  };
  return findExempt({ changed: [...new Set(changed)], manifests, headBlobs, upstreams, upstreamTree, headBlob });
}

export function scanChange({ lines, paths, commits, title = '', body = '' }, allow = new Set(), { exempt = new Map() } = {}) {
  const findings = [];
  const record = (where, found, file, line) => {
    for (const finding of found) findings.push({ where, file, line, ...finding });
  };
  const options = (file) => ({ exempt: exempt.has(file), manifest: IMPORT_MANIFEST.test(file) });
  for (const commit of commits) {
    const short = commit.sha.slice(0, 7);
    record(`commit ${short} author`, scanIdentity('author', commit.authorName, commit.authorEmail, allow));
    record(`commit ${short} committer`, scanIdentity('committer', commit.committerName, commit.committerEmail, allow));
    commit.message.split('\n').forEach((text, index) => {
      record(`commit ${short} message line ${index + 1}`, scanLine(text, allow));
    });
  }
  for (const path of paths) record(`file name ${path}`, scanLine(path, allow, options(path)), path, 1);
  for (const { file, line, text } of lines) record(`${file}:${line}`, scanLine(text, allow, options(file)), file, line);
  record('pull request title', scanLine(title, allow));
  body.split(/\r?\n/).forEach((text, index) => {
    record(`pull request description line ${index + 1}`, scanLine(text, allow));
  });
  return findings;
}

// Logs of a public repository are public, so CI output shows only the edges of a literal.
export const mask = (value) => (value.length <= 6 ? '*'.repeat(value.length) : `${value.slice(0, 3)}…${value.slice(-2)}`);

const cell = (text) => text.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
const annotationProperty = (text) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  .replace(/:/g, '%3A').replace(/,/g, '%2C');

export function summarize(findings, stats, notes = [], report = []) {
  const imports = report.filter((entry) => entry.files > 0 || entry.differ > 0 || entry.note);
  const scanned = `${stats.commits} commit(s), ${stats.lines} added line(s), ${stats.paths} new file name(s) and the pull request text`;
  const out = ['## Hygiene', ''];
  for (const note of notes) out.push(`> ${note}`, '');
  if (imports.length > 0) {
    out.push(`**Imported unchanged:** ${stats.exemptFiles ?? 0} file(s) and ${stats.exemptLines ?? 0} line(s) are exempt: each file is`,
      'byte-identical (same Git blob) to the same file at the accepted upstream commit its manifest maps it from.',
      'Their lines retain the ordinary e-mail address, home path and document link checks.', '',
      '| Manifest | Upstream | Exempt files | Scanned: differ from upstream | Note |', '| --- | --- | --- | --- | --- |',
      ...imports.map((entry) => `| \`${cell(entry.manifest)}\` | ${cell(entry.upstream)} | ${entry.files} | ${entry.differ} | ${cell(entry.note || '–')} |`), '');
  }
  if (findings.length === 0) {
    out.push(`No private literal found in ${scanned}.`);
  } else {
    out.push(`${findings.length} private literal(s) found in ${scanned}:`, '',
      '| Where | Kind | Text (masked) |', '| --- | --- | --- |',
      ...findings.map((finding) => `| ${cell(finding.where)} | ${cell(finding.kind)} | \`${cell(mask(finding.value))}\` |`),
      '', 'Replace each literal with a placeholder, or rewrite the commit. A public or generic value can be',
      'added to `scripts/hygiene-allow.txt`. See `docs/CI.md`, section Hygiene.');
    if (findings.some((finding) => finding.kind === 'worker label')) {
      out.push('', 'In an import manifest, delete the worker label and keep the reason: it says why the file differs from upstream.');
    }
  }
  return `${out.join('\n')}\n`;
}

function main() {
  const { allow, upstreams } = parseConfig(readFileSync(new URL('hygiene-allow.txt', import.meta.url), 'utf8'));
  const base = process.env.HYGIENE_BASE || process.argv[2] || 'origin/main';
  const head = process.env.HYGIENE_HEAD || process.argv[3] || 'HEAD';
  const change = readRange(base, head);
  const { exempt, report } = readExemptions(head, [...change.paths, ...change.lines.map((line) => line.file)], upstreams);
  const findings = scanChange({ ...change, title: process.env.PR_TITLE ?? '', body: process.env.PR_BODY ?? '' }, allow, { exempt });
  const inCi = process.env.GITHUB_ACTIONS === 'true';
  for (const finding of findings) {
    const shown = inCi ? mask(finding.value) : finding.value;
    console.log(`${finding.where}: ${finding.kind}: ${shown}`);
    if (inCi && finding.file) {
      console.log(`::error file=${annotationProperty(finding.file)},line=${finding.line}::Private literal (${finding.kind})`);
    }
  }
  const stats = {
    commits: change.commits.length, lines: change.lines.length, paths: change.paths.length,
    exemptFiles: exempt.size, exemptLines: change.lines.filter((line) => exempt.has(line.file)).length,
  };
  const summary = summarize(findings, stats, change.notes, report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(summary.trim());
  process.exitCode = findings.length > 0 ? 1 : 0;
}

// The real path: run through a symbolic link, the command must still run, never pass silently.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href) {
  main();
}
