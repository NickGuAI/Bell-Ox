#!/usr/bin/env node

import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';
import { parseArgs } from 'node:util';

// Check if we're already running with the flags
const hasNoWarnings = process.execArgv.includes('--no-warnings');
const hasNoDeprecation = process.execArgv.includes('--no-deprecation');
let args = process.argv.slice(2);
const separator = args.indexOf('--');
// Read option tokens so a literal argument/value cannot select the service path.
let legacySetup = false;
let explicitLegacy = false;
let independent = false;
if (args[0] === 'setup' || args[0] === 'pm') {
  try {
    const parsed = parseArgs({ args: args.slice(1), allowPositionals: true, strict: false, tokens: true,
      options: { ...Object.fromEntries(['account', 'server', 'recovery-file', 'tracker', 'project', 'place', 'credentials', 'path', 'provider'].map(name => [name, { type: 'string' }])),
        legacy: { type: 'boolean' }, independent: { type: 'boolean' } } });
    const legacyToken = parsed.tokens.find(token => token.kind === 'option' && token.name === 'legacy');
    explicitLegacy = !!legacyToken;
    independent = parsed.tokens.some(token => token.kind === 'option' && token.name === 'independent');
    legacySetup = args[0] === 'setup' && (parsed.tokens.some(token => token.kind === 'positional' && token.index < (separator === -1 ? args.length : separator - 1)
      && ['google-workspace', 'github', 'ticktick'].includes(token.value))
      || parsed.tokens.some(token => token.kind === 'option' && ['server', 'recovery-file', 'link-account', 'tracker', 'place', 'all'].includes(token.name)));
    if (legacyToken) args = args.filter((_, index) => index !== legacyToken.index + 1);
  } catch { /* The native handler reports malformed setup arguments. */ }
}

if (explicitLegacy && independent) {
  console.error('Choose either --legacy or --independent.');
  process.exitCode = 2;
} else if (args[0] === 'cowork' && args[1] === 'serve') {
  if (args.length !== 2) {
    console.error('Use bellox cowork serve.');
    process.exitCode = 2;
  } else {
    await import('../dist/native/coworkPlugin.js').then(m => m.serveCowork());
  }
} else if (args[0] === 'worker') {
  // Worker control is opt-in and must not initialize the legacy service entry.
  const { handleWorkerCommand } = await import('../dist/native/workerCommand.js');
  process.exitCode = await handleWorkerCommand(args);
} else if (args[0] === 'hub' && args[1] === 'watch') {
  const { handleNativeWatch } = await import('../dist/native/watch.js');
  process.exitCode = await handleNativeWatch(args);
} else if (!explicitLegacy && (independent || (args[0] === 'pm' && args[1] === 'send'))) {
  // The legacy entry has import-time side effects. Never load it for native commands.
  const { handleIndependentCommand } = await import('../dist/native/command.js');
  process.exitCode = await handleIndependentCommand(args);
} else if (args[0] === 'setup' && !legacySetup && !explicitLegacy) {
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
      ...args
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
  process.argv = [...process.argv.slice(0, 2), ...args];
  await import("../dist/index.mjs");
}
