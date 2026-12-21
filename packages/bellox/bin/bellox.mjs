#!/usr/bin/env node

import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';
import { parseArgs } from 'node:util';

// Check if we're already running with the flags
const hasNoWarnings = process.execArgv.includes('--no-warnings');
const hasNoDeprecation = process.execArgv.includes('--no-deprecation');
const args = process.argv.slice(2);
const separator = args.indexOf('--');
const options = separator === -1 ? args : args.slice(0, separator);
// Read option tokens so a literal argument/value cannot select the service path.
let legacySetup = false;
if (args[0] === 'setup') {
  try {
    const parsed = parseArgs({ args: args.slice(1), allowPositionals: true, strict: false, tokens: true,
      options: Object.fromEntries(['account', 'server', 'recovery-file', 'tracker', 'project', 'place', 'credentials', 'path'].map(name => [name, { type: 'string' }])) });
    legacySetup = parsed.tokens.some(token => token.kind === 'positional' && token.index < (separator === -1 ? args.length : separator - 1)
      && ['google-workspace', 'github', 'ticktick'].includes(token.value))
      || parsed.tokens.some(token => token.kind === 'option' && ['server', 'recovery-file', 'link-account', 'tracker', 'project', 'place', 'credentials', 'all'].includes(token.name));
  } catch { /* The native handler reports malformed setup arguments. */ }
}
const independent = (args[0] === 'setup' || args[0] === 'pm') && options.includes('--independent');

if (args[0] === 'worker') {
  // Worker control is opt-in and must not initialize the legacy service entry.
  const { handleWorkerCommand } = await import('../dist/native/workerCommand.js');
  process.exitCode = await handleWorkerCommand(args);
} else if (args[0] === 'hub' && args[1] === 'watch') {
  const { handleNativeWatch } = await import('../dist/native/watch.js');
  process.exitCode = await handleNativeWatch(args);
} else if (independent) {
  // The legacy entry has import-time side effects. Never load it for native commands.
  const { handleIndependentCommand } = await import('../dist/native/command.js');
  process.exitCode = await handleIndependentCommand(args);
} else if (args[0] === 'setup' && !legacySetup) {
  const { handleNativeSetup } = await import('../dist/native/command.js');
  process.exitCode = await handleNativeSetup(args);
} else if (!hasNoWarnings || !hasNoDeprecation) {
  // Get path to the actual CLI entrypoint
  const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const entrypoint = join(projectRoot, 'dist', 'index.mjs');
  
  // Execute the actual CLI directly with the correct flags
  try {
    execFileSync(process.execPath, [
      '--no-warnings',
      '--no-deprecation',
      entrypoint,
      ...process.argv.slice(2)
    ], {
      stdio: 'inherit',
      env: process.env
    });
  } catch (error) {
    // execFileSync throws if the process exits with non-zero
    process.exit(error.status || 1);
  }
} else {
  // We're running Node with the flags we wanted, import the CLI entrypoint
  // module to avoid creating a new process.
  import("../dist/index.mjs");
}
