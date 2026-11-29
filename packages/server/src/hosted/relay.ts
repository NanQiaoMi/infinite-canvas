import { randomUUID } from "node:crypto";
import { logger } from "../utils/logger.js";
import type { HostedConfig } from "./config.js";
import { adminTokenFromCookie, clientFromCookie } from "./identity.js";
import { HttpError, jsonResponse } from "./http.js";
import { quotaStatusFor, reserveQuota, settleQuota } from "./quota.js";
import { assertPublicHost, decryptSecret, isUrlUnderBase, RateLimiter, rewriteUrlForDocker } from "./security.js";
import type { HostedStore } from "./store.js";
import type { HostedCapability, HostedQuotaStatus, RelayChannel, RelayChannelGroup, StoredChannel } from "./types.js";
import { handleCompatRequest, isCompatTarget, type CompatChannel } from "./upstream-compat.js";

const CAPABILITY_LABELS: Record<HostedCapability, string> = { image: "图片", video: "视频", text: "文本", audio: "音频" };

const HOP_BY_HOP_HEADERS = new Set([
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "http2-settings",
]);

const STRIP_REQUEST_HEADERS = new Set([
    ...HOP_BY_HOP_HEADERS, "host", "cookie", "authorization", "x-goog-api-key", "x-api-key", "content-length", "origin", "referer",
    "accept-encoding", "x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "x-real-ip",
]);

const PASSTHROUGH_RESPONSE_HEADERS = ["content-type", "content-disposition", "cache-control", "etag", "last-modified", "accept-ranges", "content-range", "content-language"];
const MEDIA_MAX_BYTES = 512 * 1024 * 1024;
const MEDIA_REDIRECT_LIMIT = 3;

export type RelayContext = { ip: string };

type RequestInfo = { capability: HostedCapability; units: number; model: string };

