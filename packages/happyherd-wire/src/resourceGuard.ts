import { z } from 'zod';

const ResourceMetricSchema = z.enum(['cpuBusyPercent', 'memoryUsedPercent']);
export const ResourceGuardRefusalSchema = z.object({
    allowed: z.literal(false),
    code: z.literal('RESOURCE_LIMIT_EXCEEDED'),
    retryable: z.literal(true),
    platform: z.enum(['linux', 'darwin', 'win32']),
    // Retain the first guard's macOS receipt for older daemon interoperability.
    memoryCheck: z.enum(['enforced', 'unavailable', 'macos-sampler-unusable']),
    sampledAt: z.string().nullable(),
    readingStatus: z.enum(['ok', 'partial', 'failed']),
    observed: z.object({ cpuBusyPercent: z.number().nullable(), memoryUsedPercent: z.number().nullable() }),
    limits: z.object({ maxCpuBusyPercent: z.number(), maxMemoryUsedPercent: z.number() }),
    violations: z.array(z.object({ metric: ResourceMetricSchema, observedPercent: z.number(), limitPercent: z.number() })),
    unavailableMetrics: z.array(ResourceMetricSchema),
    message: z.string(),
});
export type ResourceGuardRefusal = z.infer<typeof ResourceGuardRefusalSchema>;

export class ResourceGuardError extends Error {
    readonly code = 'RESOURCE_LIMIT_EXCEEDED';
    readonly retryable = true;
    constructor(readonly resourceGuard: ResourceGuardRefusal) {
        super(resourceGuard.message);
        this.name = 'ResourceGuardError';
    }
}

/** Validate a direct refusal before preserving its measurements as a typed error. */
export function parseResourceGuardError(value: unknown): ResourceGuardError | undefined {
    const parsed = ResourceGuardRefusalSchema.safeParse(value);
    return parsed.success ? new ResourceGuardError(parsed.data) : undefined;
}
