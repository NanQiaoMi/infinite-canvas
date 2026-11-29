import { computeBrowserFingerprint } from "@workbench/lib/fingerprint";
import type { HostedBootstrap, HostedQuotaResponse, HostedSession } from "@workbench/types/hosted";

export class HostedApiError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
        this.name = "HostedApiError";
    }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(path, { ...init, cache: "no-store" });
    const text = await response.text();
    let data: unknown = null;
    try { data = text ? JSON.parse(text) : null; }
    catch { data = null; }
    if (!response.ok) {
        const message = data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string"
            ? (data as { error: string }).error
            : `请求失败（HTTP ${response.status}）`;
        throw new HostedApiError(message, response.status);
    }
    return data as T;
}

/** 探测服务端模式；静态部署或接口不可用时返回 null。 */
export async function detectHostedServer(timeoutMs = 3_000): Promise<HostedBootstrap | null> {
    try {
        const data = await request<HostedBootstrap>("/api/bootstrap", { signal: AbortSignal.timeout(timeoutMs) });
        return data?.serverMode ? data : null;
    } catch {
        return null;
    }
}

export function registerHostedVisitor() {
    const { visitorId, source } = computeBrowserFingerprint();
    return request<HostedSession>("/api/session/fingerprint", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ fingerprint: visitorId, source }),
    });
}

export function fetchHostedQuota() {
    return request<HostedQuotaResponse>("/api/quota");
}

let pendingSession: Promise<HostedSession> | null = null;

/** 多个入口同时需要会话时只登记一次，避免生成重复客户端记录。 */
export function ensureHostedSession() {
    pendingSession ??= registerHostedVisitor().finally(() => { pendingSession = null; });
    return pendingSession;
}