export function createRelayHandler(store: HostedStore, config: HostedConfig) {
    const relayLimiter = new RateLimiter(60_000, 120);
    return async (request: Request, context: RelayContext, bodyBytes: Uint8Array | null): Promise<Response> => {
        const rawTarget = new URL(request.url).searchParams.get("url");
        if (!rawTarget) throw new HttpError(400, "缺少 url 参数", "relay_missing_url");
        let target: URL;
        try { target = new URL(rawTarget); }
        catch { throw new HttpError(400, "目标地址不合法", "relay_invalid_url"); }
        if (target.protocol !== "http:" && target.protocol !== "https:") throw new HttpError(400, "仅支持 http(s) 目标地址", "relay_invalid_protocol");
        if (target.username || target.href.slice(target.protocol.length + 2).split(/[/?#]/, 1)[0].includes("@")) throw new HttpError(400, "目标地址不合法", "relay_invalid_url");
        target = rewriteUrlForDocker(target);

        const method = request.method.toUpperCase();
        if (method === "CONNECT" || method === "TRACE") throw new HttpError(405, "不支持的请求方法", "method_not_allowed");

        const channels = channelsForRelay((await store.channels()).channels, config.channelKey);
        let channel = findChannelForTarget(channels, target);
        // 兼容层需要覆盖渠道 Base URL 之外的同源别名（/health、/api/queue/status 等），按 origin 兜底匹配。
        if (!channel && isCompatTarget(target)) channel = channels.find((item) => safeOrigin(item.baseUrl) === target.origin) ?? null;
        if (!channel) return handleMediaRelay(store, config, relayLimiter, request, context, target, method, channels);

        const client = await clientFromCookie(store, config, request.headers.get("cookie"));
        if (!client) throw new HttpError(401, "会话已失效，请刷新页面后重试", "session_required");
        if (client.blocked) throw new HttpError(403, "当前访问已被管理员封禁", "client_blocked");
        if (!relayLimiter.take(client.id)) throw new HttpError(429, "请求过于频繁，请稍后再试", "rate_limited");

        const hasBody = method === "POST" || method === "PUT" || method === "PATCH";
        const info = await parseRequestInfo(method, target, hasBody ? bodyBytes : null, request.headers.get("content-type"), channel);
        if (info.model && channel.models.length > 0 && !channel.models.some((model) => model.name === info.model)) {
            throw new HttpError(400, `模型 ${info.model} 未在渠道中配置`, "model_not_available");
        }

        const group = selectGroup(channel, info.model);
        if (!group) throw new HttpError(502, "渠道未配置 API Key，请联系管理员", "channel_key_missing");
        if (!group.apiKey) throw new HttpError(502, "渠道未配置 API Key，请联系管理员", "channel_key_missing");

        const policy = (await store.settings()).quotaPolicy;
        const adminExempt = policy.adminExempt && await isAdminRequest(store, config, request);
        let eventId: number | null = null;
        if (info.units > 0 && !adminExempt) {
            const { reservation, status } = await store.updateLedger((ledger) => {
                const result = reserveQuota(ledger, policy, {
                    clientId: client.id, ip: context.ip, fingerprint: client.fingerprint,
                    capability: info.capability, model: info.model, endpoint: target.pathname, units: info.units,
                }, Date.now(), adminExempt);
                return { reservation: result, status: quotaStatusFor(ledger, policy, client.id, Date.now(), adminExempt) };
            });
            if (!reservation.ok) return quotaExceededResponse(reservation, status, info.capability);
            eventId = reservation.eventId;
        }

        const settle = async (success: boolean, upstreamStatus: number | null) => {
            if (eventId === null) return quotaStatusFor(await store.ledger(), policy, client.id, Date.now(), adminExempt);
            return store.updateLedger((ledger) => {
                settleQuota(ledger, eventId!, { success, upstreamStatus, refund: policy.refundOnFailure });
                return quotaStatusFor(ledger, policy, client.id, Date.now(), adminExempt);
            });
        };

        // 上游若只支持 /api/image-tasks，先把请求体交给兼容层重放。
        if (isCompatTarget(target)) {
            try {
                const response = await handleCompatRequest(compatChannel(channel, group), request, target, bodyBytes, config.relayTimeoutMs);
                if (response) {
                    const status = await settle(response.ok, response.status);
                    const headers = new Headers(response.headers);
                    applyQuotaHeaders(headers, status, info.capability);
                    return new Response(response.body, { status: response.status, headers });
                }
            } catch (error) {
                await settle(false, null);
                throw error;
            }
        }

        const tryResponsesFallback = async (originalError?: unknown): Promise<Response | null> => {
            if (!target.pathname.endsWith("/responses") || method !== "POST" || !bodyBytes) return null;
            try {
                const fallbackTarget = new URL(target.toString().replace(/\/responses$/, "/chat/completions"));
                const parsedBody = JSON.parse(new TextDecoder().decode(bodyBytes)) as Record<string, unknown>;
                const chatBody = new TextEncoder().encode(JSON.stringify(translateResponsesToChatCompletions(parsedBody)));
                const fallbackResponse = await fetchUpstream(request, fallbackTarget, channel, group, method, chatBody, config, request.signal);
                if (fallbackResponse.status >= 200 && fallbackResponse.status < 300) return await adaptChatCompletionsResponse(fallbackResponse, Boolean(parsedBody.stream));
                await fallbackResponse.body?.cancel().catch(() => undefined);
            } catch (fallbackError) {
                logger.warn("responses 降级到 chat/completions 失败", { error: String(fallbackError), originalError: String(originalError) });
            }
            return null;
        };

        let upstream: Response;
        try {
            upstream = await fetchUpstream(request, target, channel, group, method, hasBody ? bodyBytes : null, config, request.signal);
        } catch (error) {
            const fallback = await tryResponsesFallback(error);
            if (fallback) upstream = fallback;
            else {
                await settle(false, null);
                if (error instanceof HttpError) throw error;
                if (request.signal.aborted) return new Response(null, { status: 499 });
                const message = error instanceof Error ? error.message : "unknown error";
                logger.warn("上游请求失败", { endpoint: target.pathname, message });
                throw new HttpError(502, `上游接口不可达：${message}`, "upstream_unreachable");
            }
        }

        // 上游不支持 /v1/responses 时自动降级为 /v1/chat/completions。
        if (upstream.status >= 400 && target.pathname.endsWith("/responses") && method === "POST" && bodyBytes) {
            const fallback = await tryResponsesFallback();
            if (fallback) {
                await upstream.body?.cancel().catch(() => undefined);
                upstream = fallback;
            }
        }

        const status = await settle(upstream.status >= 200 && upstream.status < 300, upstream.status);
        const headers = new Headers();
        for (const name of PASSTHROUGH_RESPONSE_HEADERS) {
            const value = upstream.headers.get(name);
            if (value) headers.set(name, value);
        }
        applyQuotaHeaders(headers, status, info.capability);

        if (upstream.status === 204 || upstream.status === 304 || !upstream.body) return new Response(null, { status: upstream.status, headers });
        if (method === "GET" && isVideoTaskQueryPath(target.pathname) && upstream.status >= 200 && upstream.status < 300) {
            return rewriteVideoTaskResponse(upstream, headers, target, channel);
        }
        request.signal.addEventListener("abort", () => void upstream.body?.cancel().catch(() => undefined), { once: true });
        return new Response(upstream.body, { status: upstream.status, headers });
    };
}

function channelsForRelay(channels: StoredChannel[], key: Buffer): RelayChannel[] {
    return channels.map((channel) => {
        const groups: RelayChannelGroup[] = channel.groups.map((group) => {
            let apiKey = "";
            try { apiKey = decryptSecret(key, group.apiKeyCipher); }
            catch { logger.warn("渠道密钥解密失败", { channelId: channel.id, groupId: group.id }); }
            return { id: group.id, name: group.name, apiKey, models: group.models };
        });
        return { id: channel.id, name: channel.name, baseUrl: channel.baseUrl, groups, models: groups.flatMap((group) => group.models) };
    });
}

function safeOrigin(baseUrl: string) {
    try { return new URL(baseUrl).origin; }
    catch { return ""; }
}

function findChannelForTarget(channels: RelayChannel[], target: URL) {
    let best: RelayChannel | null = null, bestLength = -1;
    for (const channel of channels) {
        if (isUrlUnderBase(target, channel.baseUrl) && channel.baseUrl.length > bestLength) {
            best = channel;
            bestLength = channel.baseUrl.length;
        }
    }
    return best;
}

function selectGroup(channel: RelayChannel, model: string) {
    if (model) {
        const matches = channel.groups.filter((group) => group.models.some((item) => item.name === model));
        return matches.find((group) => group.apiKey) ?? matches[0] ?? channel.groups.find((group) => group.apiKey) ?? channel.groups[0];
    }
    return channel.groups.find((group) => group.apiKey) ?? channel.groups[0];
}

function compatChannel(channel: RelayChannel, group: RelayChannelGroup): CompatChannel {
    return { id: `${channel.id}:${group.id}`, baseUrl: channel.baseUrl, apiKey: group.apiKey, models: group.models };
}

function isGeminiTarget(target: URL) {
    return /generativelanguage\.googleapis\.com|:generateContent|:streamGenerateContent|:predictLongRunning|\/v1beta\//i.test(target.href);
}

function injectAuth(headers: Headers, apiKey: string, target: URL) {
    if (!apiKey) return;
    headers.set("authorization", `Bearer ${apiKey}`);
    if (isGeminiTarget(target)) headers.set("x-goog-api-key", apiKey);
}

async function parseRequestInfo(method: string, target: URL, bodyBytes: Uint8Array | null, contentType: string | null, channel: RelayChannel): Promise<RequestInfo> {
    const path = target.pathname.toLowerCase();
    const counted = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
    let model = "", requestedCount = 1;
    let modalities: string[] = [];

    if (bodyBytes && bodyBytes.byteLength > 0 && contentType) {
        const normalizedType = contentType.toLowerCase();
        try {
            if (normalizedType.includes("application/json")) {
                const data = JSON.parse(new TextDecoder().decode(bodyBytes)) as Record<string, unknown>;
                if (data && typeof data === "object") {
                    if (typeof data.model === "string") model = data.model;
                    const countValue = data.n ?? data.count ?? data.num_images;
                    if (countValue !== undefined) requestedCount = Number(countValue) || 1;
                    const generationConfig = (data.generationConfig ?? data.generation_config) as Record<string, unknown> | undefined;
                    const modality = generationConfig?.responseModalities ?? generationConfig?.response_modalities;
                    if (Array.isArray(modality)) modalities = modality.map(String);
                }
            } else if (normalizedType.includes("multipart/form-data") || normalizedType.includes("application/x-www-form-urlencoded")) {
                const form = await new Response(bodyBytes as unknown as BodyInit, { headers: { "content-type": contentType } }).formData();
                const modelValue = form.get("model");
                if (typeof modelValue === "string") model = modelValue;
                const countValue = form.get("n");
                if (countValue !== null) requestedCount = Number(countValue) || 1;
            }
        } catch {
            // 请求体解析失败时交由上游返回原始错误；额度按默认单位计。
        }
    }

    if (!model) {
        const match = target.pathname.match(/\/models\/([^/:]+)/i);
        if (match) model = decodeURIComponent(match[1]);
    }
    model = model.replace(/^models\//i, "").trim();
    const knownCapability = channel.models.find((item) => item.name === model)?.capability;

    let capability: HostedCapability = "text";
    if (path.endsWith("/images/generations") || path.endsWith("/images/edits")) capability = "image";
    else if ((path.endsWith("/videos") || path.endsWith("/videos/generations")) && counted) capability = "video";
    else if (path.endsWith("/audio/speech")) capability = "audio";
    else if (path.endsWith("/responses") || path.endsWith("/chat/completions")) capability = "text";
    else if (path.includes(":predictlongrunning")) capability = "video";
    else if (path.includes(":generatecontent") || path.includes(":streamgeneratecontent")) {
        capability = modalities.some((value) => value.toUpperCase().includes("AUDIO")) ? "audio" : (knownCapability ?? "text");
    } else if (knownCapability) capability = knownCapability;

    let units = 1;
    if (!counted || path.includes("/tasks/") || path.includes("/queue/")) units = 0;
    else if (capability === "image") units = Math.max(1, Math.min(15, Math.floor(Math.abs(requestedCount) || 1)));
    return { capability, units, model };
}

function isVideoTaskQueryPath(pathname: string) {
    return /\/v1\/videos\/(?:generations\/)?[^/]+$/i.test(pathname);
}

function shouldRelayVideoMediaUrl(rawUrl: string, target: URL, channel: RelayChannel) {
    if (!/^https?:\/\//i.test(rawUrl)) return false;
    try {
        const parsed = new URL(rawUrl);
        return parsed.origin === target.origin || isUrlUnderBase(new URL(`${parsed.origin}${parsed.pathname}`), channel.baseUrl) || /\/v1\/media\//i.test(parsed.pathname);
    } catch {
        return false;
    }
}

function rewriteVideoMediaField(object: Record<string, unknown>, key: string, target: URL, channel: RelayChannel) {
    const value = object[key];
    if (typeof value === "string" && shouldRelayVideoMediaUrl(value, target, channel)) object[key] = `/api/relay?url=${encodeURIComponent(value)}`;
}

async function rewriteVideoTaskResponse(upstream: Response, headers: Headers, target: URL, channel: RelayChannel) {
    const contentType = (upstream.headers.get("content-type") || "").toLowerCase();
    const text = await upstream.text();
    if (!contentType.includes("application/json")) return new Response(text, { status: upstream.status, headers });
    try {
        const data = JSON.parse(text) as Record<string, unknown>;
        if (data && typeof data === "object") {
            for (const key of ["url", "video_url", "result_url"]) rewriteVideoMediaField(data, key, target, channel);
            for (const nestedKey of ["video", "result", "content"]) {
                const nested = data[nestedKey];
                if (nested && typeof nested === "object" && !Array.isArray(nested)) {
                    for (const key of ["url", "video_url", "result_url"]) rewriteVideoMediaField(nested as Record<string, unknown>, key, target, channel);
                }
            }
            return new Response(JSON.stringify(data), { status: upstream.status, headers });
        }
    } catch {
        // 非预期 JSON 时原样透传。
    }
    return new Response(text, { status: upstream.status, headers });
}

function buildUpstreamHeaders(request: Request, target: URL, apiKey: string) {
    const headers = new Headers();
    request.headers.forEach((value, key) => {
        const name = key.toLowerCase();
        if (STRIP_REQUEST_HEADERS.has(name)) return;
        headers.set(name, value);
    });
    injectAuth(headers, apiKey, target);
    return headers;
}

async function fetchUpstream(request: Request, target: URL, channel: RelayChannel, group: RelayChannelGroup, method: string, bodyBytes: Uint8Array | null, config: HostedConfig, signal: AbortSignal, redirects = 3): Promise<Response> {
    if (signal.aborted) return new Response(null, { status: 499 });
    const controller = new AbortController();
    const abort = () => controller.abort(new Error("client_aborted"));
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error("upstream_timeout")), config.relayTimeoutMs);
    try {
        const response = await fetch(target.toString(), {
            method,
            headers: buildUpstreamHeaders(request, target, group.apiKey),
            body: method === "GET" || method === "HEAD" ? undefined : (bodyBytes ?? undefined) as BodyInit | undefined,
            redirect: "manual",
            signal: controller.signal,
        });
        if (response.status >= 300 && response.status < 400 && redirects > 0) {
            const location = response.headers.get("location");
            if (location) {
                const next = new URL(location, target);
                if (!isUrlUnderBase(new URL(`${next.origin}${next.pathname}`), channel.baseUrl)) {
                    await response.body?.cancel().catch(() => undefined);
                    throw new HttpError(502, "上游重定向到未授权地址", "upstream_redirect_rejected");
                }
                await response.body?.cancel().catch(() => undefined);
                return await fetchUpstream(request, next, channel, group, method, bodyBytes, config, signal, redirects - 1);
            }
        }
        return response;
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
    }
}

async function handleMediaRelay(store: HostedStore, config: HostedConfig, limiter: RateLimiter, request: Request, context: RelayContext, target: URL, method: string, channels: RelayChannel[]): Promise<Response> {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(403, "该地址不在管理员配置的渠道范围内", "relay_target_not_allowed");

    const client = await clientFromCookie(store, config, request.headers.get("cookie"));
    if (!client) throw new HttpError(401, "会话已失效，请刷新页面后重试", "session_required");
    if (client.blocked) throw new HttpError(403, "当前访问已被管理员封禁", "client_blocked");
    if (!limiter.take(client.id)) throw new HttpError(429, "请求过于频繁，请稍后再试", "rate_limited");

    const trustedChannel = channels.find((channel) => safeOrigin(channel.baseUrl) === target.origin);
    const trustedGroup = trustedChannel?.groups.find((group) => group.apiKey);
    let current = target;
    let response: Response | null = null;
    for (let hop = 0; hop <= MEDIA_REDIRECT_LIMIT; hop += 1) {
        if (!trustedChannel) {
            if (current.protocol !== "https:") throw new HttpError(403, "媒体资源仅允许 https 地址", "relay_media_https_only");
            try { assertPublicHost(current.hostname); }
            catch { throw new HttpError(403, "媒体地址不可访问", "relay_media_blocked"); }
        }
        const mediaHeaders = new Headers({ "user-agent": request.headers.get("user-agent") || "infinite-canvas" });
        if (trustedGroup) injectAuth(mediaHeaders, trustedGroup.apiKey, current);
        response = await fetch(current.toString(), {
            method, redirect: "manual", signal: AbortSignal.timeout(config.relayMediaTimeoutMs), headers: mediaHeaders,
        });
        if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get("location");
            if (!location) break;
            const next = new URL(location, current);
            await response.body?.cancel().catch(() => undefined);
            current = next;
            continue;
        }
        break;
    }
    if (!response) throw new HttpError(502, "媒体地址不可达", "media_unreachable");

    const headers = new Headers();
    for (const name of PASSTHROUGH_RESPONSE_HEADERS) {
        const value = response.headers.get(name);
        if (value) headers.set(name, value);
    }
    if (response.status >= 200 && response.status < 300) {
        const contentType = (response.headers.get("content-type") || "").toLowerCase();
        const allowed = !contentType || /^(image|video|audio)\//.test(contentType) || /^application\/(octet-stream|pdf)/.test(contentType);
        if (!allowed) throw new HttpError(502, "媒体地址返回了不支持的内容类型", "media_type_rejected");
        const declaredLength = Number(response.headers.get("content-length") || "0");
        if (declaredLength > MEDIA_MAX_BYTES) throw new HttpError(502, "媒体文件超过大小限制", "media_too_large");
    }
    if (response.status === 204 || response.status === 304 || !response.body) return new Response(null, { status: response.status, headers });
    const body = method === "HEAD" ? null : limitStream(response.body, MEDIA_MAX_BYTES);
    return new Response(body, { status: response.status, headers });
}

function limitStream(body: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
    let total = 0;
    return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
            total += chunk.byteLength;
            if (total > maxBytes) {
                controller.error(new Error("media_too_large"));
                return;
            }
            controller.enqueue(chunk);
        },
    }));
}

