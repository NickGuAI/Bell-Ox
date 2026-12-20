/** Product identity for this distribution; transport and service defaults stay upstream-compatible. */
import { join } from 'node:path';

export const distribution = {
  name: 'BellOx',
  command: 'bellox',
  homeEnvironmentKey: 'BELLOX_HOME_DIR',
  homeDirectory: '.bellox',
  guideFilename: 'bellox-cli.md',
} as const;

/** Resolve only BellOx configuration. Never probe or adopt another product's home. */
export function resolveDistributionHome(env: NodeJS.ProcessEnv, home: string): string {
  const configured = env[distribution.homeEnvironmentKey];
  return configured?.startsWith('~')
    ? join(home, configured.slice(1))
    : configured || join(home, distribution.homeDirectory);
}
