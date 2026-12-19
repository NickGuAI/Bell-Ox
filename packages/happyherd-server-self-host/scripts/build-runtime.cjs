'use strict';

/** Build the API-only local sync server as a portable Node ESM artifact. */
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const serverPackage = path.resolve(root, '..', 'happyherd-server');
const entry = path.join(serverPackage, 'sources', 'standalone.ts');
const pkg = require(path.join(root, 'package.json'));
const serverPkg = require(path.join(serverPackage, 'package.json'));
const dist = path.join(root, 'dist');
const runtimeArtifact = path.join(dist, 'standalone.mjs');

if (!fs.existsSync(entry)) throw new Error('Build the local server from the source workspace.');

// Keep the publishing shell aligned with its source owner. Workspace wire and
// server-only chalk and the patched PGlite adapter are compiled into the artifact; other packages stay normal
// npm dependencies of BellOx, including their platform-specific install logic.
const ours = pkg.dependencies ?? {};
const theirs = serverPkg.dependencies ?? {};
const drift = [
  ...Object.keys(theirs).filter(name => ours[name] !== theirs[name]),
  ...Object.keys(ours).filter(name => !(name in theirs)),
];
if (drift.length) throw new Error(`Server dependency declarations differ: ${drift.join(', ')}`);
const bundledDependencies = new Set(['@happyherd/wire', 'chalk', 'pglite-prisma-adapter']);

// Preserve the upstream adapter correction before compiling its code. Its npm
// peer declaration targets a newer Prisma major than this pinned runtime, so
// the public package includes the tested adapter code instead of that peer edge.
const serverRequire = createRequire(path.join(serverPackage, 'package.json'));
let adapterRoot = path.dirname(serverRequire.resolve('pglite-prisma-adapter'));
while (!fs.existsSync(path.join(adapterRoot, 'package.json'))) {
  const parent = path.dirname(adapterRoot);
  if (parent === adapterRoot) throw new Error('Cannot locate the PGlite adapter package.');
  adapterRoot = parent;
}
const patch = path.resolve(root, '..', '..', 'patches', 'fix-pglite-prisma-bytes.cjs');
const patched = spawnSync(process.execPath, [patch, path.dirname(path.dirname(adapterRoot))], { stdio: 'inherit' });
if (patched.error) throw patched.error;
if (patched.status !== 0) throw new Error('Failed to apply the upstream PGlite adapter correction.');

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
const result = buildSync({
  absWorkingDir: serverPackage,
  entryPoints: [entry],
  outfile: runtimeArtifact,
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  define: { 'process.env.NODE_ENV': '"production"' },
  external: Object.keys(theirs).filter(name => !bundledDependencies.has(name)),
  banner: { js: "import { createRequire as __belloxCreateRequire } from 'node:module';\nconst require = __belloxCreateRequire(import.meta.url);" },
  logLevel: 'info',
  metafile: true,
});

// Preserve the declarations and shipped license texts of registry code that
// is compiled into the server artifact instead of installed as a dependency.
const notices = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  const file = path.resolve(serverPackage, input);
  if (!file.includes(`${path.sep}node_modules${path.sep}`)) continue;
  let directory = path.dirname(file);
  while (!fs.existsSync(path.join(directory, 'package.json'))) {
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error('Bundled dependency has no package metadata.');
    directory = parent;
  }
  const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  if (!metadata.name || notices.has(metadata.name)) continue;
  const licenses = fs.readdirSync(directory)
    .filter(name => /^(license|licence|copying|notice)(\..*)?$/i.test(name))
    .filter(name => fs.statSync(path.join(directory, name)).isFile())
    .map(name => ({ file: name, text: fs.readFileSync(path.join(directory, name), 'utf8') }));
  notices.set(metadata.name, {
    name: metadata.name,
    version: metadata.version,
    license: metadata.license,
    author: metadata.author,
    repository: metadata.repository,
    licenses,
  });
}
fs.writeFileSync(path.join(dist, 'THIRD_PARTY_NOTICES.json'), JSON.stringify(
  [...notices.values()].sort((left, right) => left.name.localeCompare(right.name)), null, 2,
) + '\n');

// Retain the upstream production-output gate. A development specialization must
// never silently remove the bounded RPC/HTTP recorder or summary timer.
const runtimeSource = fs.readFileSync(runtimeArtifact, 'utf8');
const productionBinding = runtimeSource.match(/(?:^|[^\w$])(isProduction\d*)\s*=\s*true\s*;/)?.[1];
const escapedBinding = productionBinding?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const recordsRpcSummaries = escapedBinding
  ? new RegExp(`if\\s*\\(\\s*${escapedBinding}\\s*\\)[\\s\\S]{0,120}\\.recordRpc\\(`).test(runtimeSource)
  : false;
const startsSummaryTimer = escapedBinding
  ? new RegExp(`if\\s*\\(\\s*!\\s*${escapedBinding}\\s*\\|\\|[\\s\\S]{0,240}setInterval\\(`).test(runtimeSource)
  : false;
const writesBoundedSummary = runtimeSource.includes('http:summary')
  && runtimeSource.includes('rpcSlowest=')
  && runtimeSource.includes('http-summary');
if (!productionBinding || !recordsRpcSummaries || !startsSummaryTimer || !writesBoundedSummary) {
  throw new Error('Production server artifact lost the bounded RPC summary recorder or timer.');
}

const prismaTarget = path.join(root, 'prisma');
fs.rmSync(prismaTarget, { recursive: true, force: true });
fs.cpSync(path.join(serverPackage, 'prisma'), prismaTarget, { recursive: true });
console.log('Built the API-only local server and copied its Prisma schema/migrations.');
