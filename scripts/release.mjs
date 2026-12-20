import { createHash } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function releaseRepository(repository, githubRepository) {
  if (!githubRepository || repository?.type !== 'git' ||
      repository.url !== `git+https://github.com/${githubRepository}.git`) {
    throw new Error('Package repository must match GITHUB_REPOSITORY using its case-sensitive git+https URL.');
  }
}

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
  const tarballs = readdirSync(directory).filter((file) => file.endsWith('.tgz'));
  if (tarballs.length !== 1 || tarballs[0] !== expected) {
    throw new Error(`The release directory must contain only ${expected}.`);
  }
  // pack:check --keep wrote SHA256SUMS from the bytes it installed and ran, so any
  // other file under the same name (such as the output of a second pack) fails here.
  const checksum = createHash('sha256').update(readFileSync(resolve(directory, expected))).digest('hex');
  if (readFileSync(resolve(directory, 'SHA256SUMS'), 'utf8') !== `${checksum}  ${expected}\n`) {
    throw new Error('SHA256SUMS does not match the tarball that pack:check installed and ran.');
  }
  return { tarball: expected };
}

function main(command) {
  const root = new URL('../', import.meta.url);
  const { version, repository } = JSON.parse(readFileSync(new URL('packages/bellox/package.json', root), 'utf8'));
  let output;
  if (command === 'metadata') {
    if (!['true', 'false'].includes(process.env.RELEASE_DRY_RUN)) {
      throw new Error('RELEASE_DRY_RUN must be true or false.');
    }
    releaseRepository(repository, process.env.GITHUB_REPOSITORY);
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
