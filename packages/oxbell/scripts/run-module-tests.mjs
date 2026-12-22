// Runs every node:test file of the package (files named *.test.mjs: the OxBell
// modules and the package checks), one file at a time, so a new test file needs
// no script edit. The imported runtime's *.test.ts suites run under vitest; a
// bare `node --test` would also pick them up on Node 22.18 and later, and Node 20
// has no glob support in `node --test`, so the files are listed here.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

// Dependencies, build output and unpacked tools hold no tests of this package.
const skipped = new Set(['node_modules', 'dist', 'vendor', 'tools', 'coverage']);

function find(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return skipped.has(entry.name) || entry.name.startsWith('.') ? [] : find(path);
    return entry.name.endsWith('.test.mjs') ? [path] : [];
  });
}

const files = find('.').sort();
if (files.length === 0) {
  console.log('No node:test files found.');
} else {
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
