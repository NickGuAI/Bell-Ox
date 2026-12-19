import { parseResourceGuardError } from '@happyherd/wire';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/modules/common/registerCommonHandlers';
import { decideResourceGuard, type ResourceGuardDecision, type ResourceGuardLimits, type ResourceGuardPlatform, type ResourceReading } from '@/resourceGuard/index';

/** Structural decoding also works when a dependency bundles its own Error class. */
export function resourceGuardFailure(error: unknown) {
  return error && typeof error === 'object' && 'resourceGuard' in error
    ? parseResourceGuardError(error.resourceGuard)?.resourceGuard : undefined;
}

/** Queue admission through launch confirmation so fan-out never shares a stale sample. */
export function guardSessionStarts(
  start: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>,
  dependencies: {
    sample: () => Promise<ResourceReading>;
    limits: () => Promise<Partial<ResourceGuardLimits> | undefined>;
    platform: ResourceGuardPlatform;
    report?: (decision: ResourceGuardDecision) => void;
  },
): typeof start {
  let previous: Promise<unknown> = Promise.resolve();
  return (options) => {
    const admitted = previous.then(async (): Promise<SpawnSessionResult> => {
      const reading = await dependencies.sample().catch(() => null);
      let decision: ResourceGuardDecision;
      try {
        decision = decideResourceGuard(reading, {
          platform: dependencies.platform, limits: await dependencies.limits(),
          override: options.overrideResourceGuard,
        });
      } catch (error) {
        return { type: 'error', retrySafe: true, errorMessage: `Invalid resource guard configuration: ${error instanceof Error ? error.message : String(error)}` };
      }
      dependencies.report?.(decision);
      if (!decision.allowed) {
        return { type: 'error', errorMessage: decision.message, resourceGuard: decision, retrySafe: true };
      }
      return start(options);
    });
    previous = admitted.catch(() => undefined);
    return admitted;
  };
}
