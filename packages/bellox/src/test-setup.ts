/**
 * Vitest global setup — runs ONCE before all tests.
 *
 * We only build the CLI here. Integration suites now provision their own
 * isolated environments so each suite can get a fresh lab-rat project copy.
 */

import { spawnSync } from 'node:child_process'

export async function setup() {
    process.env.VITEST_POOL_TIMEOUT = '60000'

    const npmCli = process.env.npm_execpath
    if (!npmCli) throw new Error('Run the test suite through npm test')
    const buildResult = spawnSync(process.execPath, [npmCli, 'run', 'build'], { stdio: 'pipe' })
    if (buildResult.error) throw buildResult.error
    if (buildResult.status !== 0) {
        throw new Error(`CLI build failed (${buildResult.status ?? buildResult.signal}):\n${buildResult.stdout}\n${buildResult.stderr}`)
    }

}

export async function teardown() {
    // Per-suite integration environments clean themselves up.
}
