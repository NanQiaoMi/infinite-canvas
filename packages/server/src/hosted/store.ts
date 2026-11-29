import { randomUUID } from "node:crypto";
import type { ChannelModel, ModelChannel, ModelGroup } from "@infinite-canvas/shared/channels";
import { modelCapabilities, type ModelCapability } from "@infinite-canvas/shared/models";
import type { FsStorage } from "../storage/fs-storage.js";
import type { HostedConfig } from "./config.js";
import { isoWithOffset, isValidTimeZone, nextDayStart, nextWeekStart, quotaStatusFor, resolveTimeZone, startOfDay, startOfWeek } from "./quota.js";
import { decryptSecret, encryptSecret, hashPassword, normalizeBaseUrl, randomToken, sha256, verifyPassword } from "./security.js";
import type {
    HostedAdminSession, HostedAuditEntry, HostedCapability, HostedChannelConfig, HostedClient, HostedQuotaLedger, HostedQuotaPolicy,
    HostedQuotaStatus, HostedSettings, StoredChannel, StoredChannelGroup,
} from "./types.js";
import { hostedCapabilities } from "./types.js";

const KEYS = {
    channels: "hosted-channels",
    settings: "hosted-settings",
    clients: "hosted-clients",
    ledger: "hosted-quota-ledger",
    sessions: "hosted-admin-sessions",
    audit: "hosted-audit",
} as const;
const CLIENT_ID = "hosted";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const AUDIT_LIMIT = 1_000;

export type RegisterClientInput = {
    cookieId?: string;
    fingerprint: string;
    fingerprintSource: "builtin" | "fingerprintjs";
    userAgent: string;
    ip: string;
};

/** 服务端模式的持久化入口；所有写操作在进程内串行，避免读改写互相覆盖。 */
export class HostedStore {
    private queue: Promise<unknown> = Promise.resolve();

    constructor(private readonly storage: FsStorage, private readonly config: HostedConfig) {}

    private serialize<T>(operation: () => Promise<T>): Promise<T> {
        const pending = this.queue.then(operation);
        this.queue = pending.catch(() => undefined);
        return pending;
    }

    private async readValue<T>(key: string): Promise<T | null> {
        const record = await this.storage.read<T>("privateConfig", key);
        return record?.value ?? null;
    }

    private saveValue(key: string, value: unknown) {
        return this.storage.save("privateConfig", key, value, CLIENT_ID);
    }

    async channels(): Promise<HostedChannelConfig> {
        const stored = await this.readValue<HostedChannelConfig>(KEYS.channels);
        if (!stored) return { channels: [], defaultModels: {} };
        return { channels: stored.channels ?? [], defaultModels: stored.defaultModels ?? {} };
    }

    async saveChannels(channels: ModelChannel[], defaultModels: Partial<Record<HostedCapability, string>>): Promise<HostedChannelConfig> {
        return this.serialize(async () => {
            const previous = await this.channels();
            const previousGroups = new Map<string, StoredChannelGroup>();
            for (const channel of previous.channels) for (const group of channel.groups) previousGroups.set(group.id, group);
            const ids = new Set<string>(), groupIds = new Set<string>();
            const next: StoredChannel[] = channels.map((channel) => {
                const id = validId(channel.id) && !ids.has(channel.id) ? channel.id : randomUUID();
                ids.add(id);
                const previousChannel = previous.channels.find((item) => item.id === id);
                return {
                    id,
                    name: channel.name.trim() || previousChannel?.name || "未命名渠道",
                    baseUrl: normalizeBaseUrl(channel.baseUrl),
                    groups: channel.groups.map((group) => {
                        const saved = storedGroup(group, previousGroups.get(group.id), this.config.channelKey);
                        if (groupIds.has(saved.id)) saved.id = randomUUID();
                        groupIds.add(saved.id);
                        return saved;
                    }),
                };
            });
            const saved: HostedChannelConfig = { channels: next, defaultModels: validDefaults(defaultModels, next) };
            await this.saveValue(KEYS.channels, saved);
            return saved;
        });
    }

    async publicChannels(): Promise<ModelChannel[]> {
        return (await this.channels()).channels.map(publicChannel);
    }

    async settings(): Promise<HostedSettings> {
        const stored = await this.readValue<Partial<HostedSettings>>(KEYS.settings);
        return normalizeSettings(stored, this.config);
    }

    private async updateSettings(mutator: (settings: HostedSettings) => HostedSettings | void) {
        return this.serialize(async () => {
            const settings = await this.settings();
            const next = mutator(settings) ?? settings;
            await this.saveValue(KEYS.settings, next);
            return next;
        });
    }

