#!/usr/bin/env bash
# Verify each sliced package and its support files against the pushed import.
# Upstream mappings and initially excluded fixtures remain in the manifest.
set -euo pipefail
cd "$(dirname "$0")/.."
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const manifest = JSON.parse(readFileSync('scripts/upstream-import.json', 'utf8'));
const { repository, commit, packages, supportPaths, changedPaths = [] } = manifest.runtimeImport;
// Files changed or added on purpose after the copy, each with its reason in the manifest.
const changed = new Set(changedPaths.map(({ path }) => path));
const git = args => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 << 20 });
try { git(['cat-file', '-e', `${commit}^{commit}`]); }
catch { git(['fetch', '--no-tags', repository, commit]); }
const paths = [...packages, ...supportPaths];
const expected = git(['ls-tree', '-r', '-z', commit, '--', ...paths]).split('\0').filter(Boolean);
const actual = git(['ls-files', '-s', '-z', '--', ...paths]).split('\0').filter(Boolean);
const entries = new Map(actual.map(line => {
  const [meta, path] = line.split('\t');
  const [mode, blob, stage] = meta.split(' ');
  assert.equal(stage, '0', `Unmerged path: ${path}`);
  return [path, `${mode} blob ${blob}`];
}));
for (const line of expected) {
  const [meta, path] = line.split('\t');
  if (changed.has(path)) {
    assert.ok(entries.has(path), `Changed file is missing: ${path}`);
    continue;
  }
  assert.equal(entries.get(path), meta, `Imported blob or mode differs: ${path}`);
  assert.equal(git(['hash-object', '--', path]).trim(), meta.split(' ')[2], `Working file differs: ${path}`);
}
const imported = new Set(expected.map(line => line.split('\t')[1]));
// A file the import does not have must be listed as changed (added) on purpose.
for (const path of entries.keys()) assert.ok(imported.has(path) || changed.has(path), `File is neither imported nor listed as changed: ${path}`);
for (const path of changed) assert.ok(entries.has(path), `Listed changed file does not exist: ${path}`);
console.log(`Verified ${[...imported].filter(path => !changed.has(path)).length} files unchanged from ${repository} at ${commit}.`);
if (changed.size) console.log(`${changed.size} files are changed or added on purpose; the manifest gives each reason.`);
console.log(`Original upstream: ${manifest.repository} at ${manifest.commit}.`);
NODE
