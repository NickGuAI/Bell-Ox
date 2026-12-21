import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseArtifacts } from './release.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run this check through npm run pack:check');
assert.equal(process.argv.length, 2, 'Use the bellox workspace pack:check for --keep or --tarball.');
const { workspaces } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const publicWorkspace = 'packages/bellox';
assert.ok(workspaces.includes(publicWorkspace));
const internal = workspaces.filter(workspace => workspace !== publicWorkspace);
const { version } = JSON.parse(readFileSync(join(root, publicWorkspace, 'package.json'), 'utf8'));
// A skipped prepack or postinstall would invalidate the installed checks.
for (const [key, value] of Object.entries(process.env)) {
  if (key.toLowerCase() === 'npm_config_ignore_scripts') {
    assert.ok(!/^(?:true|1)$/i.test(value), 'Root pack:check requires npm lifecycle scripts.');
  }
}
// Standalone checks still accept an explicit archive and can keep diagnostic files.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !['bellox_tarball', 'bellox_keep_test_dir'].includes(key.toLowerCase())));
const artifacts = resolve(mkdtempSync(join(tmpdir(), 'bellox-pack-check-')));

function run(args, environment = env) {
  const result = spawnSync(process.execPath, [npmCli, ...args], { cwd: root, env: environment, stdio: 'inherit' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `npm ${args.join(' ')} failed (exit ${result.status}, signal ${result.signal})`);
}

try {
  if (internal.length) run(['run', 'pack:check', ...internal.flatMap(workspace => ['--workspace', workspace])]);
  // Keep the existing no-lifecycle install/version check and its checksum receipt.
  run(['run', 'pack:check', '--workspace', 'bellox', '--', '--keep', artifacts]);
  const pack = JSON.parse(readFileSync(join(artifacts, 'pack.json'), 'utf8'));
  const { tarball } = releaseArtifacts(pack, version, artifacts);
  const checksum = readFileSync(join(artifacts, 'SHA256SUMS'), 'utf8');
  // The independent home check still installs with lifecycle scripts in its own prefix.
  run(['run', 'test:packed', '--workspace', 'bellox'], { ...env, BELLOX_TARBALL: join(artifacts, tarball) });
  assert.equal(readFileSync(join(artifacts, 'SHA256SUMS'), 'utf8'), checksum, 'The checked checksum changed.');
  releaseArtifacts(pack, version, artifacts);
} finally {
  rmSync(artifacts, { recursive: true, force: true });
}
