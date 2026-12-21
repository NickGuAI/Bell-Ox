import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyBuiltCheckout } from './clean-install-copy.mjs';

const nativeArtifacts = [
  'native/command.js', 'native/setup.js', 'native/workerCommand.js',
  'native/sessions.js', 'native/store.js', 'native/codex.js', 'native/claude.js',
  'native/provider.js', 'native/roleCommandsRouter.js', 'native/roleCommands.js',
  'native/watch.js', 'native/delivery.js', 'native/happyherdWorker.js',
  'native/coworkPlugin.js', 'artifacts/record.js',
];
const serverDependencies = new Set([
  'happyherd-server', 'happyherd-server-self-host', 'prisma', '@prisma/client',
  '@prisma/engines', '@electric-sql/pglite', 'pglite-prisma-adapter', 'ioredis', 'elevenlabs',
]);

// Inspect the installed package, including nested npm dependencies. A hoisted
// development dependency must never satisfy the installed native CLI contract.
export function assertNativePackage(installed) {
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'bellox');
  assert.equal(manifest.bin?.bellox, './bin/bellox.mjs');
  for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
    assert.ok(!serverDependencies.has(dependency), `Declared server dependency: ${dependency}`);
  }
  assert.ok(!existsSync(join(installed, 'vendor/server')), 'The default package must not bundle a server');
  for (const file of ['bin/bellox.mjs', 'dist/index.mjs', ...nativeArtifacts.map(file => `dist/${file}`)]) {
    assert.ok(existsSync(join(installed, file)), `Missing installed native CLI file: ${file}`);
  }
  function dependencies(directory) {
    if (!existsSync(directory)) return;
    assert.ok(!existsSync(join(directory, '.prisma')), 'Installed package contains a generated Prisma client');
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const location = join(directory, entry.name);
      if (entry.name.startsWith('@')) {
        dependencies(location);
        continue;
      }
      const file = join(location, 'package.json');
      if (!existsSync(file)) continue;
      const dependency = JSON.parse(readFileSync(file, 'utf8'));
      assert.ok(!serverDependencies.has(dependency.name), `Installed server dependency: ${dependency.name}`);
      dependencies(join(location, 'node_modules'));
    }
  }
  dependencies(join(installed, 'node_modules'));
  return manifest;
}

