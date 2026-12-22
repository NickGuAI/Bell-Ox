import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

let root: string | undefined;
afterEach(async () => {
  vi.doUnmock('node:os');
  vi.resetModules();
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

describe('oxbellHome', () => {
  it('uses only ~/.oxbell or OXBELL_HOME_DIR and leaves earlier BellOx data untouched', async () => {
    root = await mkdtemp(join(tmpdir(), 'oxbell-home-'));
    const legacy = join(root, '.bellox');
    await mkdir(legacy);
    await writeFile(join(legacy, 'credentials.key'), 'kept');
    vi.doMock('node:os', async original => ({ ...await original<typeof import('node:os')>(), homedir: () => root! }));
    const { oxbellHome } = await import('./record.js');
    expect(oxbellHome({})).toBe(join(root, '.oxbell'));
    expect(oxbellHome({ BELLOX_HOME_DIR: legacy })).toBe(join(root, '.oxbell'));
    expect(oxbellHome({ OXBELL_HOME_DIR: '/explicit/home', BELLOX_HOME_DIR: legacy })).toBe('/explicit/home');
    expect(await readdir(legacy)).toEqual(['credentials.key']);
    expect((await readdir(root)).sort()).toEqual(['.bellox']);
  });
});
