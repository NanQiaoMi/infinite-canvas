import { initializePlugins } from "@workbench/services/plugins/runtime";
import { createBrowserStorage } from "@workbench/services/storage/browser";
import { prepareBrowserStorage } from "@workbench/services/storage/browser-stores";
import { initializeStorage } from "@workbench/services/storage/runtime";
import { initializeStorageInspection } from "@workbench/services/storage-inspection/runtime";
import { createBrowserStorageInspection } from "@workbench/services/storage-inspection/browser";
import { initializeChannels } from "@workbench/services/channels/runtime";
import { initializeModels } from "@workbench/services/api/models/runtime";
import { initializeNetwork } from "@workbench/services/network/runtime";
import { initializeWorkspaceConfig } from "@workbench/services/workspace-config/runtime";
import { createBrowserWorkspaceConfig } from "@workbench/services/workspace-config/browser";
import { loadWorkspaceConfig } from "@workbench/stores/use-workspace-config-store";
import { useHostingStore } from "@workbench/stores/use-hosting-store";
import type { HostedBootstrap } from "@workbench/types/hosted";
import { createHostedChannels } from "./channels";
import { createHostedNetwork } from "./network";
import { ensureHostedSession } from "./api";

let quotaObserverInstalled = false;
let quotaTimer: number | undefined;

/** 服务端模式：项目与素材仍保存在浏览器，模型渠道、额度与中转由服务端提供。 */
export async function startHostedBrowser(bootstrap: HostedBootstrap) {
    useHostingStore.getState().setBootstrap(bootstrap);
    await prepareBrowserStorage();
    initializeStorage(createBrowserStorage());
    initializeStorageInspection(createBrowserStorageInspection());
    initializeWorkspaceConfig(createBrowserWorkspaceConfig());
    await loadWorkspaceConfig();
    initializeNetwork(createHostedNetwork(location.origin));
    initializeChannels(createHostedChannels(bootstrap.channels));
    const { applyHostedChannels } = await import("@workbench/stores/use-config-store");
    applyHostedChannels(bootstrap.channels, bootstrap.defaultModels);
    try {
        const session = await ensureHostedSession();
        useHostingStore.getState().setSession(session);
    } catch (error) {
        // 登记失败不阻塞画布打开；下一次额度刷新会再次尝试。
        console.error("[hosted] 访客登记失败", error);
    }
    const { createBrowserModels } = await import("@workbench/services/api/models/browser");
    initializeModels(createBrowserModels());
    const { createBrowserPlugins } = await import("@workbench/services/plugins/browser");
    initializePlugins(createBrowserPlugins());
    installQuotaObserver();
    startQuotaRefresh();
}

/** 统一从 Relay 响应头更新额度，失败请求也会立即刷新一次。 */
function installQuotaObserver() {
    if (quotaObserverInstalled) return;
    quotaObserverInstalled = true;
    const original = window.fetch;
    window.fetch = async (input, init) => {
        const response = await original.call(window, input, init);
        try {
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url.includes("/api/relay")) {
                useHostingStore.getState().applyQuotaHeaders(response.headers);
                if (response.status === 429) void useHostingStore.getState().refreshQuota();
            }
        } catch {
            // 只做额度旁路，任何解析问题都不影响原请求。
        }
        return response;
    };
}

function startQuotaRefresh() {
    if (quotaTimer !== undefined) return;
    const refresh = () => {
        if (document.visibilityState === "visible") void useHostingStore.getState().refreshQuota();
    };
    quotaTimer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    refresh();
}