// Run only when verification is authorized: npm run test:clean-install.
// All npm lifecycle scripts remain enabled, including in the global install.
async function main() {
  const repository = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, 'Run through npm run test:clean-install');
  const windows = process.platform === 'win32';
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bellox-clean-install-')));
  const paths = Object.fromEntries(['home', 'prefix', 'cache', 'tmp', 'work', 'artifacts', 'config', 'node-bin', 'checkout']
    .map((name) => [name, join(root, name)]));
  for (const path of Object.values(paths)) mkdirSync(path);
  // The source workspace still builds the optional service. Its Prisma macOS
  // tooling ignores XDG_CONFIG_HOME. Redirect its Library tree
  // outside the fixture home before taking the baseline, without allowing writes
  // to the home itself. This is tool configuration, not BellOx application state.
  if (process.platform === 'darwin') {
    const library = join(paths.config, 'Library');
    mkdirSync(library);
    symlinkSync(library, join(paths.home, 'Library'));
  }
  const belloxHome = join(paths.home, '.bellox');
  function homeContents() {
    const entries = [];
    function visit(directory) {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        entries.push([relative(paths.home, path), entry.isSymbolicLink() ? readlinkSync(path) : entry.isDirectory() ? 'directory' : readFileSync(path).toString('base64')]);
        if (entry.isDirectory() && !entry.isSymbolicLink()) visit(path);
      }
    }
    visit(paths.home);
    return entries.sort(([a], [b]) => a.localeCompare(b));
  }
  const homeBefore = homeContents();
  const guard = fileURLToPath(new URL('clean-install-guard.cjs', import.meta.url));
  const guardLog = join(root, 'writes.log');
  writeFileSync(guardLog, '');
  const userConfig = join(paths.config, 'npmrc');
  const globalConfig = join(paths.config, 'global-npmrc');
  writeFileSync(userConfig, '');
  writeFileSync(globalConfig, '');
  // Keep provider discovery pointed at a fixture, never a contributor's
  // installed provider, while testing BellOx's own CLI surface.
  const providerHelp = join(paths.config, 'provider-help.cjs');
  writeFileSync(providerHelp, "if (process.argv.length !== 3 || process.argv[2] !== '--help') process.exit(97); console.log('Offline provider help fixture');\n");

  function within(path, parent) {
    const suffix = relative(parent, path);
    return suffix === '' || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${windows ? '\\' : '/'}`));
  }

  // npm run prepends repository node_modules bins. None may reach the installed CLI.
  const systemPath = (process.env.Path ?? process.env.PATH ?? '').split(delimiter)
    .filter(Boolean).filter((entry) => {
      const path = resolve(entry);
      return !within(path, repository) && (!existsSync(path) || !within(realpathSync(path), repository));
    }).join(delimiter);
  const inherited = ['SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'windir', 'LANG', 'SHELL'];
  const env = Object.fromEntries(inherited.filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]));
  Object.assign(env, {
    PATH: systemPath,
    HOME: paths.home,
    USERPROFILE: paths.home,
    APPDATA: join(paths.cache, 'roaming'),
    LOCALAPPDATA: join(paths.cache, 'local'),
    XDG_CACHE_HOME: paths.cache,
    XDG_CONFIG_HOME: paths.config,
    TEMP: paths.tmp,
    TMP: paths.tmp,
    TMPDIR: paths.tmp,
    npm_config_cache: paths.cache,
    npm_config_userconfig: userConfig,
    npm_config_globalconfig: globalConfig,
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    CHECKPOINT_DISABLE: '1',
    NODE_OPTIONS: `--require ${JSON.stringify(guard)}`,
    BELLOX_WRITE_ROOTS: JSON.stringify([repository, ...Object.entries(paths).filter(([key]) => key !== 'home').map(([, path]) => path)]),
    BELLOX_WRITE_LOG: guardLog,
  });

  function run(label, command, args, options = {}) {
    console.log(`[clean-install] ${label}`);
    const result = spawnSync(command, args, {
      cwd: repository, env, encoding: 'utf8', timeout: 10 * 60_000,
      maxBuffer: 32 * 1024 * 1024, ...options,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${label}: exit ${result.status}\n${result.stdout}\n${result.stderr}`);
    assert.equal(readFileSync(guardLog, 'utf8'), '', `${label}: unexpected filesystem writes`);
    return result.stdout;
  }

  async function installWithoutEngines(tarball) {
    const requests = join(paths.config, 'engine-requests.log');
    writeFileSync(requests, '');
    const mirror = fork(fileURLToPath(new URL('fixtures/blocked-prisma-mirror.cjs', import.meta.url)), [requests], {
      env, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const exited = once(mirror, 'exit');
    try {
      const [{ url }] = await once(mirror, 'message', { signal: globalThis.AbortSignal.timeout(10_000) });
      // Workspace installation populated its cache. This install must start with
      // no cached engine; Windows also uses the new global prefix's own cache.
      const engineCache = join(paths.cache, 'blocked-engines');
      mkdirSync(engineCache);
      console.log('[clean-install] Install with engine downloads blocked and no cached engine');
      // Keep lifecycle scripts enabled and visible. The default package must
      // install on a clean prefix without needing this unavailable engine mirror.
      const result = spawnSync(process.execPath, [npmCli, 'install', '--global', '--foreground-scripts', '--prefix', paths.prefix, tarball], {
        cwd: paths.work, env: { ...env, XDG_CACHE_HOME: engineCache, PRISMA_ENGINES_MIRROR: url },
        encoding: 'utf8', timeout: 10 * 60_000, maxBuffer: 32 * 1024 * 1024,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, `Native installation must succeed without engine downloads\n${result.stdout}\n${result.stderr}`);
      assert.equal(readFileSync(requests, 'utf8'), '', 'The native package must never request a Prisma engine');
      assert.equal(readFileSync(guardLog, 'utf8'), '', 'engine-free install: unexpected filesystem writes');
      untouched('engine-free npm install -g');
      console.log('[clean-install] Native installation succeeded with zero engine download requests');
      return engineCache;
    } finally {
      mirror.kill();
      await exited;
    }
  }

  function untouched(label) {
    assert.deepEqual(homeContents(), homeBefore, `${label}: installation changed the user's home`);
    console.log(`[clean-install] ${label}: home untouched`);
  }

  try {
    run('npm ci (source checkout)', process.execPath, [npmCli, 'ci']);
    untouched('npm ci (source checkout)');
    run('Build all workspaces', process.execPath, [npmCli, 'run', 'build']);
    untouched('Build');
    // Keep native dist output to exercise installed discovery, but install into new
    // dependency paths so no earlier build can retain a Windows DLL handle there.
    copyBuiltCheckout(repository, paths.checkout);
    for (const artifact of ['packages/bellox/dist/index.mjs',
      ...nativeArtifacts.map(file => `packages/bellox/dist/${file}`),
      'packages/happyherd-server-self-host/prisma/schema.prisma']) {
      assert.ok(existsSync(join(paths.checkout, artifact)), `built checkout must retain ${artifact}`);
    }
    assert.ok(!existsSync(join(paths.checkout, 'node_modules')), 'built copy must start without dependencies');
    // A built checkout has three workspace generators sharing the hoisted Prisma
    // engine. Foreground scripts serialize them; no download/rename retry is used.
    run('npm ci (built checkout)', process.execPath, [npmCli, 'ci', '--foreground-scripts'], { cwd: paths.checkout });
    untouched('npm ci (built checkout)');
    const pack = JSON.parse(run('Pack bellox', process.execPath, [npmCli, 'pack', '--workspace', 'bellox',
      '--json', '--foreground-scripts=false', '--pack-destination', paths.artifacts]));
    assert.equal(pack.length, 1);
    const tarball = join(paths.artifacts, pack[0].filename);
    env.XDG_CACHE_HOME = await installWithoutEngines(tarball);
    const installed = windows ? join(paths.prefix, 'node_modules', 'bellox') : join(paths.prefix, 'lib', 'node_modules', 'bellox');
    assertNativePackage(installed);
    run('Reinstall tarball globally with foreground lifecycle scripts', process.execPath, [npmCli, 'install',
      '--global', '--foreground-scripts', '--prefix', paths.prefix, tarball], { cwd: paths.work });
    untouched('npm install -g');
    const manifest = assertNativePackage(installed);

    const bin = windows ? paths.prefix : join(paths.prefix, 'bin');
    // This directory contains only Node, so adjacent global development CLIs
    // cannot accidentally supply the command being tested.
    let nativePath;
    if (windows) {
      // Copying avoids Windows symlink privileges and adjacent development CLIs.
      copyFileSync(process.execPath, join(paths['node-bin'], 'node.exe'));
      const systemRoot = env.SystemRoot ?? env.SYSTEMROOT;
      assert.ok(systemRoot, 'Windows needs SystemRoot');
      nativePath = [join(systemRoot, 'System32'), systemRoot, join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0')];
    } else {
      symlinkSync(process.execPath, join(paths['node-bin'], 'node'));
      nativePath = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
    }
    env.PATH = [bin, paths['node-bin'], ...nativePath].join(delimiter);
    for (const entry of env.PATH.split(delimiter)) assert.ok(!within(resolve(entry), repository), 'repository on CLI PATH');
    const commandEnv = { ...env, BELLOX_WRITE_ROOTS: JSON.stringify([belloxHome]), HAPPYHERD_CLAUDE_PATH: providerHelp };
    const command = (args) => windows
      ? run(`bellox ${args.join(' ')}`, process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `bellox ${args.join(' ')}`], {
        cwd: paths.work, env: commandEnv, windowsVerbatimArguments: true, timeout: 120_000,
      })
      : run(`bellox ${args.join(' ')}`, 'bellox', args, { cwd: paths.work, env: commandEnv, timeout: 120_000 });
    const executable = windows ? join(bin, 'bellox.cmd') : join(bin, 'bellox');
    assert.ok(existsSync(executable), 'global install must create the bellox shim');
    const { version } = JSON.parse(readFileSync(join(repository, 'packages/bellox/package.json'), 'utf8'));
    assert.equal(manifest.version, version, 'installed version must match the packed source');
    assert.equal(command(['--version']).trim(), `bellox version: ${version}`);
    untouched('--version');
    // Exercise default native routes through the global shim, before doctor
    // seeds guides. Help must not authenticate, launch a provider,
    // schedule work, create a Hub or initialize either application's home.
    for (const [args, expected] of [
      [['setup', '--help'], /No BellOx account, bundled server, daemon or second terminal/],
      [['setup', '--independent', '--help'], /BellOx native sessions/],
      [['pm', 'send', '--help'], /bellox pm send/],
      [['worker', '--help'], /bellox worker/],
      [['hub', 'watch', '--help'], /bellox hub watch/],
      [['oldblue', '--help'], /BellOx saved native roles/],
      [['pm', '--help'], /BellOx saved native roles/],
    ]) {
      assert.match(command(args), expected);
      untouched(args.join(' '));
    }
    const managers = JSON.parse(command(['pm', 'list', '--json']));
    assert.equal(managers.mode, 'native');
    assert.equal(managers.type, 'pm-list');
    assert.deepEqual(managers.projectManagers, []);
    untouched('pm list');
    const help = command(['--help']);
    for (const text of ['Default journey:',
      'setup -> Google sign-in -> Drive folder + Hub -> OldBlue -> scheduled Hub checks',
      'bellox setup', 'bellox oldblue status', 'bellox pm list', 'bellox pm send',
      'bellox hub watch', 'bellox worker', 'bellox cowork serve',
      'bellox setup google-workspace|github|ticktick']) {
      assert.ok(help.includes(text), `Default help must describe ${text}`);
    }
    assert.match(help, /No BellOx\s+account, bundled server, daemon or second terminal is required\./);
    for (const retired of ['Earlier service-backed commands', '--legacy', '--server',
      '--recovery-file', '--link-account', 'bellox server', 'bellox daemon', '3005',
      'Start the bundled server and create an account', 'Claude Code options (from claude --help)']) {
      assert.ok(!help.includes(retired), `Default help must not advertise ${retired}`);
    }
    untouched('--help');
    // Doctor still owns diagnostic initialization; default help must not seed it.
    const doctor = command(['doctor']);
    assert.match(doctor, /BellOx Home: .*\.bellox/);
    assert.ok(doctor.includes(belloxHome), 'doctor must report the isolated BellOx home');
    assert.match(doctor, /Not authenticated \(no credentials\)/);
    assert.match(doctor, /Daemon is not running/);
    assert.deepEqual(readdirSync(paths.home).sort(), [...homeBefore.map(([name]) => name), '.bellox'].sort(), 'CLI wrote outside its own home');
    for (const file of ['AGENTS.md', 'agentcontext/README.md', 'agentcontext/bellox-cli.md']) {
      assert.ok(existsSync(join(belloxHome, file)), `doctor must seed ${file}`);
    }
    assert.ok(!existsSync(join(belloxHome, 'access.key')), 'account-free commands must not sign in');
    assert.ok(!existsSync(join(belloxHome, 'daemon.state.json')), 'diagnostics must not start a daemon');
    assert.deepEqual(readdirSync(paths.work), [], 'CLI wrote into the working directory');
    // Uninstall removes code, never the user's guides or saved records. Use only
    // fixture data; these paths must survive byte-for-byte, even when unfamiliar.
    mkdirSync(join(belloxHome, 'native'), { recursive: true });
    writeFileSync(join(belloxHome, 'native', 'preserved.txt'), 'Keep saved native user data.\n');
    const homeBeforeUninstall = homeContents();
    run('Uninstall bellox', process.execPath, [npmCli, 'uninstall', '--global', '--prefix', paths.prefix, 'bellox'], { cwd: paths.work });
    assert.ok(!existsSync(executable), 'uninstall must remove the command shim');
    assert.ok(!existsSync(installed), 'uninstall must remove the package');
    assert.deepEqual(homeContents(), homeBeforeUninstall, 'uninstall must preserve user data');
    console.log('[clean-install] Passed: installs leave home untouched; installed CLI writes only to its own home; uninstall removes package and shim.');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

// Importing the contract in unit tests must never run an installation.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
