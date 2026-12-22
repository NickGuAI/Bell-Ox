#!/usr/bin/env node

// Every command runs in OxBell's native module graph (dist/native/cli.js).
// No bundled service, daemon or server is loaded; bare `oxbell` runs setup.
import { main } from '../dist/native/cli.js';

process.exitCode = await main(process.argv.slice(2));
