import type { ModelChannel } from "@infinite-canvas/shared/channels";
import type { HostedCapability, HostedQuotaPolicy } from "@workbench/types/hosted";

import type {
    AdminChannels, AdminClientDetail, AdminClients, AdminLoginResult, AdminOverview, AdminQuota, AdminSession, AdminSettings, AdminUsage,
} from "./types";

const BASE = "/api/admin";
export const ADMIN_UNAUTHORIZED_EVENT = "infinite-canvas:admin-unauthorized";

export class AdminApiError extends Error {
    readonly status: number;
    readonly code?: string;

    constructor(message: string, status: number, code?: string) {
        super(message);
        this.name = "AdminApiError";
        this.status = status;
        this.code = code;
    }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    if (init?.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
    const response = await fetch(`${BASE}${path}`, {
        credentials: "same-origin",
        cache: "no-store",
        ...init,
        headers,
    });
    const data = await response.json().catch(() => ({})) as { error?: unknown; code?: unknown };
    if (!response.ok) {
        if (response.status === 401) window.dispatchEvent(new Event(ADMIN_UNAUTHORIZED_EVENT));
        const message = typeof data.error === "string" && data.error ? data.error : `请求失败（${response.status}）`;
        const code = typeof data.code === "string" ? data.code : undefined;
        throw new AdminApiError(message, response.status, code);
    }
    return data as T;
}

export const adminApi = {
    session: () => request<AdminSession>("/session"),
    login: (username: string, credential: string) => request<AdminLoginResult>("/login", {
        method: "POST",
        body: JSON.stringify({ username, credential }),
    }),
    logout: () => request<{ ok: true }>("/logout", { method: "POST" }),
    overview: () => request<AdminOverview>("/overview"),
    channels: () => request<AdminChannels>("/channels"),
    saveChannels: (channels: ModelChannel[], defaultModels: Partial<Record<HostedCapability, string>>) => request<AdminChannels>("/channels", {
        method: "PUT",
        body: JSON.stringify({ channels, defaultModels }),
    }),
    testChannel: (input: { baseUrl: string; apiKey?: string; channelId?: string; groupId?: string }) => request<{ ok: true; models: string[] }>("/channels/test", {
        method: "POST",
        body: JSON.stringify(input),
    }),
    quota: () => request<AdminQuota>("/quota-policy"),
    saveQuota: (policy: HostedQuotaPolicy) => request<AdminQuota>("/quota-policy", {
        method: "PUT",
        body: JSON.stringify({ policy }),
    }),
    usage: (days: number) => request<AdminUsage>(`/usage?days=${encodeURIComponent(days)}`),
    clients: (params: { q?: string; page?: number; pageSize?: number }) => {
        const search = new URLSearchParams();
        if (params.q) search.set("q", params.q);
        if (params.page) search.set("page", String(params.page));
        if (params.pageSize) search.set("pageSize", String(params.pageSize));
        const query = search.toString();
        return request<AdminClients>(`/clients${query ? `?${query}` : ""}`);
    },
    client: (id: string) => request<AdminClientDetail>(`/clients/${encodeURIComponent(id)}`),
    blockClient: (id: string, blocked: boolean) => request<{ ok: true; blocked: boolean }>(`/clients/${encodeURIComponent(id)}/block`, {
        method: "POST",
        body: JSON.stringify({ blocked }),
    }),
    resetClientQuota: (id: string, scope: "daily" | "weekly" | "all", capability?: HostedCapability) => request<{ ok: true; changes: number }>(`/clients/${encodeURIComponent(id)}/reset-quota`, {
        method: "POST",
        body: JSON.stringify({ scope, capability }),
    }),
    resetAllQuota: (scope: "daily" | "weekly" | "all", capability?: HostedCapability) => request<{ ok: true; changes: number }>("/quota/reset-all", {
        method: "POST",
        body: JSON.stringify({ scope, capability }),
    }),
    settings: () => request<AdminSettings>("/settings"),
    saveSettings: (input: { publicSettings?: AdminSettings["publicSettings"]; systemSettings?: AdminSettings["systemSettings"]; defaultModels?: AdminSettings["defaultModels"] }) => request<AdminSettings>("/settings", {
        method: "PUT",
        body: JSON.stringify(input),
    }),
    changePassword: (currentPassword: string, newPassword: string) => request<{ ok: true; expiresAt: number }>("/password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
    }),
};
