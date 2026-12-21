// Installed product journey. Preparation downloads npm dependencies; from setup
// onward every Node child inherits the write and loopback-only network guards.
// Reuses clean-install's guard/isolation and google/testing's process stand-in.
// Unlike packed-home-check, only the product creates account and machine state.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { delimiter, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const repository = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
assert.equal(Number(process.versions.node.split('.')[0]), 24, 'The journey requires Node 24');
assert.ok(['linux', 'darwin'].includes(process.platform), 'The journey supports Linux and macOS');
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run through npm run test:e2e');
const startedAt = performance.now();
const root = realpathSync(mkdtempSync(join(tmpdir(), 'bellox-e2e-')));
const paths = Object.fromEntries(['home', 'prefix', 'cache', 'config', 'tmp', 'work', 'artifacts', 'bin', 'google', 'provider', 'project']
  .map(name => [name, join(root, name)]));
for (const directory of Object.values(paths)) mkdirSync(directory);
const belloxHome = join(paths.home, '.bellox');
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
// Prisma uses Library on macOS even with XDG_CONFIG_HOME set (clean-install).
if (process.platform === 'darwin') {
  mkdirSync(join(paths.config, 'Library'));
  symlinkSync(join(paths.config, 'Library'), join(paths.home, 'Library'));
}
symlinkSync(process.execPath, join(paths.bin, 'node'));
for (const [source, destination] of [
  ['packages/bellox/src/google/testing/fake-gwscli.mjs', 'google/testing/fake-gwscli.mjs'],
  ['packages/bellox/src/pm/testing/gwscli.mjs', 'pm/testing/gwscli.mjs'],
  ['scripts/e2e-google.mjs', 'e2e-google.mjs'],
  ['scripts/e2e-codex.mjs', 'e2e-codex.mjs'],
]) {
  mkdirSync(join(paths.bin, destination, '..'), { recursive: true });
  copyFileSync(join(repository, source), join(paths.bin, destination));
}
for (const [command, script] of [['gwscli', 'e2e-google'], ['codex', 'e2e-codex']]) {
  writeFileSync(join(paths.bin, command), `#!/bin/sh\nexec node "$(dirname "$0")/${script}.mjs" "$@"\n`, { mode: 0o755 });
}
const owner = 'owner@example.com';
const folderType = 'application/vnd.google-apps.folder';
const hubId = 'fixture-hub';
const hubLink = `https://docs.google.com/document/d/${hubId}/edit`;
const folderLink = 'https://drive.google.com/drive/folders/fixture-folder';
const folderFile = { id: 'fixture-folder', title: 'BellOx', mimeType: folderType, parentId: 'root', owner, trashed: false };
const hubFile = { id: hubId, title: 'BellOx Hub', mimeType: 'application/vnd.google-apps.document', parentId: 'fixture-folder', trashed: false };
// The same Docs conversion responses used by commands/hub.test.ts. The call
// assertions below require the product to create the Doc and fill its tabs.
const tab = (tabId, title, content) => ({
  tabProperties: { tabId, title },
  documentTab: { body: { content: [{ sectionBreak: {} },
    { startIndex: 1, paragraph: { elements: [{ startIndex: 1, textRun: { content } }] } }] } },
});
const document = (...tabs) => ({ stdout: { content: { documentId: hubId, tabs } } });
// Human comments intentionally have no agent label. Only external Google data
// is supplied here: the harness never seeds a PM, session or watcher record.
const humanRequest = 'Please calculate 2 + 3. I quote "Example-agent: note" here as a person.';
const deniedRequest = 'Please answer this request from an unlisted visitor.';
const comment = (id, author, content) => ({
  commentId: `thread-${id}`, anchorId: `anchor-${id}`, status: 'OPEN', replies: [],
  headPost: { postId: `post-${id}`, author: { displayName: author }, content,
    createTime: '2026-01-02T00:00:01Z' },
});
const readme = tab('t.0', 'README', 'Who may trigger agents\n');
readme.documentTab.body.content.push({ paragraph: { bullet: { listId: 'fixture-list' },
  elements: [{ person: { personProperties: { name: 'Owner', email: owner } } }] } });
