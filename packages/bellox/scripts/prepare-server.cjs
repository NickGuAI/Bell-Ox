'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const runtime = path.join(root, 'vendor', 'server');
const schema = path.join(runtime, 'prisma', 'schema.prisma');

// A workspace checkout has no generated vendor output before its first build.
if (!fs.existsSync(schema)) {
  console.log('BellOx local server is not built yet; skipping installed-server preparation.');
  process.exit(0);
}

const resolve = createRequire(path.join(root, 'package.json'));

function run(file, args, cwd) {
  const result = spawnSync(process.execPath, [file, ...args], { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Server preparation failed (${result.status ?? result.signal}).`);
}

run(resolve.resolve('prisma/build/index.js'), ['generate', `--schema=${schema}`], root);
