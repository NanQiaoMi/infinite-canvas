import type { NetworkAdapter } from "@workbench/services/network/runtime";

/** 服务端模式下所有外部请求都经 /api/relay 转发，密钥与额度由服务端处理。 */
export function createHostedNetwork(origin: string): NetworkAdapter {
    return {
        kind: "server",
        url(url) {
            if (!/^https?:\/\//i.test(url)) return url;
            try {
                if (new URL(url).origin === origin) return url;
            } catch {
                return url;
            }
            return `/api/relay?url=${encodeURIComponent(url)}`;
        },
    };
}
