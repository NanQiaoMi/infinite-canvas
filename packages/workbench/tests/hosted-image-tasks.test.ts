import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { ModelExecutionError, type ModelAsset, type ModelTaskTarget } from "@infinite-canvas/shared/model-http";
import type { ImageModelRequest } from "@infinite-canvas/shared/model-execution";

import { createMemoryStorage } from "./helpers/storage";
import { initializeStorage, storage } from "../src/services/storage/runtime";
import { initializeNetwork } from "../src/services/network/runtime";

const TASK_KEY = "infinite-canvas:hosted_image_tasks";
const PNG = Buffer.from("PNG").toString("base64");
const target: ModelTaskTarget = { page: "image", recordId: "record-1" };

const values = new Map<string, string>();
if (!globalThis.localStorage) {
    Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => values.set(key, value),
            removeItem: (key: string) => values.delete(key),
        },
    });
}
initializeStorage(createMemoryStorage());
initializeNetwork({ kind: "server", url: (url) => url });

// 先写入一份「刷新前提交、刷新时仍在运行」的任务，验证模块启动后能继续查询。
values.set(TASK_KEY, JSON.stringify([{
    taskId: "seed-task-1", action: "image", status: "running", revision: "r1",
    createdAt: Date.now() - 5_000, updatedAt: Date.now() - 5_000, model: "gpt-image-2", target,
    groupId: "group-1", baseUrl: "https://upstream.test", format: "png", upstreamTaskId: "upstream-1",
}]));

const { hostedTasks, submitHostedImageTask } = await import("../src/services/hosted/tasks");

const originalFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = originalFetch;
});

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => handler(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init)) as typeof fetch;
}

function call(scriptId: string) {
    return {
        groupId: "group-1", model: "gpt-image-2", baseUrl: "https://upstream.test", apiKey: "managed",
        systemPrompt: "", reasoningEffort: "auto" as const, scriptId, script: "async function main() {}",
    };
}

test("刷新后按持久化任务继续查询并应用结果", async () => {
    let polls = 0;
    mockFetch((url) => {
        assert.match(url, /\/v1\/tasks\/upstream-1$/);
        polls += 1;
        return Response.json({ task_id: "upstream-1", status: "succeeded", data: [{ b64_json: PNG }] });
    });
    const snapshot = await hostedTasks.wait("seed-task-1", { target });
    assert.equal(snapshot.status, "completed");
    assert.equal(polls, 1);
    const assets = snapshot.result as ModelAsset[];
    assert.equal(assets.length, 1);
    assert.equal(assets[0].collection, "images");
    assert.ok(assets[0].key.startsWith("image:"));
    assert.equal(assets[0].mimeType, "image/png");
    assert.ok(await storage.images.getItem(assets[0].key));
    const saved = JSON.parse(values.get(TASK_KEY)!) as Array<{ taskId: string; status: string }>;
    assert.equal(saved.find((item) => item.taskId === "seed-task-1")?.status, "completed");
});

test("提交图片任务后保存上游任务 ID，完成时把结果写入素材存储", async () => {
    const received: Array<{ url: string; init?: RequestInit }> = [];
    mockFetch((url, init) => {
        received.push({ url, init });
        if (url.endsWith("/v1/images/generations")) return Response.json({ task_id: "upstream-2", status: "queued", data: [] }, { status: 202 });
        if (url.endsWith("/v1/tasks/upstream-2")) return Response.json({ task_id: "upstream-2", status: "succeeded", data: [{ b64_json: PNG }] });
        return Response.json({ error: "unexpected" }, { status: 500 });
    });
    const receipt = Promise.withResolvers<unknown>();
    const request: ImageModelRequest = {
        call: call("openai-image"), prompt: "a cat", images: [],
        options: { count: 1, size: "1024x1024", format: "png" },
    };
    const urls = await submitHostedImageTask(request, {
        taskId: "task-2", target: { page: "image", recordId: "record-2" },
        onTaskSubmission: (promise) => { promise.then(receipt.resolve, receipt.reject); },
    }, async () => { throw new Error("不应回退到浏览器脚本"); });
    await receipt.promise;
    assert.equal(urls.length, 1);
    assert.match(urls[0], /^\/api\/assets\/images\//);

    const submission = received.find((item) => item.url.endsWith("/v1/images/generations"));
    assert.ok(submission);
    const body = JSON.parse(String(submission.init?.body)) as Record<string, unknown>;
    assert.equal(body.model, "gpt-image-2");
    assert.equal(body.prompt, "a cat");
    assert.equal(body.n, "1");
    assert.equal(body.output_format, "png");

    const saved = JSON.parse(values.get(TASK_KEY)!) as Array<{ taskId: string; status: string; upstreamTaskId?: string }>;
    const record = saved.find((item) => item.taskId === "task-2");
    assert.deepEqual({ status: record?.status, upstreamTaskId: record?.upstreamTaskId }, { status: "completed", upstreamTaskId: "upstream-2" });
});

test("改图以表单提交参考图并支持同步结果", async () => {
    await storage.images.setItem("ref-1", new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }));
    let form: FormData | undefined;
    mockFetch((url, init) => {
        assert.ok(url.endsWith("/v1/images/edits"));
        assert.ok(init?.body instanceof FormData);
        form = init.body;
        return Response.json({ data: [{ b64_json: PNG }] });
    });
    const request: ImageModelRequest = {
        call: call("openai-image"), prompt: "edit it", images: [{ storageKey: "ref-1" }],
        options: { count: 1, format: "png" },
    };
    const urls = await submitHostedImageTask(request, { taskId: "task-3", target: { page: "image", recordId: "record-3" } }, async () => []);
    assert.equal(urls.length, 1);
    assert.equal(form?.get("prompt"), "edit it");
    assert.ok(form?.get("image") instanceof Blob);
});

test("上游失败时任务记录失败并返回可展示的错误", async () => {
    mockFetch((url) => {
        if (url.endsWith("/v1/images/generations")) return Response.json({ task_id: "upstream-4", status: "queued" }, { status: 202 });
        return Response.json({ task_id: "upstream-4", status: "failed", error: "上游生成失败" });
    });
    const request: ImageModelRequest = {
        call: call("openai-image"), prompt: "fail", images: [], options: { count: 1, format: "png" },
    };
    await assert.rejects(
        submitHostedImageTask(request, { taskId: "task-4", target: { page: "image", recordId: "record-4" } }, async () => []),
        (error: unknown) => error instanceof ModelExecutionError && error.message === "上游生成失败",
    );
    const saved = JSON.parse(values.get(TASK_KEY)!) as Array<{ taskId: string; status: string; message?: string }>;
    const record = saved.find((item) => item.taskId === "task-4");
    assert.deepEqual({ status: record?.status, message: record?.message }, { status: "failed", message: "上游生成失败" });
});
