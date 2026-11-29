import type { ChannelModel } from "@infinite-canvas/shared/channels";

export const hostedCapabilities = ["image", "video", "text", "audio"] as const;
export type HostedCapability = (typeof hostedCapabilities)[number];

export type HostedCapabilityLimits = {
    /** 0 表示不限额。 */
    daily: number;
    /** 0 表示不限额。 */
    weekly: number;
    /** 0 表示关闭。 */
    ipDaily: number;
    /** 0 表示关闭。 */
    ipWeekly: number;
};

export type HostedQuotaPolicy = {
    timezone: string;
    capabilities: Record<HostedCapability, HostedCapabilityLimits>;
    adminExempt: boolean;
    refundOnFailure: boolean;
};

export type HostedPublicSettings = {
    allowModelSelection: boolean;
    announcement: string;
};

export type HostedSystemSettings = {
    retentionDays: number;
};

/** 服务端保存的渠道分组，密钥只保存密文。 */
export type StoredChannelGroup = {
    id: string;
    name: string;
    apiKeyCipher: string;
    models: ChannelModel[];
};

export type StoredChannel = {
    id: string;
    name: string;
    baseUrl: string;
    groups: StoredChannelGroup[];
};

export type HostedChannelConfig = {
    channels: StoredChannel[];
    /** `groupId::modelName`，与客户端模型选项编码一致。 */
    defaultModels: Partial<Record<HostedCapability, string>>;
};

/** 中转层使用的渠道视图，密钥已解密，只在单次请求内存在。 */
export type RelayChannelGroup = {
    id: string;
    name: string;
    apiKey: string;
    models: ChannelModel[];
};

export type RelayChannel = {
    id: string;
    name: string;
    baseUrl: string;
    groups: RelayChannelGroup[];
    models: ChannelModel[];
};

export type HostedClientIp = {
    firstSeenAt: number;
    lastSeenAt: number;
    hits: number;
};

export type HostedClient = {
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
    ips: Record<string, HostedClientIp>;
};

export type UsageEventState = "reserved" | "committed" | "released";

export type HostedUsageEvent = {
    id: number;
    clientId: string;
    ip: string;
    fingerprint: string;
    capability: HostedCapability;
    model: string;
    endpoint: string;
    units: number;
    state: UsageEventState;
    upstreamStatus: number | null;
    createdAt: number;
    settledAt: number | null;
};

export type CapabilityCounter = Partial<Record<HostedCapability, number>>;

export type HostedQuotaCounters = {
    dayStart: number;
    weekStart: number;
    clientDay: Record<string, CapabilityCounter>;
    clientWeek: Record<string, CapabilityCounter>;
    ipDay: Record<string, CapabilityCounter>;
    ipWeek: Record<string, CapabilityCounter>;
};

export type HostedQuotaLedger = {
    counters: HostedQuotaCounters;
    events: HostedUsageEvent[];
    nextEventId: number;
};

export type HostedCapabilityUsage = {
    dailyUsed: number;
    dailyLimit: number;
    weeklyUsed: number;
    weeklyLimit: number;
};

export type HostedQuotaStatus = {
    dailyResetAt: string;
    weeklyResetAt: string;
    exempt: boolean;
    capabilities: Record<HostedCapability, HostedCapabilityUsage>;
};

export type HostedAdminSession = {
    tokenHash: string;
    ip: string;
    userAgent: string;
    createdAt: number;
    lastSeenAt: number;
    expiresAt: number;
};

export type HostedAdminAccount = {
    username: string;
    passwordHash: string;
    updatedAt: number;
};

export type HostedSettings = {
    quotaPolicy: HostedQuotaPolicy;
    publicSettings: HostedPublicSettings;
    systemSettings: HostedSystemSettings;
    admin: HostedAdminAccount;
};

export type HostedAuditEntry = {
    at: number;
    actor: string;
    action: string;
    detail: string;
    ip: string;
};

export type HostedClientDetail = HostedClient & {
    quota: HostedQuotaStatus;
};