function applyQuotaHeaders(headers: Headers, status: HostedQuotaStatus, capability: HostedCapability) {
    for (const [name, value] of quotaHeaderEntries(status, capability)) headers.set(name, value);
}

function quotaHeaderEntries(status: HostedQuotaStatus, capability: HostedCapability): Array<[string, string]> {
    const usage = status.capabilities[capability];
    return [
        [`x-quota-${capability}-daily-used`, String(usage.dailyUsed)],
        [`x-quota-${capability}-daily-limit`, String(usage.dailyLimit)],
        [`x-quota-${capability}-weekly-used`, String(usage.weeklyUsed)],
        [`x-quota-${capability}-weekly-limit`, String(usage.weeklyLimit)],
        ["x-quota-daily-reset-at", status.dailyResetAt],
        ["x-quota-weekly-reset-at", status.weeklyResetAt],
    ];
}

type QuotaFailure = { ok: false; scope: "daily" | "weekly" | "ip_daily" | "ip_weekly"; limit: number; used: number; units: number; resetsAt: string };

function quotaExceededResponse(failure: QuotaFailure, status: HostedQuotaStatus, capability: HostedCapability) {
    const usage = status.capabilities[capability];
    const headers = new Headers();
    applyQuotaHeaders(headers, status, capability);
    const daily = failure.scope === "daily" || failure.scope === "ip_daily";
    const dimension = failure.scope.startsWith("ip_") ? "ip" : "client";
    const windowLabel = daily ? "今日" : "本周";
    const message = `${windowLabel}${CAPABILITY_LABELS[capability]}额度已用完（${failure.used}/${failure.limit}），将于 ${failure.resetsAt} 重置`;
    return jsonResponse({
        error: message, code: "quota_exceeded", scope: failure.scope, capability, dimension,
        quota: { ...usage, dailyResetAt: status.dailyResetAt, weeklyResetAt: status.weeklyResetAt },
    }, 429, headers);
}

