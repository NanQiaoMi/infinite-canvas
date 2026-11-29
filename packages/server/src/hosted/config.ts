import { randomBytes, scryptSync } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_PORT, VERSION } from "../config.js";
import { hostedCapabilities, type HostedCapability, type HostedCapabilityLimits, type HostedQuotaPolicy } from "./types.js";

export const HOSTED_DEFAULT_PORT = Number(process.env.PORT) || DEFAULT_PORT;
export const HOSTED_DEFAULT_DATA_DIR = process.env.DATA_DIR || path.join(os.homedir(), ".infinite-canvas", "hosted");

export type HostedConfig = {
    dataDirectory: string;
    webDirectory: string;
    host: string;
    port: number;
    /** 部署在反向代理后时才会信任 x-forwarded-for。 */
    trustProxy: boolean;
    sessionSecret: string;
    /** 渠道密钥加密用的 32 字节密钥。 */
    channelKey: Buffer;
    adminUsername: string;
    /** 仅在首次初始化时使用；已保存的密码优先。 */
    initialAdminPassword?: string;
    relayMaxBodyBytes: number;
    relayTimeoutMs: number;
    relayMediaTimeoutMs: number;
    defaultQuotaPolicy: HostedQuotaPolicy;
    version: string;
    analytics: { ga4Id?: string; baiduId?: string };
    url?: string;
};

export type HostedConfigOptions = {
    dataDirectory?: string;
    webDirectory?: string;
    host?: string;
    port?: number;
    env?: NodeJS.ProcessEnv;
};

/** 读取环境变量和命令行参数，补齐默认值，并准备持久化的会话密钥。 */
export async function loadHostedConfig(options: HostedConfigOptions = {}): Promise<HostedConfig> {
    const env = options.env ?? process.env;
    const dataDirectory = path.resolve(options.dataDirectory || env.DATA_DIR || HOSTED_DEFAULT_DATA_DIR);
    const webDirectory = path.resolve(options.webDirectory || env.WEB_DIST_DIR || path.join(process.cwd(), "apps", "web", "dist"));
    await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    const sessionSecret = env.SESSION_SECRET?.trim() || await loadOrCreateSecret(dataDirectory);
    return {
        dataDirectory,
        webDirectory,
        host: options.host ?? env.HOST ?? "0.0.0.0",
        port: options.port ?? (Number(env.PORT) || HOSTED_DEFAULT_PORT),
        trustProxy: env.TRUST_PROXY === "1" || env.TRUST_PROXY === "true",
        sessionSecret,
        channelKey: scryptSync(sessionSecret, "infinite-canvas-hosted-channel-key", 32),
        adminUsername: env.ADMIN_USERNAME?.trim() || "admin",
        initialAdminPassword: env.ADMIN_PASSWORD?.trim() || undefined,
        relayMaxBodyBytes: Math.max(1, Number(env.RELAY_MAX_BODY_MB) || 128) * 1024 * 1024,
        relayTimeoutMs: Math.max(1_000, Number(env.RELAY_TIMEOUT_MS) || 600_000),
        relayMediaTimeoutMs: Math.max(1_000, Number(env.RELAY_MEDIA_TIMEOUT_MS) || 120_000),
        defaultQuotaPolicy: defaultQuotaPolicy(env),
        version: VERSION,
        analytics: {
            ga4Id: env.ANALYTICS_GA4_ID?.trim() || env.GOOGLE_TAG_ID?.trim() || undefined,
            baiduId: env.ANALYTICS_BAIDU_ID?.trim() || undefined,
        },
    };
}

/** 没有显式 SESSION_SECRET 时生成一次并留在数据目录，重启后仍能验证旧 Cookie。 */
async function loadOrCreateSecret(dataDirectory: string) {
    const file = path.join(dataDirectory, "session.secret");
    try {
        const secret = (await readFile(file, "utf8")).trim();
        if (secret.length >= 32) return secret;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const secret = randomBytes(32).toString("base64url");
    await writeFile(file, secret, { mode: 0o600 });
    await chmod(file, 0o600);
    return secret;
}

export function defaultQuotaPolicy(env: NodeJS.ProcessEnv = process.env): HostedQuotaPolicy {
    const limit = (name: string, fallback: number) => Math.max(0, Number(env[name]) || fallback);
    const capabilities = Object.fromEntries(hostedCapabilities.map((capability) => [capability, limitsFor(capability, limit)])) as Record<HostedCapability, HostedCapabilityLimits>;
    return {
        timezone: env.QUOTA_TIMEZONE?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai",
        capabilities,
        adminExempt: env.QUOTA_ADMIN_EXEMPT !== "0",
        refundOnFailure: env.QUOTA_REFUND_ON_FAILURE !== "0",
    };
}

function limitsFor(capability: HostedCapability, limit: (name: string, fallback: number) => number): HostedCapabilityLimits {
    const prefix = capability.toUpperCase();
    const defaults = capability === "image" ? { daily: 100, weekly: 700 } : { daily: 0, weekly: 0 };
    return {
        daily: limit(`QUOTA_${prefix}_DAILY`, defaults.daily),
        weekly: limit(`QUOTA_${prefix}_WEEKLY`, defaults.weekly),
        ipDaily: limit(`QUOTA_IP_${prefix}_DAILY`, 0),
        ipWeekly: limit(`QUOTA_IP_${prefix}_WEEKLY`, 0),
    };
}

/** 写入 /config.js 的运行时配置，键名与 1.0 的 RuntimeConfig 保持一致。 */
export function hostedRuntimeConfig(config: HostedConfig) {
    return {
        ...(config.analytics.ga4Id && { ANALYTICS_GA4_ID: config.analytics.ga4Id }),
        ...(config.analytics.baiduId && { ANALYTICS_BAIDU_ID: config.analytics.baiduId }),
    };
}
