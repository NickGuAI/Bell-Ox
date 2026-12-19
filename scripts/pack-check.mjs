import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

// Run from a workspace through npm: npm run pack:check [-- --keep <dir> | -- --tarball <file>]
//   (no option)       pack into a temporary directory, check that tarball, then delete it
//   --keep <dir>      pack once into an empty <dir>, check that tarball and keep it, with
//                     pack.json and a SHA256SUMS line computed from the checked bytes
//   --tarball <file>  check an existing tarball without packing
// The check installs the tarball into a clean global prefix and runs the installed
// bellox. The install resolves the package's runtime dependencies from the registry.

// npm supplies its JS entry point to workspace scripts on every supported OS.
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run this check through npm run pack:check');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${command} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

const { values: options } = parseArgs({
  options: { keep: { type: 'string' }, tarball: { type: 'string' } },
});
assert.ok(!(options.keep && options.tarball), 'Use --keep or --tarball, not both.');

const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'bellox-pack-'));

try {
  let pack;
  let tarball;
  if (options.tarball) {
    tarball = resolve(options.tarball);
  } else {
    const destination = options.keep ? resolve(options.keep) : temp;
    mkdirSync(destination, { recursive: true });
    assert.deepEqual(readdirSync(destination), [], `${destination} must be empty before packing.`);
    // Background scripts keep prepack output out of the JSON result.
    pack = JSON.parse(run(process.execPath, [
      npmCli, 'pack', '--json', '--foreground-scripts=false', '--pack-destination', destination,
    ]));
    assert.equal(pack.length, 1, 'Expected exactly one packed package.');
    tarball = join(destination, pack[0].filename);
  }
  const checksum = sha256(tarball);

  const prefix = join(temp, 'prefix');
  run(process.execPath, [
    npmCli, 'install', '--global', '--prefix', prefix,
    '--ignore-scripts', '--no-audit', '--no-fund', tarball,
  ], { cwd: temp });

  const executable = process.platform === 'win32'
    ? join(prefix, 'bellox.cmd')
    : join(prefix, 'bin', 'bellox');
  const output = process.platform === 'win32'
    ? run(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${executable}" --version"`], {
      cwd: temp,
      windowsVerbatimArguments: true,
    })
    : run(executable, ['--version'], { cwd: temp });

  // The command line tool prints "bellox version: X"; a bare version also passes.
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(output.trim(), new RegExp(`^(?:bellox version: )?${escaped}$`));
  assert.equal(sha256(tarball), checksum, 'The tarball changed while it was being checked.');
  if (options.keep) {
    writeFileSync(join(dirname(tarball), 'pack.json'), `${JSON.stringify(pack, null, 2)}\n`);
    writeFileSync(join(dirname(tarball), 'SHA256SUMS'), `${checksum}  ${basename(tarball)}\n`);
  }
  console.log(`Installed ${name}@${version} from ${basename(tarball)} (SHA-256 ${checksum}) into a clean prefix; bellox --version passed.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
