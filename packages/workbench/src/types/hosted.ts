import type { ModelChannel } from "@infinite-canvas/shared/channels";

export type HostedCapability = "image" | "video" | "text" | "audio";

export type HostedCapabilityLimits = {
    daily: number;
    weekly: number;
    ipDaily: number;
    ipWeekly: number;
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

export type HostedBootstrap = {
    serverMode: true;
    version: string;
    channels: ModelChannel[];
    defaultModels: Partial<Record<HostedCapability, string>>;
    quotaPolicy: HostedQuotaPolicy;
    quota: HostedQuotaStatus | null;
    publicSettings: HostedPublicSettings;
    features: { gif: boolean; asyncImages: boolean };
    admin: boolean;
};

export type HostedSession = {
    serverMode: true;
    clientId: string;
    blocked: boolean;
    quota: HostedQuotaStatus;
    publicSettings: HostedPublicSettings;
};

export type HostedQuotaResponse = {
    quota: HostedQuotaStatus;
    blocked: boolean;
    publicSettings: HostedPublicSettings;
};
