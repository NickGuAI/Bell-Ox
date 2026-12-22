#!/usr/bin/env bash
# Verify every import directly against pinned HappyHerd through the manifest mappings.
set -euo pipefail
cd "$(dirname "$0")/.."
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitBlobId, gitObjectFormat } from './scripts/git-blob.mjs';
import { assertManifestOrder } from './scripts/manifest-order.mjs';
const manifest = JSON.parse(readFileSync('scripts/upstream-import.json', 'utf8'));
const { repository, commit, mappings, runtimeImport, cliImport } = manifest;
assertManifestOrder(manifest);
const git = args => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 << 20 });
const sources = mappings.map(({ source }) => source);
let upstreamListing;
try {
  upstreamListing = git(['ls-tree', '-r', '-z', commit, '--', ...sources]);
} catch {
  const upstream = mkdtempSync(join(tmpdir(), 'oxbell-import-upstream-'));
  try {
    git(['init', '--quiet', '--bare', `--object-format=${gitObjectFormat(commit)}`, upstream]);
    git(['-C', upstream, 'fetch', '--quiet', '--depth=1', '--filter=blob:none', repository, commit]);
    upstreamListing = git(['-C', upstream, 'ls-tree', '-r', '-z', commit, '--', ...sources]);
  } finally {
    rmSync(upstream, { recursive: true, force: true });
  }
}
const classified = rows => new Set(rows.map(({ path, reason }) => {
  assert.ok(reason, `Missing classification reason: ${path}`);
  return path;
}));
const changed = classified([...runtimeImport.changedPaths, ...cliImport.changedPaths]);
const omitted = classified(cliImport.omittedPaths);
// Each removed path takes out every pinned upstream file at or below it. OxBell's
// own files may still live below it, listed as changed.
const removed = classified(manifest.removedPaths ?? []);
const removedBy = path => [...removed].find(prefix => path === prefix || path.startsWith(`${prefix}/`));
const paths = [...runtimeImport.packages, ...runtimeImport.supportPaths, cliImport.target];
const expected = new Map();
for (const { source, target } of mappings) {
  for (const line of upstreamListing.split('\0').filter(Boolean)) {
    const [meta, path] = line.split('\t');
    if (path === source || path.startsWith(`${source}/`)) expected.set(target + path.slice(source.length), meta);
  }
}
const actual = new Map(git(['ls-files', '-s', '-z', '--', ...paths]).split('\0').filter(Boolean).map(line => {
  const [meta, path] = line.split('\t');
  const [mode, blob, stage] = meta.split(' ');
  assert.equal(stage, '0', `Unmerged path: ${path}`);
  const bytes = execFileSync('git', ['cat-file', 'blob', blob], { maxBuffer: 512 * 1024 * 1024 });
  return [path, `${mode} blob ${gitBlobId(bytes, commit)}`];
}));
let unchanged = 0;
let removedFiles = 0;
for (const [path, meta] of expected) {
  if (omitted.has(path)) {
    assert.ok(!actual.has(path), `Omitted file is present: ${path}`);
  } else if (removedBy(path)) {
    assert.ok(!actual.has(path), `Removed file is present: ${path} (removed by ${removedBy(path)})`);
    removedFiles++;
  } else if (changed.has(path)) {
    assert.ok(actual.has(path), `Changed file is missing: ${path}`);
  } else {
    assert.equal(actual.get(path), meta, `Imported blob or mode differs: ${path}`);
    assert.equal(gitBlobId(readFileSync(path), commit), meta.split(' ')[2], `Working file differs: ${path}`);
    unchanged++;
  }
}
for (const path of actual.keys()) assert.ok(expected.has(path) || changed.has(path), `Unclassified file: ${path}`);
for (const path of changed) assert.ok(actual.has(path), `Listed changed file does not exist: ${path}`);
for (const path of omitted) assert.ok(expected.has(path), `Unknown omission: ${path}`);
for (const prefix of removed) {
  assert.ok([...expected.keys()].some(path => removedBy(path) === prefix), `Unknown removal: ${prefix}`);
}
console.log(`Verified ${unchanged} files unchanged from ${repository} at ${commit}.`);
console.log(`${changed.size} changed or added files, ${omitted.size} omissions and ${removed.size} removed paths (${removedFiles} files) have manifest reasons.`);
NODE
