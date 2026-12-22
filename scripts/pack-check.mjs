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
// oxbell. The install resolves the package's runtime dependencies from the registry.

// npm supplies its JS entry point to workspace scripts on every supported OS.
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run this check through npm run pack:check');

function run(phase, command, args, options = {}) {
  console.log(`[pack-check] ${phase}`);
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.error) {
    const reason = result.error.code === 'ETIMEDOUT'
      ? `timed out after ${options.timeout / 1000} seconds`
      : result.error.message;
    throw new Error(`${phase} failed: ${reason}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`, { cause: result.error });
  }
  assert.equal(result.status, 0, `${phase} failed (exit ${result.status}, signal ${result.signal}):\n${result.stdout}\n${result.stderr}`);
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
const temp = mkdtempSync(join(tmpdir(), 'oxbell-pack-'));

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
    pack = JSON.parse(run('Packing tarball', process.execPath, [
      npmCli, 'pack', '--json', '--foreground-scripts=false', '--pack-destination', destination,
    ], { timeout: 5 * 60_000 }));
    assert.equal(pack.length, 1, 'Expected exactly one packed package.');
    tarball = join(destination, pack[0].filename);
  }
  const checksum = sha256(tarball);

  const prefix = join(temp, 'prefix');
  run('Installing tarball into a clean prefix', process.execPath, [
    npmCli, 'install', '--global', '--prefix', prefix,
    '--ignore-scripts', '--no-audit', '--no-fund', '--timing', tarball,
  ], { cwd: temp, timeout: 5 * 60_000 });

  const executable = process.platform === 'win32'
    ? join(prefix, 'oxbell.cmd')
    : join(prefix, 'bin', 'oxbell');
  const output = process.platform === 'win32'
    ? run('Checking installed version', process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${executable}" --version"`], {
      cwd: temp,
      windowsVerbatimArguments: true,
      timeout: 30_000,
    })
    : run('Checking installed version', executable, ['--version'], { cwd: temp, timeout: 30_000 });

  // The command line tool prints "oxbell version: X"; a bare version also passes.
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(output.trim(), new RegExp(`^(?:oxbell version: )?${escaped}$`));
  assert.equal(sha256(tarball), checksum, 'The tarball changed while it was being checked.');
  if (options.keep) {
    writeFileSync(join(dirname(tarball), 'pack.json'), `${JSON.stringify(pack, null, 2)}\n`);
    writeFileSync(join(dirname(tarball), 'SHA256SUMS'), `${checksum}  ${basename(tarball)}\n`);
  }
  console.log(`Installed ${name}@${version} from ${basename(tarball)} (SHA-256 ${checksum}) into a clean prefix; oxbell --version passed.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
