#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

const help = `BellOx ${version}

Pre-release: no commands are available yet.

Usage: bellox [--help | --version]

Options:
  --help     Show this help
  --version  Show the package version
`;

const args = process.argv.slice(2);

if (args.length === 0 || (args.length === 1 && args[0] === '--help')) {
  process.stdout.write(help);
} else if (args.length === 1 && args[0] === '--version') {
  process.stdout.write(`${version}\n`);
} else {
  process.stderr.write('No commands are available yet. Use --help or --version.\n');
  process.exitCode = 1;
}
