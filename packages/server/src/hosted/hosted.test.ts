import assert from "node:assert/strict";
import test from "node:test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { startHostedServer, type HostedServer } from "./index.js";

const ADMIN_PASSWORD = "admin-test-credential";
const CHANNEL_KEY = "mock-secret-key";
const PNG = Buffer.from("PNG").toString("base64");
const GIF = Buffer.from("GIF89a").toString("base64");

type MockUpstream = {
    url: string;
    requests: Array<{ method: string; url: string; authorization: string; body: string }>;
    close: () => Promise<void>;
};

async function startMockUpstream(): Promise<MockUpstream> {
    const tasks = new Map<string, Record<string, unknown>>();
    const requests: MockUpstream["requests"] = [];
    let counter = 0;
    const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
        let body = "";
        for await (const chunk of request) body += chunk;
        requests.push({ method: request.method ?? "", url: request.url ?? "", authorization: String(request.headers.authorization ?? ""), body });
        const send = (status: number, payload: unknown) => {
            response.writeHead(status, { "content-type": "application/json" });
            response.end(JSON.stringify(payload));
        };
        if (request.headers.authorization !== `Bearer ${CHANNEL_KEY}`) return send(401, { error: "bad key" });
        if (request.method === "GET" && request.url === "/v1/models") return send(200, { data: [{ id: "gpt-image-2" }, { id: "mock-text" }] });
        if (request.method === "POST" && request.url === "/api/image-tasks/generations") {
            const payload = JSON.parse(body || "{}") as Record<string, unknown>;
            if (String(payload.prompt ?? "").includes("fail")) return send(500, { error: "upstream failed" });
            const id = `task-${++counter}`;
            const gif = payload.output_format === "gif";
            const task = {
                id,
                status: gif ? "queued" : "success",
                terminal: !gif,
                model: payload.model,
                requested_count: payload.n ?? 1,
                succeeded_count: gif ? 0 : 1,
                failed_count: 0,
                results: gif ? [] : [{ b64_json: PNG }],
            };
            tasks.set(id, task);
            return send(200, task);
        }
        if (request.method === "GET" && request.url?.startsWith("/api/image-tasks?")) {
            const ids = (new URL(request.url, "http://localhost").searchParams.get("ids") ?? "").split(",").filter(Boolean);
            const items = ids.map((id) => {
                const task = tasks.get(id);
                if (task && !task.terminal) {
                    task.status = "success";
                    task.terminal = true;
                    task.succeeded_count = 1;
                    task.results = [{ b64_json: GIF }];
                }
                return task;
            }).filter(Boolean);
            return send(200, { items });
        }
        if (request.method === "POST" && request.url === "/v1/chat/completions") {
            return send(200, { choices: [{ finish_reason: "stop", message: { content: "你好" } }] });
        }
        send(404, { error: "not found" });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return {
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
        }),
    };
}

function cookieOf(response: Response, name: string): string {
    const cookie = response.headers.getSetCookie().find((item) => item.startsWith(`${name}=`));
    assert.ok(cookie, `缺少 ${name} Cookie`);
    return cookie.split(";", 1)[0];
}

function jsonRequest(url: string, init: RequestInit & { cookie?: string } = {}) {
    const headers = new Headers(init.headers);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    if (init.cookie) headers.set("cookie", init.cookie);
    return fetch(url, { ...init, headers });
}

function relayUrl(server: HostedServer, target: string) {
    return `${server.url}/api/relay?url=${encodeURIComponent(target)}`;
}

