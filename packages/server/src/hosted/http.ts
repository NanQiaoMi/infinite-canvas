import type { NextFunction, Request as ExpressRequest, RequestHandler, Response as ExpressResponse } from "express";

/** 服务端模式统一的 HTTP 错误；status 直接作为响应码。 */
export class HttpError extends Error {
    constructor(readonly status: number, message: string, readonly code?: string, readonly extra?: Record<string, unknown>) {
        super(message);
        this.name = "HttpError";
    }
}

export function jsonResponse(value: unknown, status = 200, headers?: HeadersInit) {
    return Response.json(value, { status, headers });
}

export function errorResponse(error: unknown) {
    if (error instanceof HttpError) {
        return jsonResponse({ error: error.message, ...(error.code && { code: error.code }), ...error.extra }, error.status);
    }
    if (error instanceof Error && error.name === "AbortError") return jsonResponse({ error: "请求已取消。" }, 499);
    return jsonResponse({ error: "服务暂时不可用，请稍后重试。" }, 500);
}

export function parseCookies(header: string | null | undefined): Record<string, string> {
    const cookies: Record<string, string> = {};
    for (const part of header?.split(";") ?? []) {
        const index = part.indexOf("=");
        if (index <= 0) continue;
        const name = part.slice(0, index).trim();
        if (!name || name in cookies) continue;
        try { cookies[name] = decodeURIComponent(part.slice(index + 1).trim()); }
        catch { cookies[name] = part.slice(index + 1).trim(); }
    }
    return cookies;
}

export function serializeCookie(name: string, value: string, options: { maxAge?: number; expires?: Date; secure?: boolean; httpOnly?: boolean; sameSite?: "Strict" | "Lax" | "None"; path?: string } = {}) {
    const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? "/"}`];
    if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
    if (options.expires) parts.push(`Expires=${options.expires.toUTCString()}`);
    if (options.httpOnly !== false) parts.push("HttpOnly");
    if (options.secure) parts.push("Secure");
    parts.push(`SameSite=${options.sameSite ?? "Lax"}`);
    return parts.join("; ");
}

export function isSecureRequest(request: Request) {
    return new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
}

/** 只允许同源页面发起会改变状态的请求，挡住跨站表单和简单请求。 */
export function assertSameOrigin(request: Request) {
    const origin = request.headers.get("origin");
    if (!origin) return;
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    if (!host) throw new HttpError(403, "无法确认请求来源。");
    let originHost: string;
    try { originHost = new URL(origin).host; }
    catch { throw new HttpError(403, "无法确认请求来源。"); }
    if (originHost !== host) throw new HttpError(403, "跨站请求已被拒绝。");
}

export async function readJsonBody<T>(request: Request): Promise<T> {
    const text = await request.text();
    if (!text.trim()) return {} as T;
    try { return JSON.parse(text) as T; }
    catch { throw new HttpError(400, "请求内容不是有效的 JSON。"); }
}

export function requestUrl(request: Request) {
    return new URL(request.url);
}

export function asyncHandler(handler: (request: ExpressRequest, response: ExpressResponse, next: NextFunction) => Promise<unknown> | unknown): RequestHandler {
    return (request, response, next: NextFunction) => {
        Promise.resolve(handler(request, response, next)).catch(next);
    };
}

/** Express 侧的来源校验，用于登录与指纹登记这类状态变更请求。 */
export function assertExpressSameOrigin(request: ExpressRequest) {
    const origin = request.headers.origin;
    if (!origin) return;
    const host = request.headers["x-forwarded-host"] ?? request.headers.host;
    if (!host) throw new HttpError(403, "无法确认请求来源。");
    try {
        if (new URL(origin).host !== host) throw new HttpError(403, "跨站请求已被拒绝。");
    } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(403, "无法确认请求来源。");
    }
}

export function isSecureExpressRequest(request: ExpressRequest) {
    return request.protocol === "https" || request.headers["x-forwarded-proto"] === "https";
}

/** 反向代理后按部署配置决定是否信任转发头。 */
export function resolveClientIp(request: ExpressRequest, trustProxy: boolean) {
    const forwarded = trustProxy
        ? request.headers["cf-connecting-ip"] ?? request.headers["x-real-ip"] ?? request.headers["x-forwarded-for"]
        : undefined;
    const value = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    return normalizeIp(value?.split(",")[0]?.trim() || request.socket.remoteAddress || "unknown");
}

export function normalizeIp(ip: string) {
    const value = ip.trim();
    if (value.startsWith("::ffff:")) return value.slice(7);
    if (value === "::1") return "127.0.0.1";
    return value;
}

/** Express 的客户端断开信号，供 Relay 主动取消上游请求。 */
export function expressRequestSignal(response: ExpressResponse) {
    const controller = new AbortController();
    response.on("close", () => {
        if (!response.writableEnded) controller.abort();
    });
    return controller.signal;
}

/** 把 Relay 的 Fetch Response 原样写回 Express，包括 SSE 与流式媒体。 */
export async function pipeFetchResponse(response: Response, target: ExpressResponse) {
    target.status(response.status);
    response.headers.forEach((value, name) => {
        if (name === "content-encoding" || name === "content-length" || name === "transfer-encoding") return;
        try { target.setHeader(name, value); }
        catch { /* 某些上游响应头 Node 不接受，跳过即可。 */ }
    });
    if (!response.body) return void target.end();
    target.flushHeaders();
    const reader = response.body.getReader();
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!target.write(Buffer.from(value))) await new Promise<void>((resolve) => target.once("drain", resolve));
        }
        target.end();
    } catch (error) {
        if ((error as Error).name === "AbortError") return void target.end();
        target.destroy(error as Error);
    } finally {
        reader.releaseLock();
    }
}
