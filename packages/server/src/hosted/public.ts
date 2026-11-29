import { Router } from "express";
import type { HostedConfig } from "./config.js";
import { asyncHandler, assertExpressSameOrigin, HttpError, isSecureExpressRequest, resolveClientIp } from "./http.js";
import { adminTokenFromCookie, clientCookie, clientFromCookie, identifyClient } from "./identity.js";
import { RateLimiter } from "./security.js";
import type { HostedStore } from "./store.js";
import type { HostedQuotaPolicy, HostedQuotaStatus } from "./types.js";

export function createPublicRouter(store: HostedStore, config: HostedConfig, startedAt: number) {
    const router = Router();
    const fingerprintLimiter = new RateLimiter(60_000, 30);
    const quotaLimiter = new RateLimiter(60_000, 240);

    router.get("/health", (_request, response) => {
        response.json({
            status: "ok", serverMode: true, version: config.version,
            uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000), timestamp: Math.floor(Date.now() / 1000),
        });
    });

    router.get("/bootstrap", asyncHandler(async (request, response) => {
        const [settings, channels, admin] = await Promise.all([
            store.settings(),
            store.channels(),
            isAdminRequest(store, config, request.headers.cookie),
        ]);
        const client = await clientFromCookie(store, config, request.headers.cookie);
        const exempt = admin && settings.quotaPolicy.adminExempt;
        const quota = client ? await store.quotaStatus(client.id, settings.quotaPolicy, exempt) : null;
        response.json({
            serverMode: true,
            version: config.version,
            channels: await store.publicChannels(),
            defaultModels: channels.defaultModels,
            quotaPolicy: publicQuotaPolicy(settings.quotaPolicy),
            quota,
            publicSettings: settings.publicSettings,
            features: { gif: true, asyncImages: true },
            admin,
        });
    }));

    router.post("/session/fingerprint", asyncHandler(async (request, response) => {
        assertExpressSameOrigin(request);
        const ip = resolveClientIp(request, config.trustProxy);
        if (!fingerprintLimiter.take(ip)) throw new HttpError(429, "请求过于频繁，请稍后再试", "rate_limited");
        const payload = request.body as { fingerprint?: unknown; visitorId?: unknown; source?: unknown; ua?: unknown };
        const fingerprint = String(payload.fingerprint ?? payload.visitorId ?? "").trim();
        if (fingerprint.length < 8 || fingerprint.length > 256) throw new HttpError(400, "浏览器指纹格式不正确。", "invalid_fingerprint");
        const settings = await store.settings();
        const client = await identifyClient(store, config, request.headers.cookie, {
            fingerprint,
            fingerprintSource: payload.source === "fingerprintjs" ? "fingerprintjs" : "builtin",
            userAgent: String(request.headers["user-agent"] ?? payload.ua ?? ""),
            ip,
        });
        const admin = await isAdminRequest(store, config, request.headers.cookie);
        const quota = await store.quotaStatus(client.id, settings.quotaPolicy, admin && settings.quotaPolicy.adminExempt);
        response.setHeader("Set-Cookie", clientCookie(client.id, config, isSecureExpressRequest(request)));
        response.json({ serverMode: true, clientId: client.id, blocked: client.blocked, quota, publicSettings: settings.publicSettings });
    }));

    router.get("/quota", asyncHandler(async (request, response) => {
        const ip = resolveClientIp(request, config.trustProxy);
        if (!quotaLimiter.take(ip)) throw new HttpError(429, "请求过于频繁，请稍后再试", "rate_limited");
        const client = await clientFromCookie(store, config, request.headers.cookie);
        if (!client) throw new HttpError(401, "会话已失效，请刷新页面后重试", "session_required");
        const settings = await store.settings();
        const admin = await isAdminRequest(store, config, request.headers.cookie);
        const quota = await store.quotaStatus(client.id, settings.quotaPolicy, admin && settings.quotaPolicy.adminExempt);
        response.json({ quota, blocked: client.blocked, publicSettings: settings.publicSettings });
    }));

    return router;
}

async function isAdminRequest(store: HostedStore, config: HostedConfig, cookieHeader: string | undefined) {
    const token = adminTokenFromCookie(cookieHeader, config);
    return Boolean(token && await store.adminSession(token));
}

/** 公开策略只暴露前端展示所需字段，不包含管理员豁免等内部开关之外的信息。 */
function publicQuotaPolicy(policy: HostedQuotaPolicy) {
    return { timezone: policy.timezone, capabilities: policy.capabilities, adminExempt: policy.adminExempt, refundOnFailure: policy.refundOnFailure };
}

export type { HostedQuotaStatus };