    async updateQuotaPolicy(policy: HostedQuotaPolicy) {
        return this.updateSettings((settings) => { settings.quotaPolicy = normalizePolicy(policy, this.config.defaultQuotaPolicy); });
    }

    async updatePublicSettings(settings: HostedSettings["publicSettings"]) {
        return this.updateSettings((current) => {
            current.publicSettings = {
                allowModelSelection: settings.allowModelSelection !== false,
                announcement: String(settings.announcement ?? "").slice(0, 2_000),
            };
        });
    }

    async updateSystemSettings(settings: HostedSettings["systemSettings"]) {
        return this.updateSettings((current) => {
            current.systemSettings = { retentionDays: clampInt(settings.retentionDays, 1, 3_650, 180) };
        });
    }

    async updateDefaultModels(defaultModels: Partial<Record<HostedCapability, string>>) {
        return this.serialize(async () => {
            const channels = await this.channels();
            channels.defaultModels = validDefaults(defaultModels, channels.channels);
            await this.saveValue(KEYS.channels, channels);
            return channels;
        });
    }

    /** 首次启动时创建管理员；生成密码只在这一次返回给部署者。 */
    async ensureAdmin(): Promise<string | null> {
        return this.serialize(async () => {
            const settings = await this.settings();
            if (settings.admin.passwordHash) return null;
            const plain = this.config.initialAdminPassword || randomToken(12);
            settings.admin = { username: this.config.adminUsername, passwordHash: hashPassword(plain), updatedAt: Date.now() };
            await this.saveValue(KEYS.settings, settings);
            return this.config.initialAdminPassword ? null : plain;
        });
    }

    async verifyAdmin(username: string, plain: string) {
        const settings = await this.settings();
        const matchesUser = username === settings.admin.username;
        const matchesPassword = verifyPassword(plain, settings.admin.passwordHash);
        return matchesUser && matchesPassword;
    }

    async changeAdminPassword(current: string, next: string) {
        return this.serialize(async () => {
            const settings = await this.settings();
            if (!verifyPassword(current, settings.admin.passwordHash)) return false;
            settings.admin = { ...settings.admin, passwordHash: hashPassword(next), updatedAt: Date.now() };
            await this.saveValue(KEYS.settings, settings);
            await this.saveValue(KEYS.sessions, []);
            return true;
        });
    }

    async createAdminSession(ip: string, userAgent: string) {
        return this.createSession(ip, userAgent);
    }

    private async createSession(ip: string, userAgent: string) {
        return this.serialize(async () => {
            const now = Date.now();
            const token = randomToken(32);
            const sessions = (await this.readValue<HostedAdminSession[]>(KEYS.sessions) ?? []).filter((session) => session.expiresAt > now);
            const session: HostedAdminSession = { tokenHash: sha256(token), ip, userAgent: userAgent.slice(0, 300), createdAt: now, lastSeenAt: now, expiresAt: now + SESSION_TTL_MS };
            sessions.push(session);
            await this.saveValue(KEYS.sessions, sessions.slice(-50));
            return { token, session };
        });
    }

    async adminSession(token: string | undefined | null) {
        if (!token) return null;
        return this.serialize(async () => {
            const now = Date.now(), hash = sha256(token);
            const sessions = await this.readValue<HostedAdminSession[]>(KEYS.sessions) ?? [];
            const session = sessions.find((item) => item.tokenHash === hash);
            if (!session || session.expiresAt <= now) {
                if (session) await this.saveValue(KEYS.sessions, sessions.filter((item) => item.tokenHash !== hash));
                return null;
            }
            if (now - session.lastSeenAt > 60_000) {
                session.lastSeenAt = now;
                session.expiresAt = now + SESSION_TTL_MS;
                await this.saveValue(KEYS.sessions, sessions);
            }
            return session;
        });
    }

    async deleteAdminSession(token: string) {
        return this.serialize(async () => {
            const hash = sha256(token);
            const sessions = await this.readValue<HostedAdminSession[]>(KEYS.sessions) ?? [];
            await this.saveValue(KEYS.sessions, sessions.filter((item) => item.tokenHash !== hash));
        });
    }

    async clients(): Promise<HostedClient[]> {
        return (await this.readValue<HostedClient[]>(KEYS.clients)) ?? [];
    }

    async client(id: string) {
        return (await this.clients()).find((client) => client.id === id) ?? null;
    }

