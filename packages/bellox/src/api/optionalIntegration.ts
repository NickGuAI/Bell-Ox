import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';

/** Load an explicitly supplied, separately built CommonJS integration.
 * No integration path is a bundler entry or a default package dependency.
 */
export function loadOptionalIntegration<T>(setting: string, exportName: string): T {
    const modulePath = process.env[setting];
    if (!modulePath || !isAbsolute(modulePath)) {
        throw new Error(`${setting} must name an absolute path to a separately built integration module`);
    }
    const integration = createRequire(join(process.cwd(), 'bellox-integrations.cjs'))(modulePath);
    const constructor = integration?.[exportName];
    if (typeof constructor !== 'function') {
        throw new Error(`${setting} must export ${exportName}`);
    }
    return constructor as T;
}
