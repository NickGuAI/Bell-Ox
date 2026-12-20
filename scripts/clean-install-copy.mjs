import { cpSync, lstatSync } from 'node:fs';
import { basename } from 'node:path';

// Retain the built checkout (including dist and generated schemas), but give its
// next install new dependency files that no earlier build process could hold.
export function copyBuiltCheckout(source, destination) {
  cpSync(source, destination, {
    recursive: true,
    dereference: false,
    filter(path) {
      if (['node_modules', '.git'].includes(basename(path))) return false;
      if (lstatSync(path).isSymbolicLink()) {
        throw new Error(`Built-checkout fixture refuses source links: ${path}`);
      }
      return true;
    },
  });
}