    async registerClient(input: RegisterClientInput) {
        return this.serialize(async () => {
            const now = Date.now();
            const clients = await this.readValue<HostedClient[]>(KEYS.clients) ?? [];
            let client = input.cookieId ? clients.find((item) => item.id === input.cookieId) : undefined;
            if (!client && input.fingerprint) client = clients.find((item) => item.fingerprint === input.fingerprint);
            if (!client) {
                client = {
                    id: randomUUID(), fingerprint: input.fingerprint, fingerprintSource: input.fingerprintSource,
                    userAgent: input.userAgent.slice(0, 500), firstIp: input.ip, lastIp: input.ip,
                    firstSeenAt: now, lastSeenAt: now, blocked: false, note: "", ips: {},
                };
                clients.push(client);
            } else {
                client.lastSeenAt = now;
                client.lastIp = input.ip;
                client.userAgent = input.userAgent.slice(0, 500) || client.userAgent;
                if (input.fingerprint && !client.fingerprint) {
                    client.fingerprint = input.fingerprint;
                    client.fingerprintSource = input.fingerprintSource;
                }
            }
            const ip = client.ips[input.ip] ?? (client.ips[input.ip] = { firstSeenAt: now, lastSeenAt: now, hits: 0 });
            ip.lastSeenAt = now;
            ip.hits += 1;
            await this.saveValue(KEYS.clients, clients.slice(-5_000));
            return client;
        });
    }

    async updateClient(id: string, change: { blocked?: boolean; note?: string }) {
        return this.serialize(async () => {
            const clients = await this.readValue<HostedClient[]>(KEYS.clients) ?? [];
            const client = clients.find((item) => item.id === id);
            if (!client) return null;
            if (change.blocked !== undefined) client.blocked = change.blocked;
            if (change.note !== undefined) client.note = change.note.slice(0, 500);
            await this.saveValue(KEYS.clients, clients);
            return client;
        });
    }

    async clientDetail(id: string, policy: HostedQuotaPolicy): Promise<(HostedClient & { quota: HostedQuotaStatus }) | null> {
        const client = await this.client(id);
        if (!client) return null;
        const ledger = await this.ledger();
        return { ...client, quota: quotaStatusFor(ledger, policy, client.id) };
    }

    async ledger(): Promise<HostedQuotaLedger> {
        const stored = await this.readValue<HostedQuotaLedger>(KEYS.ledger);
        return normalizeLedger(stored);
    }

    /** 配额与客户端写入必须在同一把锁内读取、修改、保存。 */
    async updateLedger<T>(operation: (ledger: HostedQuotaLedger) => T | Promise<T>): Promise<T> {
        return this.serialize(async () => {
            const ledger = await this.ledger();
            const result = await operation(ledger);
            await this.saveValue(KEYS.ledger, ledger);
            return result;
        });
    }

    async quotaStatus(clientId: string, policy: HostedQuotaPolicy, exempt = false) {
        return this.serialize(async () => {
            const ledger = await this.ledger();
            const status = quotaStatusFor(ledger, policy, clientId, Date.now(), exempt);
            await this.saveValue(KEYS.ledger, ledger);
            return status;
        });
    }

    async audit(entry: Omit<HostedAuditEntry, "at">) {
        return this.serialize(async () => {
            const entries = await this.readValue<HostedAuditEntry[]>(KEYS.audit) ?? [];
            entries.push({ ...entry, at: Date.now() });
            await this.saveValue(KEYS.audit, entries.slice(-AUDIT_LIMIT));
        });
    }

    async auditEntries(limit = 100) {
        const entries = await this.readValue<HostedAuditEntry[]>(KEYS.audit) ?? [];
        return entries.slice(-Math.max(1, limit)).reverse();
    }

    /** 管理端要求的配额窗口预览时间，放在配置接口里一起返回。 */
    quotaWindow(policy: HostedQuotaPolicy, now = Date.now()) {
        const zone = resolveTimeZone(policy.timezone);
        return {
            dayStart: isoWithOffset(startOfDay(now, zone), zone),
            weekStart: isoWithOffset(startOfWeek(now, zone), zone),
            nextDayReset: isoWithOffset(nextDayStart(now, zone), zone),
            nextWeekReset: isoWithOffset(nextWeekStart(now, zone), zone),
        };
    }
}

function validId(value: string | undefined) {
    return Boolean(value && /^[a-zA-Z0-9_-]{1,100}$/.test(value));
}

