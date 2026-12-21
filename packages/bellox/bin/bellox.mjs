#!/usr/bin/env node

import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';

// Check if we're already running with the flags
const hasNoWarnings = process.execArgv.includes('--no-warnings');
const hasNoDeprecation = process.execArgv.includes('--no-deprecation');
const args = process.argv.length > 2 ? process.argv.slice(2) : ['setup'];
let setupRoute;
if (args[0] === 'setup') {
  const { getSetupRoute } = await import('../dist/native/command.js');
  setupRoute = getSetupRoute(args);
}

if (args[0] === 'cowork' && args[1] === 'serve') {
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
} else if (setupRoute === 'independent' || (args[0] === 'pm' && args[1] === 'send')) {
  // The legacy entry has import-time side effects. Never load it for native commands.
  const { handleIndependentCommand } = await import('../dist/native/command.js');
  process.exitCode = await handleIndependentCommand(args);
} else if (setupRoute === 'native' || setupRoute === 'retired') {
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
