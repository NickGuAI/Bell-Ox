import { register, Counter, Gauge, Histogram, type CounterConfiguration, type GaugeConfiguration, type HistogramConfiguration } from 'prom-client';
import { db } from '@/storage/db';
import { forever } from '@/utils/forever';
import { delay } from '@/utils/delay';
import { shutdownSignal } from '@/utils/shutdown';
import { Socket } from 'socket.io';

// Opt in before server startup. Legacy METRICS_ENABLED is not consent.
export const metricsEnabled = process.env.BELLOX_METRICS === '1';
if (metricsEnabled) register.setDefaultLabels({ app: 'happyherd-server' });

const noop = () => {};
export function createCounter<T extends string>(config: CounterConfiguration<T>): Pick<Counter<T>, 'inc'> {
    return metricsEnabled ? new Counter(config) : { inc: noop };
}
export function createGauge<T extends string>(config: GaugeConfiguration<T>): Pick<Gauge<T>, 'inc' | 'dec' | 'set'> {
    return metricsEnabled ? new Gauge(config) : { inc: noop, dec: noop, set: noop };
}
export function createHistogram<T extends string>(config: HistogramConfiguration<T>): Pick<Histogram<T>, 'observe'> {
    return metricsEnabled ? new Histogram(config) : { observe: noop };
}
const disabledLabels: ClientLabels = Object.freeze({ client: 'disabled', client_type: 'disabled' });

const SUPPORTED_CLIENT_TYPES = new Set([
    'cli-coding-session',
    'cli-daemon',
    'cli-control-plane',
    'ios',
    'android',
    'web',
    'desktop',
]);

interface ClientLabels {
    client: string;
    client_type: string;
}

function parseClientLabels(raw: string | undefined | null): ClientLabels {
    if (!raw) return { client: 'unknown', client_type: 'unknown' };
    const type = raw.split('/')[0].toLowerCase();
    const normalized = SUPPORTED_CLIENT_TYPES.has(type) ? type : 'other';
    return { client: normalized, client_type: normalized };
}

/**
 * Extract standard metric labels from a Socket.IO socket.
 * Spread into any metric .inc() / .observe() call.
 */
export function getMetricsLabelsFromSocket(socket: Socket): ClientLabels {
    if (!metricsEnabled) return disabledLabels;
    return parseClientLabels(socket.data.happyherdClient as string);
}

/**
 * Extract standard metric labels from a Fastify request.
 * Spread into any metric .inc() / .observe() call.
 */
export function getMetricsLabelsFromRequest(request: { headers: Record<string, string | string[] | undefined> }): ClientLabels {
    if (!metricsEnabled) return disabledLabels;
    return parseClientLabels(request.headers['x-happy-client'] as string);
}

// Application metrics
export const websocketConnectionsGauge = createGauge({
    name: 'websocket_connections_total',
    help: 'Number of active WebSocket connections',
    labelNames: ['type', 'client', 'client_type'] as const,
    registers: [register]
});

export const sessionAliveEventsCounter = createCounter({
    name: 'session_alive_events_total',
    help: 'Total number of session-alive events',
    registers: [register]
});

export const machineAliveEventsCounter = createCounter({
    name: 'machine_alive_events_total',
    help: 'Total number of machine-alive events',
    registers: [register]
});

export const sessionCacheCounter = createCounter({
    name: 'session_cache_operations_total',
    help: 'Total session cache operations',
    labelNames: ['operation', 'result'] as const,
    registers: [register]
});

export const databaseUpdatesSkippedCounter = createCounter({
    name: 'database_updates_skipped_total',
    help: 'Number of database updates skipped due to debouncing',
    labelNames: ['type'] as const,
    registers: [register]
});

export const websocketEventsCounter = createCounter({
    name: 'websocket_events_total',
    help: 'Total WebSocket events received by type',
    labelNames: ['event_type', 'client', 'client_type'] as const,
    registers: [register]
});

export const httpRequestsCounter = createCounter({
    name: 'http_requests_total',
    help: 'Total number of HTTP requests',
    labelNames: ['method', 'route', 'status', 'client', 'client_type'] as const,
    registers: [register]
});

export const httpRequestDurationHistogram = createHistogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status', 'client', 'client_type'] as const,
    buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10],
    registers: [register]
});

// Database count metrics
export const databaseRecordCountGauge = createGauge({
    name: 'database_records_total',
    help: 'Total number of records in database tables',
    labelNames: ['table'] as const,
    registers: [register]
});

type EstimatedCountRow = {
    estimated_count: bigint | number | null;
};

async function getEstimatedRecordCount(tableName: string): Promise<number> {
    const rows = await db.$queryRaw<EstimatedCountRow[]>`
        SELECT GREATEST(reltuples, 0)::bigint AS estimated_count
        FROM pg_class
        WHERE oid = to_regclass(${tableName})
    `;
    const estimatedCount = rows[0]?.estimated_count ?? 0;
    return Number(estimatedCount);
}

// Database metrics updater
export async function updateDatabaseMetrics(): Promise<void> {
    if (!metricsEnabled) return;
    // Use catalog estimates instead of exact COUNT(*). Exact counts are full
    // scans in Postgres and this updater runs once a minute.
    const [accountCount, sessionCount, messageCount, machineCount] = await Promise.all([
        getEstimatedRecordCount('"Account"'),
        getEstimatedRecordCount('"Session"'),
        getEstimatedRecordCount('"SessionMessage"'),
        getEstimatedRecordCount('"Machine"')
    ]);

    // Update metrics
    databaseRecordCountGauge.set({ table: 'accounts' }, accountCount);
    databaseRecordCountGauge.set({ table: 'sessions' }, sessionCount);
    databaseRecordCountGauge.set({ table: 'messages' }, messageCount);
    databaseRecordCountGauge.set({ table: 'machines' }, machineCount);
}

export function startDatabaseMetricsUpdater(): void {
    if (!metricsEnabled) return;
    forever('database-metrics-updater', async () => {
        await updateDatabaseMetrics();
        
        // Wait 60 seconds before next update
        await delay(60 * 1000, shutdownSignal);
    });
}

// Redis stream lag — how far behind this pod's reader is from the stream head
export const redisStreamLagMsGauge = createGauge({
    name: 'redis_stream_lag_ms',
    help: 'Milliseconds between this pod read cursor and stream HEAD',
    registers: [register]
});

// Export the register for combining metrics
export { register };
