import { Router } from "express";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { modelCapabilities } from "@infinite-canvas/shared/models";
import { logger } from "../utils/logger.js";
import type { HostedConfig } from "./config.js";
import { adminSessionFromCookie, adminCookie, clearAdminCookie } from "./identity.js";
import { asyncHandler, assertExpressSameOrigin, HttpError, isSecureExpressRequest, resolveClientIp } from "./http.js";
import { startOfDay, startOfWeek, usageEvents, usageTotals, isValidTimeZone } from "./quota.js";
import { decryptSecret, normalizeBaseUrl, RateLimiter } from "./security.js";
import type { HostedStore } from "./store.js";
import { hostedCapabilities, type HostedAuditEntry, type HostedCapability, type HostedQuotaPolicy } from "./types.js";

export function createAdminRouter(store: HostedStore, config: HostedConfig, startedAt: number) {
    const router = Router();
    const ipLimiter = new RateLimiter(15 * 60_000, 20);
    const accountLimiter = new RateLimiter(15 * 60_000, 10);

    router.post("/login", asyncHandler(async (request, response) => {
        assertExpressSameOrigin(request);
        const ip = resolveClientIp(request, config.trustProxy);
        if (!ipLimiter.take(ip)) throw new HttpError(429, "登录尝试过于频繁，请稍后再试。", "rate_limited");
        const body = request.body as { username?: unknown; credential?: unknown };
        const username = String(body.username ?? "").trim();
        const credential = String(body.credential ?? "");
        if (!username || !credential) throw new HttpError(400, "请输入用户名和密码。", "invalid_credentials");
        if (!accountLimiter.take(username.toLowerCase())) throw new HttpError(429, "登录尝试过于频繁，请稍后再试。", "rate_limited");
        if (!await store.verifyAdmin(username, credential)) {
            logger.warn("管理员登录失败", { ip, username });
            throw new HttpError(401, "用户名或密码不正确。", "invalid_credentials");
        }
        const { token, session } = await store.createAdminSession(ip, String(request.headers["user-agent"] ?? ""));
        response.setHeader("Set-Cookie", adminCookie(token, config, isSecureExpressRequest(request)));
        await audit(store, "admin.login", `管理员 ${username} 登录`, ip);
        const settings = await store.settings();
        response.json({ ok: true, admin: true, username: settings.admin.username, expiresAt: session.expiresAt });
    }));

    router.post("/logout", asyncHandler(async (request, response) => {
        assertExpressSameOrigin(request);
        const current = await adminSessionFromCookie(store, config, request.headers.cookie);
        if (current) await store.deleteAdminSession(current.token);
        response.setHeader("Set-Cookie", clearAdminCookie(config));
        response.json({ ok: true });
    }));

    router.use(asyncHandler(async (request, response, next) => {
        const current = await adminSessionFromCookie(store, config, request.headers.cookie);
        if (!current) throw new HttpError(401, "管理员登录已过期，请重新登录。", "admin_required");
        response.locals.admin = current.session;
        response.locals.adminToken = current.token;
        next();
    }));

    router.get("/session", asyncHandler(async (_request, response) => {
        const session = response.locals.admin as { expiresAt: number } | undefined;
        const settings = await store.settings();
        response.json({ admin: true, username: settings.admin.username, expiresAt: session?.expiresAt ?? Date.now() });
    }));

    router.get("/overview", asyncHandler(async (_request, response) => {
        const settings = await store.settings();
        const now = Date.now();
        const zone = settings.quotaPolicy.timezone;
        const dayStart = startOfDay(now, zone), weekStart = startOfWeek(now, zone);
        const [channels, clients, ledger] = await Promise.all([store.channels(), store.clients(), store.ledger()]);
        const today = usageTotals(ledger, dayStart, now), week = usageTotals(ledger, weekStart, now);
        const usageList = (totals: ReturnType<typeof usageTotals>) => hostedCapabilities.map((capability) => ({
            capability, units: totals.byCapability[capability].units, requests: totals.byCapability[capability].requests,
        }));
        response.json({
            version: config.version,
            uptimeSeconds: Math.floor((now - startedAt) / 1000),
            channels: {
                total: channels.channels.length,
                configured: channels.channels.reduce((sum, channel) => sum + channel.groups.filter((group) => group.apiKeyCipher).length, 0),
            },
            clients: { total: clients.length, activeToday: clients.filter((client) => client.lastSeenAt >= dayStart).length },
            usage: { today: usageList(today), week: usageList(week) },
            quotaWindow: store.quotaWindow(settings.quotaPolicy, now),
            recent: usageEvents(ledger, dayStart, 10).map(publicUsageEvent),
        });
    }));

    router.get("/channels", asyncHandler(async (_request, response) => {
        const [channels, publicChannels] = await Promise.all([store.channels(), store.publicChannels()]);
        response.json({ ok: true, channels: publicChannels, defaultModels: channels.defaultModels });
    }));

    router.put("/channels", asyncHandler(async (request, response) => {
        assertExpressSameOrigin(request);
        const body = request.body as { channels?: unknown; defaultModels?: unknown };
        if (!Array.isArray(body.channels)) throw new HttpError(400, "渠道列表格式不正确。", "invalid_channels");
        const channels = body.channels.map(parseChannel);
        const defaults = (body.defaultModels && typeof body.defaultModels === "object" ? body.defaultModels : {}) as Partial<Record<HostedCapability, string>>;
        const saved = await store.saveChannels(channels, defaults);
        const publicChannels = await store.publicChannels();
        await audit(store, "admin.channels", `保存 ${saved.channels.length} 个渠道`, resolveClientIp(request, config.trustProxy));
        response.json({ ok: true, channels: publicChannels, defaultModels: saved.defaultModels });
    }));

    router.post("/channels/test", asyncHandler(async (request, response) => {
        assertExpressSameOrigin(request);
        const body = request.body as { baseUrl?: unknown; apiKey?: unknown; channelId?: unknown; groupId?: unknown };
        const stored = await store.channels();
        const channel = stored.channels.find((item) => item.id === body.channelId);
        const group = channel?.groups.find((item) => item.id === body.groupId) ?? channel?.groups[0];
        const baseUrl = normalizeBaseUrl(String(body.baseUrl ?? channel?.baseUrl ?? ""));
        const apiKey = String(body.apiKey ?? "").trim() || (group ? decryptSecret(config.channelKey, group.apiKeyCipher) : "");
        if (!apiKey) throw new HttpError(400, "请先填写 API Key。", "missing_api_key");
        const models = await fetchUpstreamModels(baseUrl, apiKey);
        response.json({ ok: true, models });
    }));

    router.get("/quota-policy", asyncHandler(async (_request, response) => {
        const settings = await store.settings();
        response.json({ policy: settings.quotaPolicy, window: store.quotaWindow(settings.quotaPolicy) });
    }));

    router.put("/quota-policy", asyncHandler(async (request, response) => {
        assertExpressSameOrigin(request);
        const body = request.body as { policy?: unknown };
        const policy = parseQuotaPolicy(body.policy);
        const settings = await store.updateQuotaPolicy(policy);
        await audit(store, "admin.quota", "更新额度策略", resolveClientIp(request, config.trustProxy));
        response.json({ ok: true, policy: settings.quotaPolicy, window: store.quotaWindow(settings.quotaPolicy) });
    }));

    return router;
}