async function isAdminRequest(store: HostedStore, config: HostedConfig, request: Request) {
    const token = adminTokenFromCookie(request.headers.get("cookie"), config);
    return Boolean(token && await store.adminSession(token));
}

export function translateResponsesToChatCompletions(body: Record<string, unknown>): Record<string, unknown> {
    const messages: Array<Record<string, unknown>> = [];
    if (Array.isArray(body.input)) {
        for (const item of body.input) {
            if (!item || typeof item !== "object") continue;
            const record = item as Record<string, unknown>;
            if (record.type === "function_call") {
                messages.push({
                    role: "assistant",
                    tool_calls: [{
                        id: record.call_id || record.id || `call_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
                        type: "function",
                        function: {
                            name: record.name || "",
                            arguments: typeof record.arguments === "string" ? record.arguments : JSON.stringify(record.arguments || {}),
                        },
                    }],
                });
            } else if (record.type === "function_call_output") {
                messages.push({ role: "tool", tool_call_id: record.call_id || record.id || "", content: typeof record.output === "string" ? record.output : JSON.stringify(record.output ?? "") });
            } else if (record.role) {
                let content = record.content;
                if (Array.isArray(content)) {
                    content = content.map((part) => {
                        if (part && typeof part === "object") {
                            const value = part as Record<string, unknown>;
                            if (value.type === "input_text" && typeof value.text === "string") return { type: "text", text: value.text };
                            if (value.type === "input_image" && typeof value.image_url === "string") return { type: "image_url", image_url: { url: value.image_url } };
                        }
                        return part;
                    });
                }
                messages.push({ role: record.role, content });
            }
        }
    } else if (Array.isArray(body.messages)) {
        messages.push(...(body.messages as Array<Record<string, unknown>>));
    }

    const result: Record<string, unknown> = { model: body.model, messages, stream: body.stream ?? false };
    if (body.temperature !== undefined) result.temperature = body.temperature;
    if (body.top_p !== undefined) result.top_p = body.top_p;
    if (body.max_tokens !== undefined) result.max_tokens = body.max_tokens;

    if (Array.isArray(body.tools) && body.tools.length > 0) {
        result.tools = body.tools.map((tool) => {
            if (tool && typeof tool === "object") {
                const record = tool as Record<string, unknown>;
                if (record.function && typeof record.function === "object") return record;
                return {
                    type: "function",
                    function: {
                        name: record.name, description: record.description, parameters: record.parameters,
                        ...(record.strict !== undefined ? { strict: record.strict } : {}),
                    },
                };
            }
            return tool;
        });
        if (body.tool_choice !== undefined) result.tool_choice = body.tool_choice;
    }
    return result;
}

function adaptChatCompletionsStream(inputStream: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
    const reader = inputStream.getReader();
    const decoder = new TextDecoder(), encoder = new TextEncoder();
    let buffer = "", accumulatedText = "";
    const toolCallsMap = new Map<number, { id: string; name: string; arguments: string }>();

    function processLine(trimmed: string, controller: ReadableStreamDefaultController<Uint8Array>) {
        if (!trimmed || !trimmed.startsWith("data:")) return;
        const rawData = trimmed.slice(5).trim();
        if (!rawData || rawData === "[DONE]") return;
        try {
            const chunk = JSON.parse(rawData) as { choices?: Array<{ delta?: { content?: string; tool_calls?: Array<Record<string, any>> } }> };
            const delta = chunk.choices?.[0]?.delta;
            if (typeof delta?.content === "string" && delta.content) {
                accumulatedText += delta.content;
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: delta.content })}\n\n`));
            }
            if (Array.isArray(delta?.tool_calls)) {
                for (const call of delta.tool_calls) {
                    const index = typeof call.index === "number" ? call.index : toolCallsMap.size;
                    let existing = toolCallsMap.get(index);
                    if (!existing) {
                        existing = { id: call.id || "", name: call.function?.name || "", arguments: "" };
                        toolCallsMap.set(index, existing);
                    }
                    if (call.id) existing.id = call.id;
                    if (call.function?.name) existing.name = call.function.name;
                    if (call.function?.arguments) existing.arguments += call.function.arguments;
                }
            }
        } catch {
            // 忽略非 JSON 行。
        }
    }

    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) {
                        if (buffer.trim()) processLine(buffer.trim(), controller);
                        const toolCalls = Array.from(toolCallsMap.values()).filter((item) => item.name);
                        const completedPayload = {
                            type: "response.completed",
                            response: {
                                id: "resp_completed",
                                output: [
                                    ...(accumulatedText ? [{ type: "message", content: [{ type: "output_text", text: accumulatedText }] }] : []),
                                    ...toolCalls.map((item) => ({
                                        type: "function_call",
                                        call_id: item.id || `call_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
                                        name: item.name, arguments: item.arguments || "{}",
                                    })),
                                ],
                                output_text: accumulatedText,
                            },
                        };
                        controller.enqueue(encoder.encode(`data: ${JSON.stringify(completedPayload)}\n\n`));
                        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
                        controller.close();
                        return;
                    }
                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split(/\r?\n/);
                    buffer = lines.pop() ?? "";
                    for (const line of lines) processLine(line.trim(), controller);
                }
            } catch (error) {
                controller.error(error);
            }
        },
        cancel(reason) {
            return reader.cancel(reason);
        },
    });
}

async function adaptChatCompletionsResponse(response: Response, stream: boolean): Promise<Response> {
    const headers = new Headers(response.headers);
    if (stream && response.body) {
        headers.set("content-type", "text/event-stream; charset=utf-8");
        return new Response(adaptChatCompletionsStream(response.body), { status: response.status, headers });
    }
    const text = await response.text();
    try {
        const chatData = JSON.parse(text) as Record<string, unknown>;
        const choice = (Array.isArray(chatData.choices) ? chatData.choices[0] : undefined) as Record<string, unknown> | undefined;
        const message = (choice?.message || {}) as Record<string, unknown>;
        const content = typeof message.content === "string" ? message.content : "";
        const rawToolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
        const toolCalls = rawToolCalls.map((call: any) => ({
            type: "function_call",
            call_id: call.id || `call_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
            name: call.function?.name || "",
            arguments: typeof call.function?.arguments === "string" ? call.function.arguments : JSON.stringify(call.function?.arguments || {}),
        }));
        const payload = {
            id: typeof chatData.id === "string" ? chatData.id : "resp_compat",
            output: [...(content ? [{ type: "message", content: [{ type: "output_text", text: content }] }] : []), ...toolCalls],
            output_text: content,
        };
        headers.set("content-type", "application/json; charset=utf-8");
        return new Response(JSON.stringify(payload), { status: response.status, headers });
    } catch {
        return new Response(text, { status: response.status, headers: response.headers });
    }
}
