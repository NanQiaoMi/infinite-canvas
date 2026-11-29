import express, { type NextFunction, type Request, type Response } from "express";
import { logger } from "../utils/logger.js";
import { createAdminRouter } from "./admin.js";
import type { HostedConfig } from "./config.js";
import {
    asyncHandler, errorResponse, expressRequestSignal, HttpError, pipeFetchResponse, resolveClientIp,
} from "./http.js";
import { createPublicRouter } from "./public.js";
import { createRelayHandler } from "./relay.js";
import { mountWeb } from "./static.js";
import type { HostedStore } from "./store.js";

export function createHostedApp(config: HostedConfig, store: HostedStore) {
    const startedAt = Date.now();
    const app = express();
    app.disable("x-powered-by");
    app.set("trust proxy", config.trustProxy);

    app.use((request, response, next) => {
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
        response.setHeader("X-Frame-Options", "DENY");
        response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
        if (request.secure) response.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
        if (request.path === "/api" || request.path.startsWith("/api/")) response.setHeader("Cache-Control", "no-store");
        next();
    });

    const relay = createRelayHandler(store, config);
    app.all("/api/relay", express.raw({ type: () => true, limit: config.relayMaxBodyBytes }), asyncHandler(async (request, response) => {
        const signal = expressRequestSignal(response);
        const body = Buffer.isBuffer(request.body) ? request.body : undefined;
        const headers = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
            if (value === undefined) continue;
            headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
        const url = new URL(request.originalUrl, `${request.protocol}://${request.get("host") ?? "localhost"}`);
        const requestBody = body?.length && request.method !== "GET" && request.method !== "HEAD" ? body : undefined;
        const relayRequest = new Request(url, { method: request.method, headers, body: requestBody as BodyInit | undefined, signal });
        const result = await relay(relayRequest, { ip: resolveClientIp(request, config.trustProxy) }, requestBody ? new Uint8Array(requestBody) : null);
        await pipeFetchResponse(result, response);
    }));

    app.use("/api/admin", express.json({ limit: "2mb" }), createAdminRouter(store, config, startedAt));
    app.use("/api", express.json({ limit: "64kb" }), createPublicRouter(store, config, startedAt));

    mountWeb(app, config);

    app.use((request: Request, response: Response) => {
        if (request.path === "/api" || request.path.startsWith("/api/")) return void response.status(404).json({ error: "该操作不存在。" });
        response.status(404).json({ error: "页面不存在。" });
    });

    app.use((error: Error, request: Request, response: Response, _next: NextFunction) => {
        if (response.headersSent) return void response.end();
        if ((error as { type?: string }).type === "entity.too.large") {
            return void response.status(413).json({ error: "请求内容过大。" });
        }
        if (error instanceof SyntaxError && "body" in error) {
            return void response.status(400).json({ error: "请求内容不是有效的 JSON。" });
        }
        if (!(error instanceof HttpError)) logger.error("服务端模式请求失败", { path: request.path, method: request.method, error });
        const result = errorResponse(error);
        void result.text().then((text) => {
            response.status(result.status);
            result.headers.forEach((value, name) => response.setHeader(name, value));
            response.send(text);
        });
    });

    return app;
}
