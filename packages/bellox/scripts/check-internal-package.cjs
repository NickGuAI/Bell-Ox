'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = process.cwd();
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
assert.equal(manifest.private, true, 'Only bellox is a public package.');
for (const section of ['dependencies', 'devDependencies']) {
  for (const value of Object.values(manifest[section] ?? {})) {
    assert.ok(!value.startsWith('workspace:'), 'npm workspaces require ordinary version references.');
  }
}
for (const entry of [manifest.main, manifest.module, manifest.types].filter(Boolean)) {
  assert.ok(fs.existsSync(path.resolve(root, entry)), `Missing ${manifest.name} artifact ${entry}`);
}
if (manifest.name === 'happyherd-server-self-host') {
  for (const entry of ['dist/standalone.mjs', 'prisma/schema.prisma', 'prisma/migrations']) {
    assert.ok(fs.existsSync(path.join(root, entry)), `Missing local server artifact ${entry}`);
  }
}
console.log(`Verified internal workspace artifacts for ${manifest.name}; this package is not published.`);
