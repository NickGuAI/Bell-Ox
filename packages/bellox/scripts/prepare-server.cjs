'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.resolve(__dirname, '..');
const runtime = path.join(root, 'vendor', 'server');
const schema = path.join(runtime, 'prisma', 'schema.prisma');

// A workspace checkout has no generated vendor output before its first build.
if (!fs.existsSync(schema)) {
  console.log('BellOx local server is not built yet; skipping installed-server preparation.');
  process.exit(0);
}

async function prepare() {
  const resolve = createRequire(path.join(root, 'package.json'));
  const prisma = resolve.resolve('prisma/build/index.js');
  const attempts = 3;
  const timeout = 120_000;

  // Prisma's dependency postinstall can swallow download failures. Each generate
  // invocation checks for missing native engines again and reports download errors.
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const result = spawnSync(process.execPath, [prisma, 'generate', `--schema=${schema}`], {
      cwd: root,
      stdio: 'inherit',
      timeout,
      killSignal: 'SIGKILL',
    });
    if (!result.error && result.status === 0) return;
    const reason = result.error?.code === 'ETIMEDOUT'
      ? `timed out after ${timeout / 1000}s`
      : result.error?.message ?? `exit ${result.status ?? result.signal}`;
    console.error(`BellOx server preparation attempt ${attempt}/${attempts} failed (${reason}).`);
    if (attempt < attempts) {
      console.error(`Retrying Prisma client generation in ${attempt}s; a missing native engine may need a download.`);
      await delay(attempt * 1000);
    }
  }
  throw new Error('BellOx local-server preparation did not complete; npm installation has failed.');
}

prepare().catch(error => {
  console.error(error.message);
  console.error('Prisma needs a native engine from https://binaries.prisma.sh (or your configured PRISMA_ENGINES_MIRROR).');
  console.error('Check the errors above and your network/proxy access, then rerun your original npm install command with --foreground-scripts. Keep the same version or tarball and any --prefix option.');
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  console.error(`For a registry install: npm install --global bellox@${version} --foreground-scripts`);
  process.exitCode = 1;
});
