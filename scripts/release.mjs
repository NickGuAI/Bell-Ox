import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function releaseMetadata(version, ref, dryRun) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/.exec(version);
  if (!match || (match[4] && match[4].split('.').some((part) =>
    !part || (/^\d+$/.test(part) && part.length > 1 && part.startsWith('0'))))) {
    throw new Error('The package must have a valid release version without build metadata.');
  }
  const tag = `v${version}`;
  if ((!dryRun || ref.startsWith('refs/tags/')) && ref !== `refs/tags/${tag}`) {
    throw new Error(`Release ref must be refs/tags/${tag}; received ${ref}.`);
  }
  const prerelease = Boolean(match[4]);
  return { tag, npm_tag: prerelease ? 'next' : 'latest', prerelease: String(prerelease) };
}

export function releaseArtifacts(pack, version, directory) {
  if (!Array.isArray(pack) || pack.length !== 1) {
    throw new Error('Expected exactly one packed release package.');
  }
  const item = pack[0];
  const expected = `bellox-${version}.tgz`;
  if (item.name !== 'bellox' || item.version !== version || item.filename !== expected || basename(item.filename) !== item.filename) {
    throw new Error('Packed package name, version, or filename does not match bellox.');
  }
  const checksum = createHash('sha256').update(readFileSync(resolve(directory, item.filename))).digest('hex');
  writeFileSync(resolve(directory, 'SHA256SUMS'), `${checksum}  ${item.filename}\n`);
  return { tarball: item.filename };
}

function main(command) {
  const root = new URL('../', import.meta.url);
  const { version } = JSON.parse(readFileSync(new URL('packages/bellox/package.json', root), 'utf8'));
  let output;
  if (command === 'metadata') {
    if (!['true', 'false'].includes(process.env.RELEASE_DRY_RUN)) {
      throw new Error('RELEASE_DRY_RUN must be true or false.');
    }
    output = releaseMetadata(version, process.env.GITHUB_REF ?? '', process.env.RELEASE_DRY_RUN === 'true');
  } else if (command === 'artifacts') {
    const directory = new URL('artifacts/', root);
    const pack = JSON.parse(readFileSync(new URL('pack.json', directory), 'utf8'));
    output = releaseArtifacts(pack, version, fileURLToPath(directory));
  } else {
    throw new Error('Usage: node scripts/release.mjs <metadata|artifacts>');
  }
  for (const [key, value] of Object.entries(output)) {
    const line = `${key}=${value}\n`;
    process.stdout.write(line);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, line);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv[2]);
}
