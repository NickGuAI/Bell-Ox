'use strict';

// Keep the API-only server in the one public npm package. Registry dependencies
// are installed normally; workspace code is bundled at build time.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const server = path.resolve(root, '..', 'happyherd-server-self-host');
const target = path.join(root, 'vendor', 'server');

for (const relative of ['dist/standalone.mjs', 'prisma/schema.prisma', 'index.cjs']) {
  if (!fs.existsSync(path.join(server, relative))) {
    throw new Error(`Missing server artifact ${relative}; build the self-host workspace first.`);
  }
}

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
for (const relative of ['dist', 'prisma', 'index.cjs']) {
  fs.cpSync(path.join(server, relative), path.join(target, relative), { recursive: true });
}
// index.cjs resolves paths from its own location; no app bundle is copied.
fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({
  name: 'bellox-local-server-runtime',
  private: true,
  type: 'commonjs',
  license: 'MIT',
}, null, 2) + '\n');
console.log('Assembled the API-only local server in vendor/server.');
