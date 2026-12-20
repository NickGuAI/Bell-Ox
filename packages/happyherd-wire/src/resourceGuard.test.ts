import { describe, expect, it } from 'vitest';
import { parseResourceGuardError, ResourceGuardError, ResourceGuardRefusalSchema } from './resourceGuard';

const refusal = {
    allowed: false, code: 'RESOURCE_LIMIT_EXCEEDED', retryable: true,
    platform: 'linux', memoryCheck: 'enforced', sampledAt: '2026-01-01T00:00:00Z', readingStatus: 'partial',
    observed: { cpuBusyPercent: 95, memoryUsedPercent: null },
    limits: { maxCpuBusyPercent: 85, maxMemoryUsedPercent: 90 },
    violations: [{ metric: 'cpuBusyPercent', observedPercent: 95, limitPercent: 85 }],
    unavailableMetrics: ['memoryUsedPercent'], message: 'CPU busy 95% exceeds 85%; wait or use another machine.',
};

describe('resource guard refusal contract', () => {
    it('preserves every receipt field and exposes a retryable typed error', () => {
        expect(ResourceGuardRefusalSchema.parse(refusal)).toEqual(refusal);
        const error = parseResourceGuardError(refusal);
        expect(error).toBeInstanceOf(ResourceGuardError);
        expect(error).toMatchObject({ name: 'ResourceGuardError', message: refusal.message, code: refusal.code, retryable: true, resourceGuard: refusal });
    });
    it.each(['enforced', 'unavailable', 'macos-sampler-unusable'])('retains macOS memory receipt %s', (memoryCheck) => {
        expect(parseResourceGuardError({ ...refusal, platform: 'darwin', memoryCheck, sampledAt: null })?.resourceGuard.memoryCheck).toBe(memoryCheck);
    });
    it.each([null, {}, { ...refusal, allowed: true }, { ...refusal, code: 'OTHER' }, { ...refusal, observed: {} }])('does not reinterpret malformed or unrelated data', (value) => {
        expect(parseResourceGuardError(value)).toBeUndefined();
    });
});