async function waitForServer(server: HostedServer) {
    for (let attempt = 0; attempt < 50; attempt += 1) {
        try {
            const response = await fetch(`${server.url}/api/health`);
            if (response.ok) return;
        } catch {
            // 监听尚未就绪。
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("服务端未能启动");
}

test("服务端模式：渠道、访客会话、额度与兼容中转", async (t) => {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-hosted-test-"));
    const webDirectory = path.join(directory, "web");
    await mkdir(webDirectory, { recursive: true });
    await writeFile(path.join(webDirectory, "index.html"), "<!doctype html><div id=\"root\"></div>");
    const upstream = await startMockUpstream();
    // 固定时区，避免 CI（UTC）与本地（Asia/Shanghai）在切换额度时区时得到不同的窗口。
    const server = await startHostedServer({ dataDirectory: directory, webDirectory, host: "127.0.0.1", port: 0, env: { ADMIN_PASSWORD, QUOTA_TIMEZONE: "Asia/Shanghai" } });
    t.after(async () => {
        await server.close();
        await upstream.close();
        await rm(directory, { recursive: true, force: true });
    });
    await waitForServer(server);

    await t.test("公开启动信息不包含渠道密钥", async () => {
        const response = await fetch(`${server.url}/api/bootstrap`);
        assert.equal(response.status, 200);
        const data = await response.json() as { serverMode: boolean; channels: unknown[]; features: { gif: boolean; asyncImages: boolean } };
        assert.equal(data.serverMode, true);
        assert.deepEqual(data.channels, []);
        assert.deepEqual(data.features, { gif: true, asyncImages: true });
    });

    const admin = await (async () => {
        const wrong = await jsonRequest(`${server.url}/api/admin/login`, { method: "POST", body: JSON.stringify({ username: "admin", credential: "wrong-credential" }) });
        assert.equal(wrong.status, 401);
        const response = await jsonRequest(`${server.url}/api/admin/login`, { method: "POST", body: JSON.stringify({ username: "admin", credential: ADMIN_PASSWORD }) });
        assert.equal(response.status, 200);
        return cookieOf(response, "ic_admin");
    })();

    await t.test("保存渠道后密钥只留在服务端，拉取模型使用解密后的密钥", async () => {
        const save = await jsonRequest(`${server.url}/api/admin/channels`, {
            method: "PUT", cookie: admin,
            body: JSON.stringify({
                channels: [{ id: "mock", name: "Mock", baseUrl: upstream.url, groups: [{ id: "group", name: "默认", apiKey: CHANNEL_KEY, models: [{ name: "gpt-image-2", capability: "image" }, { name: "mock-text", capability: "text" }] }] }],
                defaultModels: { image: "group::gpt-image-2", text: "group::mock-text" },
            }),
        });
        assert.equal(save.status, 200);
        const saved = await save.json() as { channels: Array<{ groups: Array<{ apiKey: string; hasApiKey?: boolean }> }> };
        assert.equal(saved.channels[0].groups[0].apiKey, "");
        assert.equal(saved.channels[0].groups[0].hasApiKey, true);
        const listing = await jsonRequest(`${server.url}/api/admin/channels`, { cookie: admin });
        const listed = await listing.text();
        assert.equal(listed.includes(CHANNEL_KEY), false);

        const tested = await jsonRequest(`${server.url}/api/admin/channels/test`, { method: "POST", cookie: admin, body: JSON.stringify({ channelId: "mock", groupId: "group" }) });
        assert.equal(tested.status, 200);
        assert.deepEqual(await tested.json(), { ok: true, models: ["gpt-image-2", "mock-text"] });
        assert.ok(upstream.requests.some((request) => request.url === "/v1/models" && request.authorization === `Bearer ${CHANNEL_KEY}`));
    });

    const client = await (async () => {
        const response = await jsonRequest(`${server.url}/api/session/fingerprint`, { method: "POST", body: JSON.stringify({ fingerprint: "test-fingerprint-0001", source: "builtin" }) });
        assert.equal(response.status, 200);
        return cookieOf(response, "ic_client");
    })();

    await t.test("访客会话读取额度", async () => {
        const response = await jsonRequest(`${server.url}/api/quota`, { cookie: client });
        assert.equal(response.status, 200);
        const data = await response.json() as { quota: { capabilities: { image: { dailyUsed: number; dailyLimit: number } } } };
        assert.deepEqual({ used: data.quota.capabilities.image.dailyUsed, limit: data.quota.capabilities.image.dailyLimit }, { used: 0, limit: 100 });
    });

    await t.test("同步图片经兼容层转成异步任务并注入密钥", async () => {
        const response = await jsonRequest(relayUrl(server, `${upstream.url}/v1/images/generations`), {
            method: "POST", cookie: client,
            body: JSON.stringify({ model: "gpt-image-2", prompt: "a cat", n: 1, output_format: "png" }),
        });
        assert.equal(response.status, 202);
        const task = await response.json() as { task_id: string; status: string; data: Array<{ b64_json: string }> };
        assert.equal(task.status, "succeeded");
        assert.equal(task.data[0].b64_json, PNG);
        assert.equal(response.headers.get("x-quota-image-daily-used"), "1");
        assert.ok(upstream.requests.some((request) => request.url === "/api/image-tasks/generations" && request.authorization === `Bearer ${CHANNEL_KEY}`));
    });

    await t.test("GIF 提交返回排队任务，轮询后返回动图结果", async () => {
        const submit = await jsonRequest(relayUrl(server, `${upstream.url}/v1/images/generations`), {
            method: "POST", cookie: client,
            body: JSON.stringify({ model: "gpt-image-2", prompt: "a cat moving", n: 1, output_format: "gif", frame_count: 4, frame_duration_ms: 100 }),
        });
        assert.equal(submit.status, 202);
        const queued = await submit.json() as { task_id: string; status: string };
        assert.equal(queued.status, "queued");
        const submitted = upstream.requests.find((request) => request.url === "/api/image-tasks/generations" && request.body.includes('"output_format":"gif"'));
        assert.ok(submitted);
        assert.equal(JSON.parse(submitted.body).frame_count, 4);

        const polled = await jsonRequest(relayUrl(server, `${upstream.url}/v1/tasks/${queued.task_id}`), { cookie: client });
        assert.equal(polled.status, 200);
        const task = await polled.json() as { status: string; data: Array<{ b64_json: string }> };
        assert.equal(task.status, "succeeded");
        assert.equal(task.data[0].b64_json, GIF);
    });

    await t.test("文本请求原样转发到上游", async () => {
        const response = await jsonRequest(relayUrl(server, `${upstream.url}/v1/chat/completions`), {
            method: "POST", cookie: client,
            body: JSON.stringify({ model: "mock-text", messages: [{ role: "user", content: "hi" }] }),
        });
        assert.equal(response.status, 200);
        const data = await response.json() as { choices: Array<{ message: { content: string } }> };
        assert.equal(data.choices[0].message.content, "你好");
    });

    await t.test("额度用尽返回 429，失败请求按策略退还额度", async () => {
        const policy = {
            timezone: "Asia/Shanghai",
            capabilities: { image: { daily: 1, weekly: 700, ipDaily: 0, ipWeekly: 0 }, video: { daily: 0, weekly: 0, ipDaily: 0, ipWeekly: 0 }, text: { daily: 0, weekly: 0, ipDaily: 0, ipWeekly: 0 }, audio: { daily: 0, weekly: 0, ipDaily: 0, ipWeekly: 0 } },
            adminExempt: false,
            refundOnFailure: true,
        };
        const saved = await jsonRequest(`${server.url}/api/admin/quota-policy`, { method: "PUT", cookie: admin, body: JSON.stringify({ policy }) });
        assert.equal(saved.status, 200);

        // 换一个访客，避免前几轮已经消耗的额度影响限额判断。
        const session = await jsonRequest(`${server.url}/api/session/fingerprint`, { method: "POST", body: JSON.stringify({ fingerprint: "test-fingerprint-0002", source: "builtin" }) });
        assert.equal(session.status, 200);
        const limited = cookieOf(session, "ic_client");

        const failed = await jsonRequest(relayUrl(server, `${upstream.url}/v1/images/generations`), {
            method: "POST", cookie: limited,
            body: JSON.stringify({ model: "gpt-image-2", prompt: "fail please", n: 1, output_format: "png" }),
        });
        assert.equal(failed.status, 500);
        assert.equal(failed.headers.get("x-quota-image-daily-used"), "0");

        const ok = await jsonRequest(relayUrl(server, `${upstream.url}/v1/images/generations`), {
            method: "POST", cookie: limited,
            body: JSON.stringify({ model: "gpt-image-2", prompt: "a dog", n: 1, output_format: "png" }),
        });
        assert.equal(ok.status, 202);
        const denied = await jsonRequest(relayUrl(server, `${upstream.url}/v1/images/generations`), {
            method: "POST", cookie: limited,
            body: JSON.stringify({ model: "gpt-image-2", prompt: "a bird", n: 1, output_format: "png" }),
        });
        assert.equal(denied.status, 429);
        const error = await denied.json() as { code: string; capability: string };
        assert.deepEqual({ code: error.code, capability: error.capability }, { code: "quota_exceeded", capability: "image" });
    });

    await t.test("未登录访客不能使用中转", async () => {
        const response = await jsonRequest(relayUrl(server, `${upstream.url}/v1/images/generations`), {
            method: "POST",
            body: JSON.stringify({ model: "gpt-image-2", prompt: "a cat", n: 1, output_format: "png" }),
        });
        assert.equal(response.status, 401);
    });

    await t.test("管理后台可查看用量、管理访客与重置额度", async () => {
        const usage = await jsonRequest(`${server.url}/api/admin/usage?days=3`, { cookie: admin });
        assert.equal(usage.status, 200);
        const usageData = await usage.json() as { days: number; daily: unknown[]; totals: { requests: number }; recent: unknown[] };
        assert.equal(usageData.days, 3);
        assert.equal(usageData.daily.length, 3);
        assert.ok(usageData.totals.requests >= 2);
        assert.ok(usageData.recent.length >= 1);

        const listing = await jsonRequest(`${server.url}/api/admin/clients?q=test-fingerprint&pageSize=5`, { cookie: admin });
        assert.equal(listing.status, 200);
        const clients = await listing.json() as { total: number; items: Array<{ id: string; fingerprint: string; ipCount: number; usage: { today: { requests: number } } }> };
        assert.ok(clients.total >= 2);
        assert.equal(clients.items.length, Math.min(5, clients.total));
        const first = clients.items.find((item) => item.fingerprint === "test-fingerprint-0001");
        assert.ok(first);
        assert.ok(first.ipCount >= 1);
        assert.ok(first.usage.today.requests >= 1);

        const detail = await jsonRequest(`${server.url}/api/admin/clients/${first.id}`, { cookie: admin });
        assert.equal(detail.status, 200);
        const detailData = await detail.json() as { client: { id: string; blocked: boolean }; quota: { capabilities: { image: { dailyUsed: number } } }; ips: unknown[]; events: unknown[] };
        assert.equal(detailData.client.id, first.id);
        assert.equal(detailData.client.blocked, false);
        assert.ok(detailData.ips.length >= 1);
        assert.ok(detailData.events.length >= 1);

        const blocked = await jsonRequest(`${server.url}/api/admin/clients/${first.id}/block`, { method: "POST", cookie: admin, body: JSON.stringify({ blocked: true }) });
        assert.equal(blocked.status, 200);
        assert.deepEqual(await blocked.json(), { ok: true, blocked: true });
        const unblocked = await jsonRequest(`${server.url}/api/admin/clients/${first.id}/block`, { method: "POST", cookie: admin, body: JSON.stringify({ blocked: false }) });
        assert.equal(unblocked.status, 200);

        const reset = await jsonRequest(`${server.url}/api/admin/clients/${first.id}/reset-quota`, { method: "POST", cookie: admin, body: JSON.stringify({ scope: "all" }) });
        assert.equal(reset.status, 200);
        const resetData = await reset.json() as { ok: boolean; changes: number; quota: { capabilities: { image: { dailyUsed: number; weeklyUsed: number } } } };
        assert.equal(resetData.ok, true);
        assert.ok(resetData.changes >= 1);
        assert.deepEqual({ daily: resetData.quota.capabilities.image.dailyUsed, weekly: resetData.quota.capabilities.image.weeklyUsed }, { daily: 0, weekly: 0 });

        const resetAll = await jsonRequest(`${server.url}/api/admin/quota/reset-all`, { method: "POST", cookie: admin, body: JSON.stringify({ scope: "weekly" }) });
        assert.equal(resetAll.status, 200);
        assert.equal((await resetAll.json() as { ok: boolean }).ok, true);
    });

    await t.test("管理后台可读取并保存站点设置", async () => {
        const current = await jsonRequest(`${server.url}/api/admin/settings`, { cookie: admin });
        assert.equal(current.status, 200);
        const settings = await current.json() as { publicSettings: { allowModelSelection: boolean }; systemSettings: { retentionDays: number }; defaultModels: { image?: string } };
        assert.equal(settings.publicSettings.allowModelSelection, true);
        assert.equal(settings.systemSettings.retentionDays, 180);
        assert.equal(settings.defaultModels.image, "group::gpt-image-2");

        const save = await jsonRequest(`${server.url}/api/admin/settings`, {
            method: "PUT", cookie: admin,
            body: JSON.stringify({
                publicSettings: { allowModelSelection: false, announcement: "今晚维护" },
                systemSettings: { retentionDays: 30 },
                defaultModels: { image: "group::gpt-image-2", text: "group::mock-text" },
            }),
        });
        assert.equal(save.status, 200);
        const saved = await save.json() as { publicSettings: { allowModelSelection: boolean; announcement: string }; systemSettings: { retentionDays: number } };
        assert.deepEqual(saved.publicSettings, { allowModelSelection: false, announcement: "今晚维护" });
        assert.equal(saved.systemSettings.retentionDays, 30);
        const bootstrap = await fetch(`${server.url}/api/bootstrap`);
        const bootstrapData = await bootstrap.json() as { publicSettings: { allowModelSelection: boolean; announcement: string } };
        assert.deepEqual(bootstrapData.publicSettings, { allowModelSelection: false, announcement: "今晚维护" });
    });

    await t.test("修改管理员密码后旧会话失效并签发新会话", async () => {
        const changed = await jsonRequest(`${server.url}/api/admin/password`, {
            method: "POST", cookie: admin,
            body: JSON.stringify({ currentPassword: ADMIN_PASSWORD, newPassword: "new-admin-test-credential" }),
        });
        assert.equal(changed.status, 200);
        const nextAdmin = cookieOf(changed, "ic_admin");
        const stale = await jsonRequest(`${server.url}/api/admin/session`, { cookie: admin });
        assert.equal(stale.status, 401);
        const fresh = await jsonRequest(`${server.url}/api/admin/session`, { cookie: nextAdmin });
        assert.equal(fresh.status, 200);
        const relogin = await jsonRequest(`${server.url}/api/admin/login`, { method: "POST", body: JSON.stringify({ username: "admin", credential: ADMIN_PASSWORD }) });
        assert.equal(relogin.status, 401);
    });
});