function parseChannel(input: unknown): ModelChannel {
    if (!input || typeof input !== "object") throw new HttpError(400, "渠道格式不正确。", "invalid_channel");
    const value = input as Record<string, unknown>;
    if (typeof value.name !== "string" || typeof value.baseUrl !== "string" || !Array.isArray(value.groups)) {
        throw new HttpError(400, "渠道需要名称、地址和分组。", "invalid_channel");
    }
    return {
        id: typeof value.id === "string" ? value.id : "",
        name: value.name,
        baseUrl: value.baseUrl,
        groups: value.groups.map((item) => parseGroup(item)),
    };
}

function parseGroup(input: unknown): ModelChannel["groups"][number] {
    if (!input || typeof input !== "object") throw new HttpError(400, "渠道分组格式不正确。", "invalid_channel");
    const value = input as Record<string, unknown>;
    if (!Array.isArray(value.models)) throw new HttpError(400, "渠道分组需要模型列表。", "invalid_channel");
    return {
        id: typeof value.id === "string" ? value.id : "",
        name: typeof value.name === "string" ? value.name : "默认分组",
        apiKey: typeof value.apiKey === "string" ? value.apiKey : "",
        hasApiKey: typeof value.hasApiKey === "boolean" ? value.hasApiKey : undefined,
        models: value.models.map((model) => parseModel(model)),
    };
}