const projects = tab('t.1', 'Projects', 'Projects\n');
// Projects belongs to OldBlue. Exercise no-manager refusal on a separate tab
// until the real PM command creates its own tab below.
const unassignedTabId = 't.unassigned';
const unassigned = tab(unassignedTabId, 'Unassigned', '\n');
unassigned.documentTab.commentAnchors = { 'anchor-human': {}, 'anchor-denied': {} };
const hubComments = { stdout: { content: { documentId: hubId,
  tabs: [readme, projects, tab('t.2', 'Global Rules', '\n'), unassigned],
  comments: [comment('human', 'Owner', humanRequest), comment('denied', 'Visitor', deniedRequest)],
} } };
writeFileSync(join(paths.google, 'scenario.json'), JSON.stringify({
  'people get_user_profile': { stdout: { emailAddress: owner, name: 'Owner' } },
  'drive search_files': { stdout: { files: [] } },
  'drive create_file': [{ stdout: folderFile }, { stdout: hubFile }],
  // In order: the second setup checks the folder, hub ensure the Hub, the third setup both.
  'drive get_file_metadata': [{ stdout: folderFile }, { stdout: hubFile }, { stdout: folderFile }, { stdout: hubFile }],
  'docs read_doc': [document(tab('t.0', 'Tab 1', '{{OWNER}}\n')),
    document(tab('t.0', 'README', 'Owner\n'), tab('t.1', 'Projects', '\n'), tab('t.2', 'Global Rules', '\n')),
    hubComments],
  'docs update_doc': { stdout: { replies: [] } },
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
  BELLOX_WRITE_ROOTS: JSON.stringify(Object.entries(paths).filter(([key]) => key !== 'home').map(([, value]) => value)),
  BELLOX_WRITE_LOG: writeLog, BELLOX_NETWORK_LOG: networkLog, FAKE_GWSCLI_DIR: paths.google,
  BELLOX_E2E_PROVIDER: paths.provider,
};
const children = [];
const cancellation = new globalThis.AbortController();
const onInterrupt = () => cancellation.abort(new Error('Journey interrupted by SIGINT'));
const onTerminate = () => cancellation.abort(new Error('Journey interrupted by SIGTERM'));
process.on('SIGINT', onInterrupt);
process.on('SIGTERM', onTerminate);
const journeyDeadline = setTimeout(() => cancellation.abort(new Error('Journey exceeded its 12 minute deadline')), 12 * 60_000);
let daemonPid;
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
      const value = readJson(join(belloxHome, name));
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
  const { timeout = 120_000, code = 0, ...spawnOptions } = options;
  const record = launch(label, executable, args, spawnOptions);
  try {
    await until(`${label} to finish`, () => {
      assert.ifError(record.error);
      return record.closed;
    }, timeout);
    assert.equal(record.code, code, `${label}: exit ${record.code}, signal ${record.signal}`);
    if (validPid(record.child.pid)) await until(`${label} process group to exit`, () => !alive(-record.child.pid), 10_000);
    guardsClean();
    return record.stdout;
  } catch (error) {
    throw new Error(`${error.message}\n${diagnostics(record.stdout + '\n' + record.stderr)}`, { cause: error });
  }
}
const cli = (args, options) => run(`bellox ${args.join(' ')}`, join(paths.prefix, 'bin/bellox'), args, options);
async function portIsFree() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(3005, '127.0.0.1', resolve);
  });
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
}
async function stopSetup(record) {
  assert.ok(validPid(record.child.pid), 'Setup must have a process ID');
  signalTarget(-record.child.pid, 'SIGTERM');
  await until('setup and its server to close', () => record.closed);
  await until('setup process group to exit', () => !alive(-record.child.pid));
}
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
  if (validPid(daemonPid)) known.add(daemonPid);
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
  // This is preparation, like npm ci: npm lifecycle scripts run normally.
  const packed = JSON.parse(await run('Pack the built package', process.execPath,
    [npmCli, 'pack', '--workspace', 'bellox', '--ignore-scripts', '--json', '--pack-destination', paths.artifacts],
    { cwd: repository }));
  assert.equal(packed.length, 1);
  await run('Install packed bellox in a clean prefix (lifecycle scripts enabled)', process.execPath,
    [npmCli, 'install', '--global', '--foreground-scripts', '--prefix', paths.prefix, join(paths.artifacts, packed[0].filename)],
    { timeout: 300_000 });
  assert.ok(!existsSync(belloxHome), 'Installation must not initialize a BellOx home');
  assert.deepEqual(readdirSync(paths.home), process.platform === 'darwin' ? ['Library'] : []);
  const installed = join(paths.prefix, 'lib/node_modules/bellox');
  assert.ok(realpathSync(join(paths.prefix, 'bin/bellox')).startsWith(`${installed}/`));
  assert.ok(existsSync(join(installed, 'vendor/server/dist/standalone.mjs')), 'Installed bundled server is required');
  env.NODE_OPTIONS += ` --require ${JSON.stringify(networkGuard)}`;
  env.BELLOX_WRITE_ROOTS = JSON.stringify([belloxHome, paths.tmp, paths.google, paths.provider,
    paths.project, join(paths.home, '.codex')]);
  assert.equal((await cli(['--version'])).trim(), `bellox version: ${readJson(join(repository, 'packages/bellox/package.json')).version}`);
  assert.ok(!existsSync(belloxHome), 'Version must not initialize a home');
  // setup currently owns only the default port. Refuse any pre-existing service.
  await portIsFree();
  console.log('[e2e] bellox setup (bundled server, account and first-run report)');
  const setup = launch('bellox setup', join(paths.prefix, 'bin/bellox'), ['setup']);
  const firstRunDone = 'Then run bellox setup again: it keeps what is done and goes on.';
  await until('setup account readiness and its first-run report', () => {
    assert.ifError(setup.error);
    assert.equal(setup.closed, false, 'Setup exited before readiness');
    assert.equal(setup.child.exitCode, null, 'Setup exited before readiness');
    assert.equal(setup.child.signalCode, null, 'Setup was interrupted');
    return setup.stdout.includes(firstRunDone);
  }, 90_000).catch(error => {
    throw new Error(`${error.message}\nSetup output:\n${diagnostics(setup.stdout + '\n' + setup.stderr)}`, { cause: error });
  });
  assert.match(setup.stdout, /Starting the bundled local server/);
  assert.ok(setup.stdout.includes('Account ready on http://127.0.0.1:3005'));
  // Without a terminal, setup names the account to choose: it does not take
  // the signed-in Google account, start a sign-in or start the daemon.
  assert.ok(setup.stdout.includes([
    `Google account: not chosen yet (gwscli is signed in as ${owner})`,
    'OldBlue: starts once the Hub is ready',
    '',
    'Next steps:',
    `- Choose the Google account BellOx uses: bellox drive ensure --account EMAIL. gwscli must be signed in as that account; it is signed in as ${owner} now.`,
    '',
    firstRunDone,
  ].join('\n')), 'Setup must name the Google account step');
  assert.deepEqual(googleCalls(), [['people', 'get_user_profile']], 'Setup may only ask gwscli who is signed in');
  assert.ok(!existsSync(join(belloxHome, 'google')), 'Setup must not choose a Google account by itself');
  assert.ok(!existsSync(join(belloxHome, 'daemon.state.json')), 'Setup without a terminal must not start the daemon');
  for (const file of ['agent.key', 'access.key', 'account-recovery.json', 'settings.json', 'server-data', 'AGENTS.md']) {
    assert.ok(existsSync(join(belloxHome, file)), `Setup must create ${file}`);
  }
  for (const file of ['agent.key', 'access.key', 'account-recovery.json']) {
    assert.equal(statSync(join(belloxHome, file)).mode & 0o777, 0o600, `${file} must be private`);
  }
  const settings = readJson(join(belloxHome, 'settings.json'));
  assert.equal(settings.serverUrl, 'http://127.0.0.1:3005');
  assert.equal(settings.webappUrl, settings.serverUrl);
  const access = readJson(join(belloxHome, 'access.key'));
  assert.ok(access.token && access.encryption?.machineKey, 'Setup must enroll this machine');
  const response = await fetch(`${settings.serverUrl}/health`, { signal: globalThis.AbortSignal.any([cancellation.signal, globalThis.AbortSignal.timeout(5000)]) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).service, 'happyherd-server');
  guardsClean();

  const receipt = JSON.parse(await cli(['drive', 'ensure', '--account', owner, '--json']));
  assert.deepEqual(receipt, { name: 'BellOx', id: 'fixture-folder',
    link: 'https://drive.google.com/drive/folders/fixture-folder', account: owner, created: true });
  assert.deepEqual(readJson(join(belloxHome, 'google/drive-folder.json')), { account: owner, id: 'fixture-folder', name: 'BellOx' });
  assert.deepEqual(googleCalls().slice(1), [
    ['people', 'get_user_profile'],
    ['drive', 'search_files', `--query=title = 'BellOx' and mimeType = '${folderType}' and parentId = 'root' and owner = 'me' and trashed = false`, '--excludeContentSnippets'],
    ['drive', 'create_file', '--title=BellOx', '--parentId=root', `--contentMimeType=${folderType}`],
  ]);
  const hubRecord = join(belloxHome, 'google/hub.json');
  assert.ok(!existsSync(hubRecord), 'The Hub must start absent');
  // Bare setup again, now that the account is chosen: it keeps the folder,
  // copies the Hub and hands over both links. It exits 2: OldBlue needs the daemon.
  const secondSetup = await cli(['setup'], { code: 2 });
  for (const line of [
    'Account ready on http://127.0.0.1:3005',
    `Google account: ${owner}`,
    `BellOx Drive folder: ${folderLink} (kept)`,
    `BellOx Hub: ${hubLink} (copied from the template now)`,
    'OldBlue: not started; the BellOx daemon, which runs it, is not running',
    `Your BellOx Hub is ready: ${hubLink}`,
    `It is a Google Doc in the BellOx folder of your Google Drive (${folderLink}).`,
    '- Start the BellOx daemon: bellox daemon start.',
    'Once OldBlue runs on this machine, setup also gives you the comment watcher step and how to start your first Project.',
  ]) assert.ok(secondSetup.includes(line), `The second setup must print: ${line}`);
  // What remains comes first; the links follow, but without OldBlue running
  // here there is no watcher step and no request for a comment.
  assert.ok(secondSetup.indexOf('Next steps:') < secondSetup.indexOf('Your BellOx Hub is ready'));
  for (const text of ['bellox hub watch --json', 'comment on the Projects tab']) {
    assert.ok(!secondSetup.includes(text), `The second setup must not print: ${text}`);
  }
  assert.ok(!existsSync(join(belloxHome, 'daemon.state.json')), 'Setup without a terminal must not start the daemon');
  assert.deepEqual(readJson(hubRecord), { account: owner, id: hubId, filled: true });
  assert.equal(statSync(hubRecord).mode & 0o777, 0o600, 'The Hub record must be private');
  const setupCalls = googleCalls().slice(4);
  assert.deepEqual(setupCalls.slice(0, 2), [['people', 'get_user_profile'],
    ['drive', 'get_file_metadata', '--fileId=fixture-folder', '--excludeContentSnippets']]);
  const hubCalls = setupCalls.slice(2);
  assert.deepEqual(hubCalls.map(call => call.slice(0, 2)), [
    ['people', 'get_user_profile'], ['drive', 'search_files'], ['drive', 'create_file'],
    ['docs', 'read_doc'], ['people', 'get_user_profile'], ['docs', 'update_doc'],
    ['docs', 'read_doc'], ['docs', 'update_doc'],
  ]);
  assert.deepEqual(hubCalls[1], ['drive', 'search_files',
    "--query=parentId = 'fixture-folder' and title = 'BellOx Hub' and mimeType = 'application/vnd.google-apps.document' and trashed = false", '--excludeContentSnippets']);
  assert.deepEqual(hubCalls[2], ['drive', 'create_file', '--title=BellOx Hub', '--parentId=fixture-folder',
    `--textContent=${readFileSync(join(repository, 'hub/template/1-readme.md'), 'utf8')}`, '--contentMimeType=text/markdown']);
  for (const index of [3, 6]) assert.deepEqual(hubCalls[index], ['docs', 'read_doc', `--documentId=${hubId}`]);
  const updates = [5, 7].map(index => {
    assert.deepEqual(hubCalls[index].slice(0, 3), ['docs', 'update_doc', `--documentId=${hubId}`]);
    return hubCalls[index].slice(3).map(argument => {
      assert.ok(argument.startsWith('--requests='));
      return JSON.parse(argument.slice('--requests='.length));
    });
  });
  assert.deepEqual(updates[0], [
    { updateDocumentTabProperties: { tabProperties: { tabId: 't.0', title: 'README' }, fields: 'title' } },
    { addDocumentTab: { tabProperties: { title: 'Projects', index: 1 } } },
    { addDocumentTab: { tabProperties: { title: 'Global Rules', index: 2 } } },
    { deleteContentRange: { range: { startIndex: 1, endIndex: 10, tabId: 't.0' } } },
    { insertPerson: { personProperties: { email: owner, name: 'Owner' }, location: { index: 1, tabId: 't.0' } } },
  ]);
  const inserted = updates[1].filter(request => request.insertText).map(request => request.insertText);
  assert.deepEqual(inserted.map(request => request.location), [{ index: 1, tabId: 't.1' }, { index: 1, tabId: 't.2' }]);
  assert.match(inserted[0].text, /^Projects\nOne line per Project\./);
  assert.match(inserted[0].text, /Inbox\nNone\.\nMessage to post\nNone\.$/);
  assert.match(inserted[1].text, /^Global Rules\nEvery agent follows these rules\./);
  assert.match(inserted[1].text, /No secret goes into a Doc, a comment, a brief or a log\./);
  // A repeat keeps the Hub: hub ensure checks it and copies nothing.
  const callsBeforeKeep = googleCalls().length;
  assert.deepEqual(JSON.parse(await cli(['hub', 'ensure', '--json'])), {
    state: 'kept', id: hubId, account: owner, link: hubLink,
  });
  assert.deepEqual(googleCalls().slice(callsBeforeKeep), [['people', 'get_user_profile'],
    ['drive', 'get_file_metadata', `--fileId=${hubId}`, '--excludeContentSnippets']]);
  const callsBeforeShow = googleCalls();
  assert.deepEqual(JSON.parse(await cli(['hub', 'show', '--json'])), {
    id: hubId, account: owner, link: hubLink, filled: true,
  });
  assert.deepEqual(googleCalls(), callsBeforeShow, 'Hub show must use the saved record without contacting Google');

  const documentFile = join(paths.google, 'document.json');
  writeFileSync(documentFile, JSON.stringify({ ...hubComments.stdout.content, revisionId: '1' }));

  assert.deepEqual(JSON.parse(await cli(['access', 'list', '--json'])), {
    authors: ['Owner'], owner: 'Owner', source: 'readme', hub: { id: hubId, link: hubLink },
  });
  const readsBeforeWatch = googleCalls().length;
  assert.ok(!existsSync(join(belloxHome, 'pm')), 'No PM may be fabricated before its creation command exists');
  assert.doesNotMatch(humanRequest, /^[\w.-]+-agent:/, 'A simulated human must remain unmarked');
  const noManager = { sent: 0, posted: 0, pending: 0, ignored: [
    { commentId: 'thread-human', postId: 'post-human', reason: 'no-project-manager' },
    { commentId: 'thread-denied', postId: 'post-denied', reason: 'author-not-allowed' },
  ], errors: [] };
  // --once never installs a schedule. A second poll is a behavior assertion,
  // not a retry: the first command must succeed with the exact same refusal.
  for (let pass = 0; pass < 2; pass++) {
    assert.deepEqual(JSON.parse(await cli(['hub', 'watch', '--once', '--json'])), noManager);
  }
  const watched = googleCalls().slice(readsBeforeWatch);
  assert.ok(watched.some(call => call[0] === 'docs' && call[1] === 'read_doc'
    && call.includes('--commentsIncluded')), 'The installed watcher must read actual stand-in comments');
  assert.ok(watched.every(call => (call[0] === 'people' && call[1] === 'get_user_profile')
    || (call[0] === 'docs' && call[1] === 'read_doc')), 'Refused requests must not write to Google');
  const watchFolder = join(belloxHome, 'hub/watch');
  const journals = readdirSync(watchFolder).filter(name => name.endsWith('.json'));
  assert.equal(journals.length, 1, 'The real watcher must persist one Hub journal');
  const journal = readJson(join(watchFolder, journals[0]));
  assert.deepEqual(journal.requests, {}, 'Neither refused comment may queue a session request');
  assert.deepEqual(journal.places, { 'thread-human': unassignedTabId, 'thread-denied': unassignedTabId });
  assert.equal(statSync(watchFolder).mode & 0o777, 0o700);
  assert.equal(statSync(join(watchFolder, journals[0])).mode & 0o777, 0o600);
  assert.ok(!existsSync(join(belloxHome, 'pm')), 'Watching must not invent a PM');
  assert.ok(!existsSync(join(belloxHome, 'daemon.state.json')), 'Refused requests must not start a daemon');

  // Bare setup a third time, with a daemon whose PATH holds no coding agent, so
  // the missing-provider case stays deterministic beside the Codex stand-in
  // below. Setup keeps the folder and the Hub, only reads Google, reuses the
  // daemon, and OldBlue waits for a coding agent; nothing OldBlue-related is kept.
  const noProvider = join(root, 'no-provider');
  mkdirSync(noProvider);
  symlinkSync(process.execPath, join(noProvider, 'node'));
  const withoutProvider = { ...env, PATH: [join(paths.prefix, 'bin'), noProvider, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter) };
  await cli(['daemon', 'start'], { env: withoutProvider });
  const quietState = join(belloxHome, 'daemon.state.json');
  daemonPid = readJson(quietState).pid;
  const quietPid = daemonPid;
  assert.ok(validPid(quietPid) && alive(quietPid));
  await until('the daemon without a coding agent to register', async () => {
    assert.ok(alive(quietPid), 'Daemon exited before registration');
    const machineId = readJson(join(belloxHome, 'settings.json')).machineId;
    if (!machineId) return false;
    const machines = await fetch(`${settings.serverUrl}/v1/machines`, {
      headers: { Authorization: `Bearer ${access.token}` }, signal: globalThis.AbortSignal.any([cancellation.signal, globalThis.AbortSignal.timeout(5000)]),
    });
    assert.equal(machines.status, 200, 'Setup credentials must authorize the machine catalog');
    return (await machines.json()).some(machine => machine.id === machineId);
  });
  const callsBeforeThird = googleCalls().length;
  const thirdSetup = await cli(['setup'], { code: 2 });
  for (const line of [
    `BellOx Drive folder: ${folderLink} (kept)`,
    `BellOx Hub: ${hubLink} (kept as it is)`,
    'OldBlue: waiting for a coding agent on this machine',
    `Your BellOx Hub is ready: ${hubLink}`,
    '- Install a coding agent, such as Codex or Claude Code, and sign in to it.',
    'Once OldBlue runs on this machine, setup also gives you the comment watcher step and how to start your first Project.',
  ]) assert.ok(thirdSetup.includes(line), `The third setup must print: ${line}`);
  for (const text of ['bellox hub watch --json', 'comment on the Projects tab']) {
    assert.ok(!thirdSetup.includes(text), `The third setup must not print: ${text}`);
  }
  assert.deepEqual(googleCalls().slice(callsBeforeThird).map(call => call.slice(0, 2)), [
    ['people', 'get_user_profile'], ['drive', 'get_file_metadata'], ['people', 'get_user_profile'], ['drive', 'get_file_metadata'],
  ], 'A repeated setup only reads Google');
  assert.equal(readJson(quietState).pid, quietPid, 'Setup must reuse the running daemon');
  assert.deepEqual(JSON.parse(await cli(['automation', 'list', '--json'])).automations, [],
    'Setup must install no schedule: the handover leaves bellox hub watch --json to the user');
  await cli(['daemon', 'stop']);
  await until('the daemon without a coding agent to exit', () => !alive(quietPid));

  await cli(['daemon', 'start']);
  const stateFile = join(belloxHome, 'daemon.state.json');
  assert.ok(existsSync(stateFile), 'Successful daemon start must persist state');
  daemonPid = readJson(stateFile).pid;
  assert.ok(Number.isInteger(daemonPid) && daemonPid > 0 && alive(daemonPid));
  const machineId = readJson(join(belloxHome, 'settings.json')).machineId;
  assert.ok(machineId, 'Daemon must assign a machine ID');
  await until('the enrolled machine on the real server', async () => {
    assert.ok(alive(daemonPid), 'Daemon exited before registration');
    const machines = await fetch(`${settings.serverUrl}/v1/machines`, {
      headers: { Authorization: `Bearer ${access.token}` }, signal: globalThis.AbortSignal.any([cancellation.signal, globalThis.AbortSignal.timeout(5000)]),
    });
    assert.equal(machines.status, 200, 'Setup credentials must authorize the machine catalog');
    return (await machines.json()).some(machine => machine.id === machineId);
  });
  assert.match(await cli(['daemon', 'status']), /✓ Daemon is running/);
  const project = JSON.parse(await cli(['project', 'create', '--name', 'Project A', '--json'])).project;
  assert.equal(project.name, 'Project A');
  const created = JSON.parse(await cli(['pm', 'create', '--project', project.id,
    '--path', paths.project, '--provider', 'codex', '--json']));
  assert.equal(created.type, 'pm-created');
  assert.equal(created.created, true);
  const pm = created.projectManager;
  assert.equal(pm.id, project.id);
  assert.equal(pm.memoryRoleId, project.id);
  assert.equal(pm.projectName, project.name);
  assert.equal(pm.hubAccount, owner);
  assert.equal(pm.hubDocumentId, hubId);
  assert.deepEqual(JSON.parse(await cli(['pm', 'list', '--json'])).projectManagers, [pm]);
  const providerCalls = () => existsSync(join(paths.provider, 'calls.jsonl'))
    ? readFileSync(join(paths.provider, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  assert.equal(providerCalls().filter(call => call.method === 'turn/start').length, 0,
    'PM creation must not send any task');
  const l1Relative = `commanders/${project.id}/agentcontext/memory/0-observations.jsonl`;
  const l1 = join(belloxHome, l1Relative);
  const memoryBefore = readFileSync(l1, 'utf8');
  const liveDocument = readJson(documentFile);
  const pmTab = liveDocument.tabs.find(tab => tab.tabProperties.tabId === pm.hubTabId);
  assert.ok(pmTab, 'The real PM command must create its Hub tab');
  delete liveDocument.tabs.find(tab => tab.tabProperties.tabId === unassignedTabId).documentTab.commentAnchors;
  pmTab.documentTab.commentAnchors = { 'anchor-human': {}, 'anchor-denied': {} };
  writeFileSync(documentFile, JSON.stringify(liveDocument));
  const firstPoll = JSON.parse(await cli(['hub', 'watch', '--once', '--json']));
  assert.deepEqual(firstPoll.errors, []);
  assert.equal(firstPoll.sent, 1);
  assert.equal(firstPoll.posted + firstPoll.pending, 1);
  assert.ok(firstPoll.ignored.some(item => item.postId === 'post-denied' && item.reason === 'author-not-allowed'));
  // Read readiness, not a second send. A pending outbox is completed by the
  // next explicit poll only after the real session exposes its assistant turn.
  const inspected = await until('the real PM session answer', async () => {
    assert.deepEqual(providerCalls().filter(call => call.method === 'context/rejected'), [],
      'Codex must accept the actually delivered PM context');
    const receipt = JSON.parse(await cli(['session', 'inspect', pm.sessionId, '--limit', '100', '--json']));
    assert.equal(receipt.session.id, pm.sessionId);
    assert.equal(receipt.session.projectId, project.id);
    assert.equal(receipt.session.metadata.commanderId, project.id);
    assert.equal(receipt.session.metadata.commanderName, 'Project A PM');
    assert.equal(receipt.session.metadata.path, paths.project);
    return JSON.stringify(receipt.messages).includes('2 + 3 = 5.') && receipt;
  }, 60_000);
  const userMessages = inspected.messages.filter(message => message.content?.role === 'user');
  assert.equal(userMessages.length, 1, 'The intended PM session must receive exactly one user task');
  const decodedRequest = userMessages[0].content.content.text;
  assert.equal(typeof decodedRequest, 'string');
  assert.equal(decodedRequest.split('\n\nComment:\n')[1]?.split('\n\n<happyherd-system>')[0], humanRequest,
    'The decoded user message must preserve the entire unmarked human comment and its interior quote');
  const requests = Object.values(readJson(join(watchFolder, journals[0])).requests);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].sessionId, pm.sessionId);
  assert.equal(requests[0].pmId, project.id);
  assert.equal(requests[0].messageId, userMessages[0].localId);
  assert.equal(requests[0].seq, userMessages[0].seq);
  const contexts = providerCalls().filter(call => call.method === 'context/accepted');
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].roleId, project.id);
  assert.equal(contexts[0].workspace, paths.project);
  assert.equal(contexts[0].contextPath, join(belloxHome, 'commanders', project.id, 'agentcontext'));
  assert.equal(providerCalls().find(call => call.method === 'turn/start').threadId, contexts[0].threadId);
  if (firstPoll.pending) {
    const completed = JSON.parse(await cli(['hub', 'watch', '--once', '--json']));
    assert.deepEqual(completed.errors, []);
    assert.equal(completed.sent, 0);
    assert.equal(completed.posted, 1);
    assert.equal(completed.pending, 0);
  }
  const replies = () => readJson(documentFile).comments.find(thread => thread.commentId === 'thread-human').replies;
  assert.equal(replies().length, 1);
  assert.equal(replies()[0].author.me, true, 'Follow-up reads must identify the posting account');
  assert.match(replies()[0].content, /^Project-A-PM-agent: 2 \+ 3 = 5\.\n\n\[bellox-hub:[a-f0-9]{32}:1\]$/,
    'The actual PM answer must have one canonical leading marker');
  const repeat = JSON.parse(await cli(['hub', 'watch', '--once', '--json']));
  assert.deepEqual({ sent: repeat.sent, posted: repeat.posted, pending: repeat.pending, errors: repeat.errors },
    { sent: 0, posted: 0, pending: 0, errors: [] });
  assert.ok(repeat.ignored.some(item => item.postId === 'fixture-posted-answer' && item.reason === 'agent-reply'));
  assert.ok(repeat.ignored.some(item => item.postId === 'post-denied' && item.reason === 'author-not-allowed'));
  assert.equal(replies().length, 1);
  assert.equal(providerCalls().filter(call => call.method === 'turn/start').length, 1,
    'Neither denied authors nor the PM reply nor repeat polls may send another task');
  assert.equal(readJson(documentFile).comments.find(thread => thread.commentId === 'thread-denied').replies.length, 0);
  assert.equal(readFileSync(l1, 'utf8'), memoryBefore, 'Watching does not substitute for scheduled observation');
  const transcriptFile = join(paths.home, '.codex/sessions', `${contexts[0].threadId}.jsonl`);
  const transcript = readFileSync(transcriptFile, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  const recordedTurns = transcript.filter(record => record.type === 'response_item' && record.payload.role === 'assistant');
  assert.equal(recordedTurns.length, 1, 'Observation must use the single recorded assistant turn');
  const turnTimestamp = recordedTurns[0].timestamp;
  assert.equal(typeof turnTimestamp, 'string');
  // Observe the turn's Eastern date even if the observer starts after midnight.
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(turnTimestamp));
  await cli(['memory', 'observe', day]);
  const memoryAfter = readFileSync(l1, 'utf8');
  assert.notEqual(memoryAfter, memoryBefore);
  const observation = memoryAfter.trim().split('\n').map(JSON.parse).at(-1);
  assert.equal(observation.source, `session-observer:codex:${day}`);
  assert.equal(observation.text, 'Answered the authorized arithmetic request: 2 + 3 = 5.');
  assert.equal(providerCalls().filter(call => call.method === 'observer/complete').length, 1);
  const appends = providerCalls().filter(call => call.method === 'observer/append');
  assert.equal(appends.length, 1);
  assert.equal(appends[0].roleId, project.id);
  assert.equal(appends[0].roleFile, join(belloxHome, 'commanders', project.id, 'COMMANDER.md'));
  assert.equal(appends[0].native, transcriptFile);
  assert.equal(appends[0].output, l1);
  writeFileSync(join(paths.google, 'upload-outage'), 'Deliberate offline upload outage\n');
  const backup = JSON.parse(await cli(['backup', 'now', '--json']));
  assert.equal(backup.queued, true);
  assert.equal(backup.uploaded, false);
  const queued = readJson(join(belloxHome, 'backup/queue', `${backup.snapshotId}.json`));
  assert.equal(queued.account, owner);
  const snapshot = JSON.parse(gunzipSync(Buffer.from(queued.archive, 'base64')).toString('utf8'));
  const memoryIndex = snapshot.manifest.files.findIndex(file => file.path === l1Relative);
  assert.ok(memoryIndex >= 0, 'The durable backup must include the changed role memory');
  assert.equal(Buffer.from(snapshot.contents[memoryIndex], 'base64').toString('utf8'), memoryAfter);
  assert.ok(JSON.parse(await cli(['backup', 'status', '--json'])).pending >= 1);
  await cli(['pm', 'remove', project.id, '--json']);
  await cli(['daemon', 'stop']);
  await until('daemon exit', () => !alive(daemonPid));
  await stopSetup(setup);
  await portIsFree();
  guardsClean();
  assert.deepEqual(readdirSync(paths.home).sort(), process.platform === 'darwin' ? ['.bellox', '.codex', 'Library'] : ['.bellox', '.codex']);
  assert.deepEqual(readdirSync(paths.work), [], 'CLI must not write into the working directory');
} catch (error) {
  failure = error;
  // These logs belong only to the disposable fixture. Preserve bounded,
  // redacted diagnostics before cleanup so a failed stage remains reviewable.
  const logs = join(belloxHome, 'logs');
  if (existsSync(logs)) for (const name of readdirSync(logs).filter(name => name.endsWith('.log')).sort().slice(-3)) {
    console.error(`[e2e] Fixture log ${name}:\n${diagnostics(readFileSync(join(logs, name), 'utf8'))}`);
  }
  const providerLog = join(paths.provider, 'calls.jsonl');
  if (existsSync(providerLog)) console.error(`[e2e] Provider fixture calls:\n${diagnostics(readFileSync(providerLog, 'utf8'))}`);
} finally {
  clearTimeout(journeyDeadline);
}
const cleanupErrors = await cleanup();
// Daemon stop intentionally leaves provider sessions alive. Close all owned
// fixture processes first, then require the same zero-process postcondition.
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
console.log(`[e2e] Passed in ${((performance.now() - startedAt) / 1000).toFixed(1)}s: packed install → setup/bundled server/account, naming the Google account it may not choose → Drive ensure → setup again: Hub copy and handover links, OldBlue needing the daemon → Hub kept/show → access list → watch refusal → daemon without a coding agent: setup a third time keeps Drive and Hub, only reads Google, OldBlue waits → daemon with the Codex stand-in → project/PM create → unmarked human comment with interior agent quote → one intended-PM answer and same-thread canonical reply → denied author/repeat-poll refusal → explicit memory observe CLI → explicit backup CLI/durable memory snapshot → cleanup; all children stopped.`);
