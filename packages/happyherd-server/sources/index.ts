import "reflect-metadata";

import type { StartApiOptions } from "./app/api/api";

export { runMigrations } from "./standalone";
export type { StartApiOptions } from "./app/api/api";

export interface StartServerOptions extends StartApiOptions {
    pgliteDir: string;
    masterSecret: string;
}

export async function startServer(opts: StartServerOptions): Promise<{ port: number; host: string }> {
    process.env.DB_PROVIDER = process.env.DB_PROVIDER || "pglite";
    process.env.PGLITE_DIR = opts.pgliteDir;
    process.env.HANDY_MASTER_SECRET = opts.masterSecret;

    // Storage and its consumers initialize on import. Choose the local database
    // before loading any of them, including when used as a library entry point.
    const { db, getPGlite } = await import("./storage/db");
    const { startPGliteCheckpoints } = await import("./storage/pgliteCheckpoints");
    const { initEncrypt } = await import("./modules/encrypt");
    const { initGithub } = await import("./modules/github");
    const { loadFiles } = await import("./storage/files");
    const { auth } = await import("./app/auth/auth");
    const { activityCache } = await import("./app/presence/sessionCache");
    const { startApi } = await import("./app/api/api");
    const { startDatabaseMetricsUpdater } = await import("./app/monitoring/metrics2");
    const { startMetricsServer } = await import("./app/monitoring/metrics");
    const { startTimeout } = await import("./app/presence/timeout");
    const { onShutdown } = await import("./utils/shutdown");

    await db.$connect();
    const stopCheckpoints = startPGliteCheckpoints(getPGlite());
    onShutdown("db", async () => {
        await stopCheckpoints();
        await db.$disconnect();
    });
    onShutdown("activity-cache", async () => {
        activityCache.shutdown();
    });

    await initEncrypt();
    await initGithub();
    await loadFiles();
    await auth.init();

    const { port, host } = await startApi({
        port: opts.port,
        host: opts.host,
        staticDir: opts.staticDir,
        injectHtmlConfig: opts.injectHtmlConfig,
    });
    await startMetricsServer({ host: "127.0.0.1" });
    startDatabaseMetricsUpdater();
    startTimeout();

    return { port, host };
}