function storedGroup(group: ModelGroup, previous: StoredChannelGroup | undefined, key: Buffer): StoredChannelGroup {
    const id = validId(group.id) && (!previous || previous.id === group.id) ? group.id : previous?.id ?? randomUUID();
    const apiKey = group.apiKey.trim();
    const cipher = apiKey
        ? encryptSecret(key, apiKey)
        : group.hasApiKey === false ? "" : previous?.apiKeyCipher ?? "";
    const seen = new Set<string>();
    const models: ChannelModel[] = [];
    for (const model of group.models) {
        const name = model.name.trim();
        if (!name || seen.has(name) || !modelCapabilities.includes(model.capability)) continue;
        seen.add(name);
        models.push({
            name, capability: model.capability as ModelCapability,
            ...(model.scriptId?.trim() && { scriptId: model.scriptId.trim() }),
            ...(model.agentSettings && { agentSettings: model.agentSettings }),
        });
    }
    return { id, name: group.name.trim() || "默认分组", apiKeyCipher: cipher, models };
}

function publicChannel(channel: StoredChannel): ModelChannel {
    return {
        id: channel.id, name: channel.name, baseUrl: channel.baseUrl,
        groups: channel.groups.map((group) => ({
            id: group.id, name: group.name, apiKey: "", hasApiKey: Boolean(group.apiKeyCipher), models: group.models,
        })),
    };
}

/** 解密后的分组只交给中转层使用，不进入任何 HTTP 响应。 */
export function relayChannelModels(channel: StoredChannel, key: Buffer) {
    return channel.groups.map((group) => ({ ...group, apiKey: decryptSecret(key, group.apiKeyCipher) }));
}

function validDefaults(defaults: Partial<Record<HostedCapability, string>>, channels: StoredChannel[]) {
    const options = new Set<string>();
    for (const channel of channels) for (const group of channel.groups) for (const model of group.models) options.add(`${group.id}::${model.name}`);
    const result: Partial<Record<HostedCapability, string>> = {};
    for (const capability of hostedCapabilities) {
        const value = defaults[capability];
        if (value && options.has(value)) result[capability] = value;
    }
    return result;
}

function normalizeLedger(stored: HostedQuotaLedger | null): HostedQuotaLedger {
    if (!stored?.counters) {
        return { counters: { dayStart: 0, weekStart: 0, clientDay: {}, clientWeek: {}, ipDay: {}, ipWeek: {} }, events: [], nextEventId: 1 };
    }
    return {
        counters: {
            dayStart: stored.counters.dayStart ?? 0, weekStart: stored.counters.weekStart ?? 0,
            clientDay: stored.counters.clientDay ?? {}, clientWeek: stored.counters.clientWeek ?? {},
            ipDay: stored.counters.ipDay ?? {}, ipWeek: stored.counters.ipWeek ?? {},
        },
        events: Array.isArray(stored.events) ? stored.events : [],
        nextEventId: stored.nextEventId ?? 1,
    };
}

function normalizeSettings(stored: Partial<HostedSettings> | null, config: HostedConfig): HostedSettings {
    return {
        quotaPolicy: normalizePolicy(stored?.quotaPolicy, config.defaultQuotaPolicy),
        publicSettings: {
            allowModelSelection: stored?.publicSettings?.allowModelSelection !== false,
            announcement: String(stored?.publicSettings?.announcement ?? "").slice(0, 2_000),
        },
        systemSettings: { retentionDays: clampInt(stored?.systemSettings?.retentionDays, 1, 3_650, 180) },
        admin: {
            username: stored?.admin?.username || config.adminUsername,
            passwordHash: stored?.admin?.passwordHash ?? "",
            updatedAt: stored?.admin?.updatedAt ?? 0,
        },
    };
}

function normalizePolicy(policy: Partial<HostedQuotaPolicy> | undefined, fallback: HostedQuotaPolicy): HostedQuotaPolicy {
    const capabilities = Object.fromEntries(hostedCapabilities.map((capability) => {
        const raw = policy?.capabilities?.[capability];
        const base = fallback.capabilities[capability];
        return [capability, {
            daily: clampInt(raw?.daily, 0, 1_000_000, base.daily),
            weekly: clampInt(raw?.weekly, 0, 1_000_000, base.weekly),
            ipDaily: clampInt(raw?.ipDaily, 0, 1_000_000, base.ipDaily),
            ipWeekly: clampInt(raw?.ipWeekly, 0, 1_000_000, base.ipWeekly),
        }];
    })) as HostedQuotaPolicy["capabilities"];
    return {
        timezone: typeof policy?.timezone === "string" && isValidTimeZone(policy.timezone) ? policy.timezone : fallback.timezone,
        capabilities,
        adminExempt: policy?.adminExempt ?? fallback.adminExempt,
        refundOnFailure: policy?.refundOnFailure ?? fallback.refundOnFailure,
    };
}

function clampInt(value: unknown, min: number, max: number, fallback: number) {
    const number = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(number)));
}
