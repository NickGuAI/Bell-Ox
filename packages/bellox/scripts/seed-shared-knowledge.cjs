#!/usr/bin/env node

// Explicit guide-repair helper, not an npm lifecycle hook. Ordinary CLI use
// seeds missing generic guides; installation must not touch the user's home.
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

const entry = join(__dirname, '..', 'dist', 'index.mjs');
if (existsSync(entry)) {
  const result = spawnSync(process.execPath, [entry, 'commander', 'guide', '--json'], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: process.env,
  });
  if (result.error) {
    console.error(`Unable to seed BellOx shared guidance: ${result.error.message}`);
  }
  process.exitCode = result.status ?? 1;
}
