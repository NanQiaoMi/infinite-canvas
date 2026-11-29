import { createServer } from "node:http";
import { FsStorage } from "../storage/fs-storage.js";
import { logger } from "../utils/logger.js";
import { createHostedApp } from "./app.js";
import { loadHostedConfig, type HostedConfig, type HostedConfigOptions } from "./config.js";
import { cleanupUsageEvents } from "./quota.js";
import { HostedStore } from "./store.js";

export type HostedServer = {
    url: string;
    config: HostedConfig;
    store: HostedStore;
    /** 首次启动自动生成的管理员密码，只在本次启动返回一次。 */
    initialAdminPassword: string | null;
    close: () => Promise<void>;
};

export async function startHostedServer(options: HostedConfigOptions = {}): Promise<HostedServer> {
    const config = await loadHostedConfig(options);
    const storage = await FsStorage.open(config.dataDirectory);
    const store = new HostedStore(storage, config);
    let http: ReturnType<typeof createServer> | undefined;
    let cleanup: NodeJS.Timeout | undefined;
    let stopping: Promise<void> | undefined;
    const close = () => stopping ??= (async () => {
        if (cleanup) clearInterval(cleanup);
        if (!http) return void await storage.close();
        const closed = new Promise<void>((resolve) => http!.close(() => resolve()));
        try {
            await storage.close();
        } finally {
            http.closeAllConnections();
            await closed;
        }
    })();

    try {
        const initialAdminPassword = await store.ensureAdmin();
        http = createServer(createHostedApp(config, store));
        await new Promise<void>((resolve, reject) => {
            http!.once("error", reject);
            http!.listen(config.port, config.host, () => { http!.off("error", reject); resolve(); });
        });
        const address = http.address();
        const port = typeof address === "object" && address ? address.port : config.port;
        config.url = `http://${config.host === "0.0.0.0" || config.host === "::" ? "127.0.0.1" : config.host}:${port}`;
        cleanup = setInterval(() => {
            void (async () => {
                const settings = await store.settings();
                await store.updateLedger((ledger) => cleanupUsageEvents(ledger, settings.systemSettings.retentionDays));
            })().catch((error) => logger.warn("清理服务端用量记录失败", { error }));
        }, 6 * 60 * 60 * 1000);
        cleanup.unref();
        logger.info("服务端模式已启动", { url: config.url, dataDirectory: config.dataDirectory, webDirectory: config.webDirectory });
        return { url: config.url, config, store, initialAdminPassword, close };
    } catch (error) {
        try { await close(); } finally { throw error; }
    }
}

export { createHostedApp } from "./app.js";
export { loadHostedConfig, type HostedConfig, type HostedConfigOptions } from "./config.js";
export { HostedStore } from "./store.js";
export type { HostedCapability, HostedQuotaPolicy, HostedQuotaStatus } from "./types.js";
