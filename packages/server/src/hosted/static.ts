import { existsSync } from "node:fs";
import path from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { HostedConfig } from "./config.js";
import { hostedRuntimeConfig } from "./config.js";

/** 托管入口直接复用 apps/web 的构建产物；找不到页面时给出明确的部署提示。 */
export function mountWeb(app: Express, config: HostedConfig) {
    const indexFile = path.join(config.webDirectory, "index.html");
    if (!existsSync(indexFile)) {
        throw new Error(`找不到网页构建产物：${indexFile}。请先运行 pnpm build:web，或用 --web-dir 指向 dist 目录。`);
    }
    app.get("/config.js", (_request, response) => {
        response.type("application/javascript");
        response.setHeader("Cache-Control", "no-store");
        response.send(configScript(hostedRuntimeConfig(config)));
    });
    app.use(express.static(config.webDirectory, {
        index: false,
        setHeaders(response, filePath) {
            const relative = path.relative(config.webDirectory, filePath);
            response.setHeader("Cache-Control", relative.startsWith(`assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache");
        },
    }));
    app.use((request: Request, response: Response, next: NextFunction) => {
        if (request.method !== "GET" && request.method !== "HEAD") return next();
        if (request.path === "/api" || request.path.startsWith("/api/")) return next();
        response.setHeader("Cache-Control", "no-cache");
        response.sendFile(indexFile);
    });
}

function configScript(value: Record<string, string>) {
    // config.js 以 JS 返回，仍然转义 <，避免任何部署方式把它当内联脚本解析。
    return `window.__RUNTIME_CONFIG__ = Object.assign(window.__RUNTIME_CONFIG__ || {}, ${JSON.stringify(value).replace(/</g, "\\u003c")});\n`;
}
