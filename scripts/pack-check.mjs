import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// npm supplies its JS entry point to workspace scripts on every supported OS.
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run this check through npm run pack:check');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${command} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'bellox-pack-'));

try {
  const packOutput = run(process.execPath, [npmCli, 'pack', '--json', '--pack-destination', temp]);
  const [{ filename }] = JSON.parse(packOutput);
  const prefix = join(temp, 'prefix');
  run(process.execPath, [
    npmCli, 'install', '--global', '--prefix', prefix,
    '--ignore-scripts', '--no-audit', '--no-fund', '--offline', join(temp, filename),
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

  assert.equal(output.trim(), version);
  console.log(`Installed ${name}@${version} from its tarball into a clean prefix; bellox --version passed.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