function parseModel(input: unknown): ModelChannel["groups"][number]["models"][number] {
    if (!input || typeof input !== "object") throw new HttpError(400, "模型格式不正确。", "invalid_channel");
    const value = input as Record<string, unknown>;
    const capability = modelCapabilities.find((item) => item === value.capability);
    if (typeof value.name !== "string" || !capability) throw new HttpError(400, "模型需要名称和有效用途。", "invalid_channel");
    return {
        name: value.name,
        capability,
        ...(typeof value.scriptId === "string" && value.scriptId.trim() ? { scriptId: value.scriptId.trim() } : {}),
        ...(value.agentSettings && typeof value.agentSettings === "object" ? { agentSettings: value.agentSettings as ModelChannel["groups"][number]["models"][number]["agentSettings"] } : {}),
    };
}

function parseQuotaPolicy(input: unknown): HostedQuotaPolicy {
    if (!input || typeof input !== "object") throw new HttpError(400, "额度策略格式不正确。", "invalid_quota_policy");
    const value = input as Record<string, unknown>;
    const timezone = String(value.timezone ?? "").trim();
    if (!timezone || !isValidTimeZone(timezone)) throw new HttpError(400, "时区格式不正确。", "invalid_timezone");
    const capabilities = value.capabilities;
    if (!capabilities || typeof capabilities !== "object") throw new HttpError(400, "额度策略缺少各用途的限额。", "invalid_quota_policy");
    return {
        timezone,
        capabilities: capabilities as HostedQuotaPolicy["capabilities"],
        adminExempt: value.adminExempt !== false,
        refundOnFailure: value.refundOnFailure !== false,
    };
}

async function fetchUpstreamModels(baseUrl: string, apiKey: string) {
    const root = baseUrl.replace(/\/+$/, "");
    const candidates = root.endsWith("/v1") ? [`${root}/models`] : [`${root}/v1/models`, `${root}/models`];
    let lastError = "";
    for (const url of candidates) {
        try {
            const response = await fetch(url, {
                headers: { authorization: `Bearer ${apiKey}`, "x-goog-api-key": apiKey, accept: "application/json" },
                signal: AbortSignal.timeout(15_000),
            });
            if (!response.ok) {
                lastError = `上游返回 ${response.status}`;
                continue;
            }
            const data = await response.json() as { data?: unknown[]; models?: unknown[] };
            const list = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
            const names = list.map((item) => {
                if (typeof item === "string") return item;
                if (!item || typeof item !== "object") return "";
                const record = item as Record<string, unknown>;
                return typeof record.id === "string" ? record.id : typeof record.name === "string" ? record.name : "";
            }).map((name) => name.replace(/^models\//i, "").trim()).filter(Boolean);
            return Array.from(new Set(names)).slice(0, 500);
        } catch (error) {
            lastError = error instanceof Error ? error.message : "请求失败";
        }
    }
    throw new HttpError(502, `无法读取模型列表：${lastError || "上游不可达"}`, "channel_test_failed");
}

function publicUsageEvent(event: ReturnType<typeof usageEvents>[number]) {
    return {
        id: event.id, capability: event.capability, model: event.model, endpoint: event.endpoint,
        units: event.units, state: event.state, upstreamStatus: event.upstreamStatus,
        createdAt: event.createdAt, settledAt: event.settledAt,
    };
}

async function audit(store: HostedStore, action: string, detail: string, ip: string) {
    const settings = await store.settings();
    const entry: Omit<HostedAuditEntry, "at"> = { actor: settings.admin.username, action, detail, ip };
    await store.audit(entry);
}
