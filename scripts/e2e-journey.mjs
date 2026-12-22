// Installed DEFAULT CLI journey, with offline Google/Codex/system-cron boundaries.
// This is never real-account acceptance or default production behavior.
// Preparation downloads npm dependencies; every runtime Node child inherits the
// existing write/network guards. Only the installed product creates OxBell state.
// OXBELL_TARBALL reuses an already packed absolute path without packing/building.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { delimiter, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const repository = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
assert.equal(Number(process.versions.node.split('.')[0]), 24, 'The journey requires Node 24');
assert.ok(['linux', 'darwin'].includes(process.platform), 'The journey supports Linux and macOS');
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run through npm run test:e2e');
const startedAt = performance.now();
const root = realpathSync(mkdtempSync(join(tmpdir(), 'oxbell-e2e-')));
const paths = Object.fromEntries(['home', 'prefix', 'cache', 'config', 'tmp', 'work', 'artifacts', 'bin', 'google', 'provider', 'project', 'scheduler']
  .map(name => [name, join(root, name)]));
for (const directory of Object.values(paths)) mkdirSync(directory);
const oxbellHome = join(paths.home, '.oxbell');
const writeLog = join(root, 'writes.log');
const networkLog = join(paths.tmp, 'network.log');
const processLog = join(paths.tmp, 'processes.jsonl');
const processTracker = join(paths.config, 'process-tracker.cjs');
// Record process lifetimes before product initialization, including detached
// children which may fail before they persist daemon.state.json. Native async
// children are recorded by their Node parent; ordinary descendants also remain
// in their launcher's owned process group. Never record arguments or secrets.
writeFileSync(processTracker, String.raw`
const fs = require('node:fs');
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const append = fs.appendFileSync;
const record = event => append(${JSON.stringify(processLog)}, JSON.stringify(event) + '\n');
record({ event: 'start', pid: process.pid });
process.on('exit', () => record({ event: 'exit', pid: process.pid }));
for (const method of ['spawn', 'execFile']) {
  const original = childProcess[method];
  const wrapped = function (...args) {
    const child = original.apply(this, args);
    if (Number.isInteger(child.pid) && child.pid > 0) {
      const options = args.find(value => value && typeof value === 'object' && !Array.isArray(value));
      record({ event: 'start', pid: child.pid, detached: options?.detached === true });
      child.once('exit', () => record({ event: 'exit', pid: child.pid }));
    }
    return child;
  };
  // Preserve Node's custom promisify contract, especially execFile's result.
  for (const key of Reflect.ownKeys(original)) {
    if (['length', 'name', 'prototype', 'arguments', 'caller'].includes(key)) continue;
    Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(original, key));
  }
  childProcess[method] = wrapped;
}
syncBuiltinESMExports();
`);
for (const file of [writeLog, networkLog, processLog]) writeFileSync(file, '');
for (const file of ['npmrc', 'global-npmrc']) writeFileSync(join(paths.config, file), '');
symlinkSync(process.execPath, join(paths.bin, 'node'));
for (const [source, destination] of [
  ['packages/oxbell/src/google/testing/fake-gwscli.mjs', 'google/testing/fake-gwscli.mjs'],
  ['packages/oxbell/src/google/testing/ownerIdentity.mjs', 'google/testing/ownerIdentity.mjs'],
  ['scripts/e2e-google.mjs', 'e2e-google.mjs'],
  ['scripts/e2e-codex.mjs', 'e2e-codex.mjs'],
  ['scripts/e2e-native-codex.mjs', 'e2e-native-codex.mjs'],
]) {
  mkdirSync(join(paths.bin, destination, '..'), { recursive: true });
  copyFileSync(join(repository, source), join(paths.bin, destination));
}
for (const [command, script] of [['gwscli', 'e2e-google'], ['codex', 'e2e-codex']]) {
  writeFileSync(join(paths.bin, command), `#!/bin/sh\nexec node "$(dirname "$0")/${script}.mjs" "$@"\n`, { mode: 0o755 });
}
const owner = 'owner@example.com';
const ownerAuthor = { user: 'users/123456789012345678901', displayName: 'Owner | Example' };
const folderType = 'application/vnd.google-apps.folder';
const hubId = 'fixture-hub';
const hubLink = `https://docs.google.com/document/d/${hubId}/edit`;
// Only the product creates and fills the Hub. The fixture starts a newly
// created native document with one empty tab and applies its API requests.
const tab = (tabId, title, content) => ({
  tabProperties: { tabId, title },
  documentTab: { body: { content: [{ sectionBreak: {} },
    { startIndex: 1, paragraph: { elements: [{ startIndex: 1, textRun: { content } }] } }] } },
});
const tabsOf = tabs => (tabs ?? []).flatMap(tab => [tab, ...tabsOf(tab.childTabs)]);
// Human comments intentionally have no agent label. Only external Google data
// is supplied here: the harness never seeds a PM, session or watcher record.
const humanRequest = 'Start Project A and calculate 2 + 3 using one worker. I quote "Example-agent: note" here as a person.';
const deniedRequest = 'Please answer this request from an unlisted visitor.';
const comment = (id, author, content) => ({
  commentId: `thread-${id}`, anchorId: `anchor-${id}`, status: 'OPEN', replies: [],
  headPost: { postId: `post-${id}`, author: { ...author }, content,
    createTime: '2026-01-02T00:00:01Z' },
});
// An unassigned tab must never be guessed as a PM destination.
const unassignedTabId = 't.unassigned';
const unassigned = tab(unassignedTabId, 'Unassigned', '\n');
unassigned.documentTab.commentAnchors = { 'anchor-unassigned': {} };
writeFileSync(join(paths.google, 'scenario.json'), JSON.stringify({
  'people get_user_profile': { stdout: { emailAddress: owner, name: 'Owner' } },
  'drive search_files': { stdout: { files: [] } },
  'drive create_file': [
    { stdout: { id: 'fixture-folder', title: 'OxBell', mimeType: folderType, parentId: 'root', owner, trashed: false } },
    { stdout: { id: hubId, title: 'OxBell Hub', mimeType: 'application/vnd.google-apps.document', parentId: 'fixture-folder', trashed: false } },
  ],
}));
const writeGuard = join(repository, 'scripts/clean-install-guard.cjs');
const networkGuard = join(repository, 'scripts/e2e-network-guard.cjs');
const env = {
  PATH: [join(paths.prefix, 'bin'), paths.bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter),
  HOME: paths.home, USERPROFILE: paths.home, XDG_CONFIG_HOME: paths.config, XDG_CACHE_HOME: paths.cache,
  TMPDIR: paths.tmp, TMP: paths.tmp, TEMP: paths.tmp,
  npm_config_cache: paths.cache, npm_config_userconfig: join(paths.config, 'npmrc'),
  npm_config_globalconfig: join(paths.config, 'global-npmrc'), npm_config_update_notifier: 'false',
  npm_config_audit: 'false', npm_config_fund: 'false', CHECKPOINT_DISABLE: '1',
  UV_THREADPOOL_SIZE: '2', GOMAXPROCS: '2', HAPPYHERD_DISABLE_CAFFEINATE: '1',
  NODE_OPTIONS: `--require ${JSON.stringify(processTracker)} --require ${JSON.stringify(writeGuard)}`,
  OXBELL_WRITE_ROOTS: JSON.stringify(Object.entries(paths).filter(([key]) => key !== 'home').map(([, value]) => value)),
  OXBELL_WRITE_LOG: writeLog, OXBELL_NETWORK_LOG: networkLog, FAKE_GWSCLI_DIR: paths.google,
  OXBELL_E2E_PROVIDER: paths.provider, OXBELL_E2E_NATIVE: '1',
  OXBELL_E2E_SCHEDULER: paths.scheduler,
};
const children = [];
const cancellation = new globalThis.AbortController();
const onInterrupt = () => cancellation.abort(new Error('Journey interrupted by SIGINT'));
const onTerminate = () => cancellation.abort(new Error('Journey interrupted by SIGTERM'));
process.on('SIGINT', onInterrupt);
process.on('SIGTERM', onTerminate);
const journeyDeadline = setTimeout(() => cancellation.abort(new Error('Journey exceeded its 12 minute deadline')), 12 * 60_000);
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const googleCalls = () => readFileSync(join(paths.google, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
const validPid = pid => Number.isInteger(pid) && pid > 0;
function alive(pid) {
  assert.ok(Number.isInteger(pid) && pid !== 0, 'A process or process-group ID is required');
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}
function signalTarget(pid, signal) {
  try { process.kill(pid, signal); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
}
function guardsClean() {
  assert.equal(readFileSync(writeLog, 'utf8'), '', 'A child wrote outside the fixture');
  assert.equal(readFileSync(networkLog, 'utf8'), '', 'A child attempted external network access');
}
// Poll state transitions only; never repeat a failed command or swallow an assertion.
async function until(label, check, timeout = 30_000, signal = cancellation.signal) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const value = await check();
    if (value) return value;
    await delay(100, undefined, signal ? { signal } : undefined);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
function diagnostics(text) {
  // Synthetic account credentials are still secrets: omit them from failures.
  for (const name of ['agent.key', 'access.key', 'account-recovery.json']) {
    try {
      const value = readJson(join(oxbellHome, name));
      for (const secret of [value.token, value.secret, value.encryption?.machineKey, value.encryption?.publicKey]) {
        if (typeof secret === 'string' && secret) text = text.replaceAll(secret, '[redacted]');
      }
    } catch { /* A failure can precede credential creation. */ }
  }
  return text.replace(/("(?:token|secret|machineKey|publicKey)"\s*:\s*")[^"]+/g, '$1[redacted]').slice(-8192);
}
function launch(label, executable, args, options = {}) {
  cancellation.signal.throwIfAborted();
  const child = spawn(executable, args, { cwd: paths.work, env, ...options,
    detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const record = { child, label, stdout: '', stderr: '', closed: false, error: undefined, code: undefined, signal: undefined };
  children.push(record);
  child.on('error', error => { record.error = error; });
  child.on('close', (code, signal) => { record.closed = true; record.code = code; record.signal = signal; });
  for (const stream of ['stdout', 'stderr']) child[stream].on('data', chunk => {
    // A runaway child is a failure, never an unbounded in-memory log.
    if (record[stream].length + chunk.length > 32 * 1024 * 1024) {
      record.error ??= new Error(`${label} exceeded its output limit`);
      return;
    }
    record[stream] += chunk;
  });
  return record;
}
async function run(label, executable, args, options = {}) {
  console.log(`[e2e] ${label}`);
  const { timeout = 120_000, ...spawnOptions } = options;
  const record = launch(label, executable, args, spawnOptions);
  try {
    await until(`${label} to finish`, () => {
      assert.ifError(record.error);
      return record.closed;
    }, timeout);
    assert.equal(record.code, 0, `${label}: exit ${record.code}, signal ${record.signal}`);
    if (validPid(record.child.pid)) await until(`${label} process group to exit`, () => !alive(-record.child.pid), 10_000);
    guardsClean();
    return record.stdout;
  } catch (error) {
    throw new Error(`${error.message}\n${diagnostics(record.stdout + '\n' + record.stderr)}`, { cause: error });
  }
}
const cli = args => run(`oxbell ${args.join(' ')}`, join(paths.prefix, 'bin/oxbell'), args);
function registeredTargets() {
  const live = new Set();
  const groups = new Set(children.filter(record => validPid(record.child.pid)).map(record => -record.child.pid));
  const text = readFileSync(processLog, 'utf8');
  // Each record is one append. A partial final write must be read again, not
  // mistaken for a complete process receipt during concurrent startup.
  for (const line of text.split('\n').slice(0, -1)) {
    const event = JSON.parse(line);
    assert.ok(validPid(event.pid), 'Process registry contains an invalid PID');
    if (event.event === 'start') {
      live.add(event.pid);
      if (event.detached) groups.add(-event.pid);
    } else if (event.event === 'exit') live.delete(event.pid);
    else throw new Error('Process registry contains an unknown event');
  }
  return [...groups, ...[...live].reverse()];
}
async function cleanup() {
  const errors = [];
  const known = new Set(children.filter(record => validPid(record.child.pid)).map(record => -record.child.pid));
  const reported = new Set();
  const report = error => {
    if (!reported.has(error.message)) { reported.add(error.message); errors.push(error); }
  };
  const remaining = () => {
    try { for (const pid of registeredTargets()) known.add(pid); }
    catch (error) { report(error); }
    return [...known].filter(pid => {
      try { return alive(pid); }
      catch (error) { report(error); return true; }
    });
  };
  // Signal every resource before waiting for any one of them. Re-read receipts
  // while draining so a late detached child cannot escape a failed startup.
  for (const [signal, timeout] of [['SIGTERM', 10_000], ['SIGKILL', 10_000]]) {
    const signalled = new Set();
    try {
      await until('all owned processes to exit', () => {
        const targets = remaining();
        for (const pid of targets) if (!signalled.has(pid)) {
          signalled.add(pid);
          try { signalTarget(pid, signal); } catch (error) { report(error); }
        }
        return targets.length === 0 && children.every(record => record.closed);
      }, timeout, null);
      break;
    } catch (error) { if (signal === 'SIGKILL') report(error); }
  }
  try { guardsClean(); } catch (error) { report(error); }
  return errors;
}
let failure;
try {
  let tarball = process.env.OXBELL_TARBALL;
  if (tarball !== undefined) {
    assert.ok(isAbsolute(tarball), 'OXBELL_TARBALL must be an absolute path');
    assert.ok(statSync(tarball).isFile(), 'OXBELL_TARBALL must name a packed file');
    console.log('[e2e] Reuse the supplied packed package');
  } else {
    const packed = JSON.parse(await run('Pack the built package', process.execPath,
      [npmCli, 'pack', '--workspace', 'oxbell', '--ignore-scripts', '--json', '--pack-destination', paths.artifacts],
      { cwd: repository }));
    assert.equal(packed.length, 1);
    tarball = join(paths.artifacts, packed[0].filename);
  }
  // This is preparation, like npm ci: npm lifecycle scripts run normally.
  await run('Install packed oxbell in a clean prefix (lifecycle scripts enabled)', process.execPath,
    [npmCli, 'install', '--global', '--foreground-scripts', '--prefix', paths.prefix, tarball],
    { timeout: 300_000 });
  assert.ok(!existsSync(oxbellHome), 'Installation must not initialize a OxBell home');
  // macOS npm may or may not create ~/Library during installation; nothing else is allowed.
  const homeAfterInstall = readdirSync(paths.home);
  if (process.platform === 'darwin' && homeAfterInstall.length > 0) assert.deepEqual(homeAfterInstall, ['Library']);
  else assert.deepEqual(homeAfterInstall, []);
  const installed = join(paths.prefix, 'lib/node_modules/oxbell');
  assert.ok(realpathSync(join(paths.prefix, 'bin/oxbell')).startsWith(`${installed}/`));
  // Native setup must work without an account, enrollment or listening service.
  env.NODE_OPTIONS += ` --require ${JSON.stringify(networkGuard)} --require ${JSON.stringify(join(repository, 'scripts/e2e-scheduler.cjs'))}`;
  env.OXBELL_WRITE_ROOTS = JSON.stringify([oxbellHome, paths.tmp, paths.google, paths.provider,
    paths.project, paths.scheduler, join(paths.home, '.codex')]);
  assert.equal((await cli(['--version'])).trim(), `oxbell version: ${readJson(join(repository, 'packages/oxbell/package.json')).version}`);
  assert.ok(!existsSync(oxbellHome), 'Version must not initialize a home');
  const noLegacyState = () => {
    for (const name of ['agent.key', 'access.key', 'account-recovery.json', 'server-data', 'daemon.state.json']) {
      assert.ok(!existsSync(join(oxbellHome, name)), `Default CLI must not create ${name}`);
    }
  };
  const providerCalls = () => existsSync(join(paths.provider, 'calls.jsonl'))
    ? readFileSync(join(paths.provider, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  const turns = () => providerCalls().filter(call => call.method === 'native/turn');
  const privateFile = file => assert.equal(statSync(file).mode & 0o777, 0o600, `${file} must be private`);
  const setup = JSON.parse(await cli(['setup', '--json']));
  assert.equal(setup.type, 'native-setup');
  assert.equal(setup.account, owner);
  assert.equal(setup.hub.id, hubId);
  assert.equal(setup.hub.link, hubLink);
  assert.equal(setup.folder.folder.id, 'fixture-folder');
  assert.equal(setup.oldblue.created, true);
  assert.equal(setup.oldblue.session.role, 'oldblue');
  assert.equal(setup.oldblue.session.provider, 'codex');
  assert.equal(setup.pm, null, 'Setup must not fabricate a project before a request');
  assert.deepEqual(readJson(join(oxbellHome, 'google/drive-folder.json')), { account: owner, id: 'fixture-folder', name: 'OxBell' });
  assert.deepEqual(readJson(join(oxbellHome, 'google/hub.json')), { account: owner, id: hubId, filled: true });
  assert.deepEqual(readJson(join(oxbellHome, 'google/owner-identity.json')), {
    version: 1, account: owner, hubId, status: 'bound', user: ownerAuthor.user,
    commentId: 'fixture-owner-binding', postId: 'fixture-owner-post',
  });
  for (const name of ['google/drive-folder.json', 'google/hub.json', 'google/owner-identity.json', 'native/oldblue.json']) privateFile(join(oxbellHome, name));
  noLegacyState();
  const creates = googleCalls().filter(call => call[0] === 'drive' && call[1] === 'create_file');
  assert.equal(creates.length, 2, 'Setup must create exactly one Drive folder and one Hub');
  assert.ok(creates[0].includes(`--contentMimeType=${folderType}`));
  assert.ok(creates[1].includes('--parentId=fixture-folder'));
  assert.ok(creates[1].includes('--contentMimeType=application/vnd.google-apps.document'));
  const setupUpdates = googleCalls().filter(call => call[0] === 'docs' && call[1] === 'update_doc')
    .flatMap(call => call.filter(arg => arg.startsWith('--requests=')).map(arg => JSON.parse(arg.slice(11))));
  const documentFile = join(paths.google, 'document.json');
  const setupDocument = readJson(documentFile);
  const readme = setupDocument.tabs.find(tab => tab.tabProperties.title === 'README');
  const projects = setupDocument.tabs.find(tab => tab.tabProperties.title === 'Projects');
  assert.deepEqual(setupDocument.tabs.map(tab => tab.tabProperties.title), ['README', 'Post Office', 'Projects']);
  assert.deepEqual(projects.childTabs.map(tab => tab.tabProperties.title), ['template']);
  const ownerChip = readme.documentTab.body.content.flatMap(block => block.paragraph?.elements ?? [])
    .find(element => element.person);
  assert.deepEqual(setupUpdates.filter(request => request.insertPerson).map(request => request.insertPerson), [
    { personProperties: { email: owner }, location: { index: ownerChip.startIndex, tabId: readme.tabProperties.tabId } },
  ], 'Setup must insert the owner by email without sending a name');
  assert.equal(setupUpdates.filter(request => request.insertComment).length, 1, 'New setup binds the owner with one useful comment');
  for (const title of ['Post Office', 'Projects', 'template']) {
    assert.ok(setupUpdates.some(request => request.addDocumentTab?.tabProperties.title === title));
  }
  for (const tab of tabsOf(setupDocument.tabs)) {
    assert.ok(setupUpdates.some(request => request.insertText?.location.tabId === tab.tabProperties.tabId && request.insertText.text.trim()));
  }
  assert.deepEqual(turns().map(turn => turn.kind), ['initialize']);

  // Add external comments and an unrelated tab to the actual setup result;
  // never replace the Hub content or fabricate a resolved owner chip.
  projects.documentTab.commentAnchors = { 'anchor-human': {}, 'anchor-denied': {}, 'anchor-bot': {},
    'anchor-name-only': {}, 'anchor-wrong-user': {} };
  setupDocument.tabs.push(unassigned);
  writeFileSync(documentFile, JSON.stringify(setupDocument));
  assert.deepEqual(JSON.parse(await cli(['access', 'list', '--json'])), {
    authors: ['Owner'], owner: 'Owner', source: 'readme', hub: { id: hubId, link: hubLink },
  });
  const quote = text => "'" + text.replaceAll("'", "'\"'\"'") + "'";
  const cronFile = join(paths.scheduler, 'crontab');
  const cron = readFileSync(cronFile, 'utf8');
  const entries = cron.split('\n').filter(line => line.startsWith('* * * * * '));
  assert.equal(entries.length, 1, 'Setup must install exactly one finite Docs schedule');
  assert.match(entries[0], /hub watch --once --json/);
  assert.ok(entries[0].includes(`${quote(join(paths.prefix, 'bin/oxbell'))} hub watch --once --json`),
    'The scheduled entry must use the installed CLI whose package target was verified');
  assert.ok(entries[0].includes(`HOME='${paths.home}'`));
  assert.ok(entries[0].includes(`OXBELL_HOME_DIR='${oxbellHome}'`));
  // The memory jobs get their own block; the reuse checks below cover it too.
  const memoryTag = `# oxbell-native-memory:${Buffer.from(oxbellHome).toString('base64url')}`;
  const cronLines = cron.split('\n');
  const memoryStart = cronLines.indexOf(memoryTag);
  assert.ok(memoryStart >= 0 && cronLines.lastIndexOf(memoryTag) === memoryStart, 'Setup must install exactly one memory jobs block');
  assert.equal(cronLines[memoryStart + 7], `${memoryTag}:end`);
  const memoryJobs = cronLines.slice(memoryStart + 3, memoryStart + 5);
  assert.match(memoryJobs[0], /^30 12 \* \* \* .* memory observe --days 3 2>&1 /);
  assert.match(memoryJobs[1], /^30 16 \* \* 1 .* memory reflect && .* memory archive --scheduled && .* memory cleanup --scheduled && .* backup now --scheduled; } 2>&1 /);
  for (const job of memoryJobs) {
    assert.ok(job.includes(`${quote(join(paths.prefix, 'bin/oxbell'))} memory `), 'The memory jobs must use the installed CLI');
    assert.ok(job.includes(`OXBELL_HOME_DIR='${oxbellHome}'`));
  }
  const scheduled = JSON.parse(await cli(['hub', 'watch', '--json']));
  assert.equal(scheduled.reused, true);
  assert.equal(readFileSync(cronFile, 'utf8'), cron, 'Schedule reuse must preserve every entry');
  const setupAgain = JSON.parse(await cli(['setup', '--json']));
  assert.equal(setupAgain.oldblue.created, false);
  assert.equal(setupAgain.oldblue.session.threadId, setup.oldblue.session.threadId);
  assert.deepEqual(JSON.parse(await cli(['access', 'bind-owner', '--json'])), { bound: true, reused: true });
  const ownerWrites = googleCalls().filter(call => call[0] === 'docs' && call[1] === 'update_doc')
    .flatMap(call => call.filter(arg => arg.startsWith('--requests=')).map(arg => JSON.parse(arg.slice(11))))
    .filter(request => request.insertComment);
  assert.equal(ownerWrites.length, 1, 'Repeated setup and explicit binding must reuse the direct receipt');
  assert.equal(googleCalls().filter(call => call[0] === 'drive' && call[1] === 'create_file').length, 2);
  assert.equal(readFileSync(cronFile, 'utf8'), cron);

  // Exercise the product-generated command, including its installed entry and
  // clean environment. Add ONLY offline boundary/guard variables to env -i;
  // this does not claim cron daemon execution or real provider acceptance.
  const fixtureKeys = ['NODE_OPTIONS', 'OXBELL_WRITE_ROOTS', 'OXBELL_WRITE_LOG', 'OXBELL_NETWORK_LOG',
    'FAKE_GWSCLI_DIR', 'OXBELL_E2E_PROVIDER', 'OXBELL_E2E_NATIVE', 'OXBELL_E2E_SCHEDULER',
    'TMPDIR', 'TMP', 'TEMP', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME'];
  const cronCommand = entries[0].slice('* * * * * '.length);
  assert.equal(cronCommand.split('/usr/bin/env -i ').length, 2);
  const guardedCommand = cronCommand.replace('/usr/bin/env -i ',
    `/usr/bin/env -i ${fixtureKeys.map(key => `${key}=${quote(env[key])}`).join(' ')} `);
  const watchLog = join(oxbellHome, 'native/docs-watch.log');
  const scheduledPass = async label => {
    await run(label, '/bin/sh', ['-c', guardedCommand]);
    // Each scheduled pass replaces the bounded log with its latest result.
    const result = JSON.parse(readFileSync(watchLog, 'utf8').trim());
    assert.deepEqual(result.errors, []);
    assert.equal(result.pending, 0);
    noLegacyState();
    return result;
  };
  writeFileSync(join(paths.google, 'upload-outage'), 'Deliberate offline upload outage\n');
  const injectComments = comments => {
    const doc = readJson(documentFile);
    doc.comments = [...setupDocument.comments, ...comments];
    writeFileSync(documentFile, JSON.stringify(doc));
  };
  const visitorAuthor = { user: 'users/987654321098765432109', displayName: 'Visitor' };
  const denied = comment('denied', visitorAuthor, deniedRequest);
  // An active binding requires identity evidence, even for the exact owner name.
  const nameOnly = comment('name-only', { displayName: 'Owner' }, 'Start Project Name Only.');
  const wrongUser = comment('wrong-user', { ...visitorAuthor, displayName: 'Owner' }, 'Start Project Wrong User.');
  const bot = comment('bot', ownerAuthor, 'Example-agent: bot-only request');
  const unassignedComment = comment('unassigned', ownerAuthor, 'This tab has no PM.');
  const ignored = [denied, nameOnly, wrongUser, bot, unassignedComment];
  injectComments(ignored);
  assert.equal((await scheduledPass('Scheduled refusal pass')).processed, 0);
  const watchFile = join(oxbellHome, 'native/docs-watch.json');
  // A refusal may leave the initial store unmaterialized. It must never create a delivery.
  if (existsSync(watchFile)) {
    const refused = readJson(watchFile);
    assert.deepEqual(refused.requests, []);
    assert.deepEqual(refused.routes, []);
  }
  assert.equal(turns().length, 1, 'Denied, impersonated, bot and unassigned posts cannot launch a task');
  assert.ok(!existsSync(join(oxbellHome, 'native/pm-project-a.json')));
  assert.ok(readJson(documentFile).comments.every(thread => thread.replies.length === 0));

  const human = comment('human', ownerAuthor, humanRequest);
  injectComments([human, ...ignored]);
  assert.doesNotMatch(humanRequest, /^[\w.-]+-agent:/);
  const first = await scheduledPass('Scheduled Projects comment creates project and delivers accepted worker answer');
  assert.equal(first.processed, 1); assert.equal(first.posted, 1);
  const state = readJson(watchFile);
  assert.equal(state.routes.length, 1); assert.equal(state.requests.length, 1);
  const route = state.routes[0], request = state.requests[0];
  const pmFile = join(oxbellHome, 'native/pm-project-a.json');
  const pm = readJson(pmFile);
  assert.equal(route.projectId, 'project-a'); assert.equal(route.threadId, pm.threadId);
  assert.equal(route.path, pm.path); assert.equal(pm.provider, 'codex');
  assert.equal(pm.path, join(oxbellHome, 'native/projects/project-a'));
  assert.notEqual(pm.threadId, setup.oldblue.session.threadId);
  assert.equal(request.content, humanRequest, 'The full human comment and interior quote must survive delivery');
  assert.equal(request.commentId, 'thread-human'); assert.equal(request.postId, 'post-human');
  assert.equal(request.threadId, pm.threadId); assert.equal(request.workerStarted, true);
  assert.equal(request.accepted, true); assert.ok(request.posted); assert.equal(request.outcomeRecorded, true);
  privateFile(pmFile); privateFile(watchFile);
  assert.equal(statSync(join(oxbellHome, 'native')).mode & 0o777, 0o700);
  const pmTab = readJson(documentFile).tabs.find(tab => tab.tabProperties.title === 'Projects')
    .childTabs.find(tab => tab.tabProperties.tabId === route.tabId);
  assert.ok(pmTab, 'The product must create its project page');
  const page = pmTab.documentTab.body.content.flatMap(block => block.paragraph?.elements ?? [])
    .map(element => element.textRun?.content ?? '').join('');
  assert.deepEqual(page.split('\n').slice(0, 2), [
    'PM: Project A PM. PM Doc: Open project record',
    'Project: project-a',
  ]);
  const sourceKey = createHash('sha256').update(JSON.stringify([hubId, 'project-a', request.tabId, request.commentId, request.postId])).digest('hex').slice(0, 24);
  const expectedRecord = `Request ${sourceKey} · Owner: project-a-PM · Status: done · Next: Human review in the original thread · Assignments: docs-${request.id}-arithmetic: codex / accepted · Receipt: original thread`;
  assert.equal(request.projectRecord.phase, 'done');
  assert.equal(request.projectRecord.page.text, expectedRecord);
  assert.equal(request.projectRecord.pm, undefined);
  assert.equal(page.split('\n').filter(line => line === expectedRecord).length, 1);
  assert.ok(page.indexOf(expectedRecord) > page.indexOf('Completed\n'));
  const pmDocument = readJson(join(paths.google, 'document-fixture-pm.json'));
  const pmText = pmDocument.tabs[0].documentTab.body.content.flatMap(block => block.paragraph?.elements ?? []).map(element => element.textRun?.content ?? '').join('');
  assert.ok(!pmText.includes(sourceKey), 'The private Doc must not mirror page progress');
  const action = 'Confirm the sum with the project owner.';
  assert.deepEqual(request.projectRecord.notices, { [`docs-${request.id}-arithmetic.action.0`]: { text: action } });
  assert.equal(pmText.split('\n').filter(line => line === action).length, 1);
  const actionRun = pmDocument.tabs[0].documentTab.body.content.flatMap(block => block.paragraph?.elements ?? [])
    .find(element => element.textRun?.content === action);
  assert.equal(actionRun?.textRun.textStyle.link.url, `${hubLink}?tab=${request.tabId}&disco=${request.commentId}`);
  assert.equal(route.pmRecord.documentId, 'fixture-pm');
  assert.ok(pmTab.documentTab.body.content[0].paragraph.elements.some(element => element.textRun?.textStyle?.link?.url === 'https://docs.google.com/document/d/fixture-pm/edit'));
  assert.deepEqual(page.trimEnd().split('\n').slice(2).filter(line => line !== expectedRecord), [
    'Project Level Rules', 'None.', 'Inbox', 'Message to post', 'None.',
    'Workstreams', 'Project A', 'outcome', 'None.', 'context', 'Original thread',
    'todos', 'None.', 'work-items', 'Review', 'Responses and results: original thread.',
    'In Flight', 'None.', 'Completed', 'None.', 'Not started', 'None.',
  ]);
  const workerRoot = join(oxbellHome, 'native/happyherd-workers');
  const workers = readdirSync(workerRoot).map(name => join(workerRoot, name, 'worker.json'));
  assert.equal(workers.length, 1);
  const worker = readJson(workers[0]); privateFile(workers[0]);
  assert.equal(worker.via, 'codex'); assert.equal(worker.state, 'accepted');
  assert.equal(worker.pmThreadId, pm.threadId); assert.equal(worker.taskId, `docs-${request.id}-arithmetic`);
  assert.notEqual(worker.sessionId, pm.threadId); assert.notEqual(worker.sessionId, setup.oldblue.session.threadId);
  assert.deepEqual(turns().map(turn => turn.kind), ['initialize', 'plan', 'initialize', 'brief', 'worker', 'review', 'summary']);
  assert.equal(turns().find(turn => turn.kind === 'review').threadId, pm.threadId);
  const replies = () => readJson(documentFile).comments.find(thread => thread.commentId === 'thread-human').replies;
  assert.equal(replies().length, 1);
  assert.deepEqual(replies()[0].author, ownerAuthor, 'Reply reconciliation must accept the proven user resource without me/email');
  assert.ok(replies()[0].content.startsWith('project-a-PM-agent: 2 + 3 = 5.\n'));
  assert.ok(replies()[0].content.includes(`${hubLink}?tab=${encodeURIComponent(route.tabId)}`));
  assert.ok(replies()[0].content.endsWith(`[oxbell-native:${request.id}]`));
  assert.equal((await scheduledPass('Repeated schedule does not create another project, worker or reply')).posted, 0);
  assert.equal(replies().length, 1); assert.equal(turns().length, 7);

  // Setup and every earlier CLI process have exited. A new scheduled process
  // must route a Projects-thread follow-up to that SAME PM, not back to OldBlue.
  const doc = readJson(documentFile);
  doc.comments.find(thread => thread.commentId === 'thread-human').replies.push({ postId: 'post-follow-up',
    content: 'What was the accepted result?', author: { ...ownerAuthor }, createTime: new Date(Date.now() + 1000).toISOString() });
  writeFileSync(documentFile, JSON.stringify(doc));
  const follow = await scheduledPass('Scheduled original-thread follow-up resumes the accepting PM');
  assert.equal(follow.posted, 1); assert.equal(follow.processed, 1);
  const followed = readJson(watchFile);
  assert.equal(followed.routes.length, 1); assert.equal(followed.requests.length, 2);
  assert.ok(followed.requests.every(item => item.threadId === pm.threadId && item.accepted && item.posted));
  assert.equal(turns().at(-1).kind, 'follow-up'); assert.equal(turns().at(-1).threadId, pm.threadId);
  assert.equal(readdirSync(workerRoot).length, 1, 'A direct follow-up must not create another worker');
  assert.equal(replies().length, 3);
  assert.match(replies().at(-1).content, /^project-a-PM-agent: The accepted result was 2 \+ 3 = 5\./);
  const finalPass = await scheduledPass('Repeated follow-up pass ignores both agent answers');
  assert.equal(finalPass.processed, 0); assert.equal(finalPass.posted, 0);
  assert.equal(turns().length, 8); assert.equal(replies().length, 3);
  assert.deepEqual(readJson(join(paths.google, 'document-fixture-pm.json')), pmDocument,
    'Retries and a direct answer must not duplicate the PM action or append routine status');
  for (const id of ignored.map(thread => thread.commentId)) {
    assert.equal(readJson(documentFile).comments.find(thread => thread.commentId === id).replies.length, 0);
  }
  // Native memory is captured by the actual product; the provider does not
  // fabricate an observer append or write any product-owned state.
  const roleFolders = readdirSync(join(oxbellHome, 'commanders'));
  assert.equal(roleFolders.length, 2);
  const pmRole = roleFolders.find(name => name !== 'oldblue');
  // Repeated deliveries keep their machine receipts; L2/L3 contain no activity.
  // The on-demand L1 observer does not run during this scheduled journey.
  const receiptFolder = join(oxbellHome, 'native/outcomes');
  const expectedReceipts = followed.requests.map(item => {
    assert.equal(item.outcomeRecorded, true);
    const key = createHash('sha256').update(JSON.stringify(['native-outcome-v1', item.projectId, item.id])).digest('hex');
    const file = join(receiptFolder, `${key}.json`);
    privateFile(file);
    assert.deepEqual(readJson(file), { version: 1, worker: !!item.workerStarted,
      projectCreated: !!item.projectReady, completed: true });
    return `${key}.json`;
  });
  assert.deepEqual(readdirSync(receiptFolder).sort(), expectedReceipts.sort(), 'Repeated passes must not duplicate outcome receipts');
  const memories = new Map();
  for (const role of ['oldblue', pmRole]) {
    for (const tier of ['1-working-memory.md', '2-long-term-memory.md']) {
      const memoryRelative = `commanders/${role}/agentcontext/memory/${tier}`;
      const memory = readFileSync(join(oxbellHome, memoryRelative), 'utf8');
      assert.ok(memory.trim(), 'Each native role must retain its curated memory');
      privateFile(join(oxbellHome, memoryRelative));
      assert.ok(!memory.includes('<!-- oxbell:project-activity:v1 -->'), 'Delivery activity must stay outside L2/L3');
      memories.set(memoryRelative, memory);
    }
    assert.equal(readFileSync(join(oxbellHome, `commanders/${role}/agentcontext/memory/0-observations.jsonl`), 'utf8'), '');
  }
  writeFileSync(join(paths.google, 'upload-outage'), 'Deliberate offline upload outage\n');
  const backup = JSON.parse(await cli(['backup', 'now', '--json']));
  assert.equal(backup.queued, true); assert.equal(backup.uploaded, false);
  const queued = readJson(join(oxbellHome, 'backup/queue', `${backup.snapshotId}.json`));
  assert.equal(queued.account, owner);
  const snapshot = JSON.parse(gunzipSync(Buffer.from(queued.archive, 'base64')).toString('utf8'));
  for (const [memoryRelative, memory] of memories) {
    const memoryIndex = snapshot.manifest.files.findIndex(file => file.path === memoryRelative);
    assert.ok(memoryIndex >= 0, `Backup must contain ${memoryRelative}`);
    assert.equal(Buffer.from(snapshot.contents[memoryIndex], 'base64').toString('utf8'), memory);
  }
  assert.ok(snapshot.manifest.files.every(file => !file.path.startsWith('native/') && !file.path.startsWith('.codex/')),
    'Provider transcripts and delivery requests must not enter curated-memory backups');
  assert.ok(JSON.parse(await cli(['backup', 'status', '--json'])).pending >= 1);
  guardsClean(); noLegacyState();
  assert.deepEqual(readdirSync(paths.work), [], 'CLI must not write into the working directory');
} catch (error) {
  failure = error;
  // These logs belong only to the disposable fixture. Preserve bounded,
  // redacted diagnostics before cleanup so a failed stage remains reviewable.
  const logs = join(oxbellHome, 'logs');
  if (existsSync(logs)) for (const name of readdirSync(logs).filter(name => name.endsWith('.log')).sort().slice(-3)) {
    console.error(`[e2e] Fixture log ${name}:\n${diagnostics(readFileSync(join(logs, name), 'utf8'))}`);
  }
  const providerLog = join(paths.provider, 'calls.jsonl');
  if (existsSync(providerLog)) console.error(`[e2e] Provider fixture calls:\n${diagnostics(readFileSync(providerLog, 'utf8'))}`);
} finally {
  clearTimeout(journeyDeadline);
}
const cleanupErrors = await cleanup();
// Require zero remaining owned processes, including detached provider children.
try {
  await until('every registered child to exit', () => registeredTargets().every(pid => !alive(pid)), 10_000, null);
} catch (error) { cleanupErrors.push(error); }
process.off('SIGINT', onInterrupt);
process.off('SIGTERM', onTerminate);
if (!failure && cancellation.signal.aborted) failure = cancellation.signal.reason;
if (cleanupErrors.length === 0) {
  try { rmSync(root, { recursive: true, force: true }); }
  catch (error) { cleanupErrors.push(error); }
}
if (failure || cleanupErrors.length) {
  console.error(`[e2e] Failed after ${((performance.now() - startedAt) / 1000).toFixed(1)}s; ${cleanupErrors.length ? 'cleanup errors; fixture retained at ' + root : 'all children stopped and fixture removed'}.`);
  throw new AggregateError([...(failure ? [failure] : []), ...cleanupErrors], 'Installed journey failed');
}
console.log(`[e2e] Offline coverage passed in ${((performance.now() - startedAt) / 1000).toFixed(1)}s: installed default CLI → finite setup → captured cron command → owner-only Docs project creation → one worker → same PM acceptance → original-thread answer and follow-up → duplicate refusal → memory backup → cleanup. Google, Codex and OS scheduling were fixtures; this is not real-account acceptance.`);
