import assert from 'node:assert/strict';

// Path order keeps independent areas apart in diffs. Compare UTF-8 bytes rather
// than locale collation, which can differ between contributors and CI systems.
function ordered(name, rows, key = row => row.path) {
  const paths = rows.map(key);
  const seen = new Set();
  for (const path of paths) {
    assert.ok(!seen.has(path), `Duplicate path in ${name}: ${path}`);
    seen.add(path);
  }
  for (let index = 1; index < paths.length; index++) {
    assert.ok(Buffer.compare(Buffer.from(paths[index - 1]), Buffer.from(paths[index])) < 0,
      `Unsorted ${name}: ${paths[index - 1]} must follow ${paths[index]} (UTF-8 byte order)`);
  }
}

export function assertManifestOrder(manifest) {
  const { mappings, runtimeImport, cliImport } = manifest;
  ordered('mappings (by target)', mappings, row => row.target);
  ordered('excluded', manifest.excluded ?? []);
  ordered('runtimeImport.packages', runtimeImport.packages, path => path);
  ordered('runtimeImport.supportPaths', runtimeImport.supportPaths, path => path);
  ordered('runtimeImport.changedPaths', runtimeImport.changedPaths);
  ordered('cliImport.changedPaths', cliImport.changedPaths);
  ordered('cliImport.omittedPaths', cliImport.omittedPaths);
  ordered('removedPaths', manifest.removedPaths ?? []);
}
