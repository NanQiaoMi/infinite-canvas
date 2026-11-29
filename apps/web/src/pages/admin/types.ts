import type { ModelChannel } from "@infinite-canvas/shared/channels";
import type { HostedCapability, HostedQuotaPolicy, HostedQuotaStatus } from "@workbench/types/hosted";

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

export type AdminUsageTotals = {
    requests: number;
    units: number;
    byCapability: Record<HostedCapability, { requests: number; units: number }>;
};

export type AdminUsageDay = AdminUsageTotals & { date: string };

export type AdminUsage = {
    days: number;
    totals: AdminUsageTotals;
    daily: AdminUsageDay[];
    recent: AdminUsageEvent[];
};

export type AdminClient = {
    id: string;
    fingerprint: string;
    fingerprintSource: "builtin" | "fingerprintjs";
    userAgent: string;
    firstIp: string;
    lastIp: string;
    firstSeenAt: number;
    lastSeenAt: number;
    blocked: boolean;
    note: string;
};

export type AdminClientSummary = AdminClient & {
    ipCount: number;
    usage: { today: AdminUsageTotals; week: AdminUsageTotals };
};

export type AdminClients = {
    page: number;
    pageSize: number;
    total: number;
    items: AdminClientSummary[];
};

export type AdminClientIp = {
    ip: string;
    firstSeenAt: number;
    lastSeenAt: number;
    hits: number;
};

export type AdminClientDetail = {
    client: AdminClient;
    quota: HostedQuotaStatus;
    ips: AdminClientIp[];
    events: AdminUsageEvent[];
};

export type AdminSettings = {
    publicSettings: { allowModelSelection: boolean; announcement: string };
    systemSettings: { retentionDays: number };
    defaultModels: Partial<Record<HostedCapability, string>>;
    server: { version: string; uptimeSeconds: number };
};
