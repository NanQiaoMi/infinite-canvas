import { create } from "zustand";
import { ensureHostedSession, fetchHostedQuota, HostedApiError } from "@workbench/services/hosted/api";
import type {
    HostedBootstrap, HostedCapability, HostedCapabilityUsage, HostedPublicSettings, HostedQuotaStatus, HostedSession,
} from "@workbench/types/hosted";

type HostingState = {
    serverMode: boolean;
    version: string;
    publicSettings: HostedPublicSettings;
    features: { gif: boolean; asyncImages: boolean };
    admin: boolean;
    quota: HostedQuotaStatus | null;
    blocked: boolean;
    setBootstrap: (bootstrap: HostedBootstrap) => void;
    setSession: (session: HostedSession) => void;
    setQuota: (quota: HostedQuotaStatus, blocked: boolean) => void;
    applyQuotaHeaders: (headers: Headers) => void;
    refreshQuota: () => Promise<void>;
    reset: () => void;
};

const initial = {
    serverMode: false,
    version: "",
    publicSettings: { allowModelSelection: true, announcement: "" },
    features: { gif: true, asyncImages: true },
    admin: false,
    quota: null,
    blocked: false,
};

let refreshing: Promise<void> | null = null;

export const useHostingStore = create<HostingState>((set, get) => ({
    ...initial,
    setBootstrap: (bootstrap) => set({
        serverMode: true,
        version: bootstrap.version,
        publicSettings: bootstrap.publicSettings,
        features: bootstrap.features,
        admin: bootstrap.admin,
        ...(bootstrap.quota && { quota: bootstrap.quota }),
    }),
    setSession: (session) => set({ quota: session.quota, blocked: session.blocked, publicSettings: session.publicSettings }),
    setQuota: (quota, blocked) => set({ quota, blocked }),
    applyQuotaHeaders: (headers) => {
        const current = get().quota;
        if (!current || get().blocked) return;
        const capabilities = { ...current.capabilities };
        let changed = false;
        for (const capability of Object.keys(capabilities) as HostedCapability[]) {
            const usage = readCapability(headers, capability);
            if (!usage) continue;
            capabilities[capability] = usage;
            changed = true;
        }
        if (!changed) return;
        set({ quota: {
            ...current, capabilities,
            dailyResetAt: headers.get("x-quota-daily-reset-at") ?? current.dailyResetAt,
            weeklyResetAt: headers.get("x-quota-weekly-reset-at") ?? current.weeklyResetAt,
        } });
    },
    refreshQuota: async () => {
        if (!get().serverMode) return;
        refreshing ??= (async () => {
            try {
                const data = await fetchHostedQuota();
                set({ quota: data.quota, blocked: data.blocked, publicSettings: data.publicSettings });
            } catch (error) {
                if (!(error instanceof HostedApiError) || error.status !== 401) return;
                try {
                    const session = await ensureHostedSession();
                    set({ quota: session.quota, blocked: session.blocked, publicSettings: session.publicSettings });
                } catch {
                    // 会话仍然无法建立时保留现有展示，下一次刷新或生成请求会再次提示。
                }
            }
        })().finally(() => { refreshing = null; });
        return refreshing;
    },
    reset: () => set(initial),
}));

function readCapability(headers: Headers, capability: HostedCapability): HostedCapabilityUsage | null {
    const dailyUsed = headers.get(`x-quota-${capability}-daily-used`);
    const dailyLimit = headers.get(`x-quota-${capability}-daily-limit`);
    const weeklyUsed = headers.get(`x-quota-${capability}-weekly-used`);
    const weeklyLimit = headers.get(`x-quota-${capability}-weekly-limit`);
    if ([dailyUsed, dailyLimit, weeklyUsed, weeklyLimit].every((value) => value === null)) return null;
    const number = (value: string | null) => {
        const parsed = Number(value);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    };
    return { dailyUsed: number(dailyUsed), dailyLimit: number(dailyLimit), weeklyUsed: number(weeklyUsed), weeklyLimit: number(weeklyLimit) };
}

export function hostedQuotaRemaining(quota: HostedQuotaStatus | null, capability: HostedCapability) {
    if (!quota || quota.exempt) return Number.POSITIVE_INFINITY;
    const usage = quota.capabilities[capability];
    const daily = usage.dailyLimit > 0 ? usage.dailyLimit - usage.dailyUsed : Number.POSITIVE_INFINITY;
    const weekly = usage.weeklyLimit > 0 ? usage.weeklyLimit - usage.weeklyUsed : Number.POSITIVE_INFINITY;
    return Math.max(0, Math.min(daily, weekly));
}

export function hostedQuotaExhausted(quota: HostedQuotaStatus | null, capability: HostedCapability) {
    return Boolean(quota && !quota.exempt && Number.isFinite(hostedQuotaRemaining(quota, capability)) && hostedQuotaRemaining(quota, capability) <= 0);
}
