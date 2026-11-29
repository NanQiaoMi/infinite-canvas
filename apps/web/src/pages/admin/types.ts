import type { ModelChannel } from "@infinite-canvas/shared/channels";
import type { HostedCapability, HostedQuotaPolicy } from "@workbench/types/hosted";

export type AdminSession = {
    admin: true;
    username: string;
    expiresAt: number;
};

export type AdminLoginResult = {
    ok: true;
    admin: true;
    username: string;
    expiresAt: number;
};

export type AdminQuotaWindow = {
    dayStart: string;
    weekStart: string;
    nextDayReset: string;
    nextWeekReset: string;
};

export type AdminCapabilityUsage = {
    capability: HostedCapability;
    units: number;
    requests: number;
};

export type AdminUsageEvent = {
    id: number;
    capability: HostedCapability;
    model: string;
    endpoint: string;
    units: number;
    state: "reserved" | "committed" | "released";
    upstreamStatus: number | null;
    createdAt: number;
    settledAt: number | null;
};

export type AdminOverview = {
    version: string;
    uptimeSeconds: number;
    channels: { total: number; configured: number };
    clients: { total: number; activeToday: number };
    usage: { today: AdminCapabilityUsage[]; week: AdminCapabilityUsage[] };
    quotaWindow: AdminQuotaWindow;
    recent: AdminUsageEvent[];
};

export type AdminChannels = {
    channels: ModelChannel[];
    defaultModels: Partial<Record<HostedCapability, string>>;
};

export type AdminQuota = {
    policy: HostedQuotaPolicy;
    window: AdminQuotaWindow;
};
