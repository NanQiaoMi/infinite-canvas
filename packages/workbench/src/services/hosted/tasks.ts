import { buildModelApiUrl } from "@infinite-canvas/model-runtime/script";
import {
    assertModelTaskTarget, modelAssetUrl, ModelExecutionError, type ModelAsset, type ModelErrorCode, type ModelTask,
} from "@infinite-canvas/shared/model-http";
import type { ImageModelRequest } from "@infinite-canvas/shared/model-execution";
import { fetchImageBlob, readImageBlob, saveImageBlob } from "@workbench/services/image-storage";
import { network } from "@workbench/services/network/runtime";

import type { ModelAdapter, ModelRequestOptions } from "../api/models/types";

/**
 * 服务端模式的图片任务：提交后把上游任务 ID 与画布/生成记录绑定写入 localStorage，
 * 刷新后由使用方再次 wait 同一任务 ID 继续查询，避免整批结果丢失。
 */
const STORAGE_KEY = "infinite-canvas:hosted_image_tasks";
const POLL_INTERVAL = 2_500;
const POLL_TIMEOUT = 10 * 60_000;
const TERMINAL_RETENTION = 60 * 60_000;
const RUNNING_RETENTION = 24 * 60 * 60_000;
const MAX_RECORDS = 200;

type HostedTaskRecord = ModelTask & {
    groupId: string;
    baseUrl: string;
    format: "png" | "gif";
    upstreamTaskId?: string;
};

const records = new Map<string, HostedTaskRecord>();
const pollers = new Map<string, AbortController>();
const listeners = new Map<string, Set<() => void>>();
let hydrated = false;

function hydrate() {
    if (hydrated) return;
    hydrated = true;
    let stored: unknown = null;
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        stored = raw ? JSON.parse(raw) : null;
    } catch {
        stored = null;
    }
    const now = Date.now();
    let changed = false;
    if (Array.isArray(stored)) {
        for (const value of stored) {
            if (!value || typeof value !== "object") continue;
            const record = value as HostedTaskRecord;
            if (!record.taskId || !record.action || !record.status || !record.createdAt) continue;
            if (record.status === "running" && !record.upstreamTaskId) {
                record.status = "interrupted";
                record.code = "MODEL_TASK_INTERRUPTED";
                record.message = undefined;
                record.revision = crypto.randomUUID();
                record.updatedAt = now;
                changed = true;
            }
            if (record.status === "running" && now - record.createdAt > RUNNING_RETENTION) {
                record.status = "interrupted";
                record.code = "MODEL_TASK_INTERRUPTED";
                record.revision = crypto.randomUUID();
                record.updatedAt = now;
                changed = true;
            }
            if (record.status !== "running" && now - record.updatedAt > TERMINAL_RETENTION) {
                changed = true;
                continue;
            }
            records.set(record.taskId, record);
        }
    }
    if (records.size > MAX_RECORDS) {
        const removable = [...records.values()]
            .filter((record) => record.status !== "running")
            .sort((left, right) => right.updatedAt - left.updatedAt)
            .slice(MAX_RECORDS);
        for (const record of removable) records.delete(record.taskId);
        changed = true;
    }
    if (changed) persist();
}

function persist() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify([...records.values()]));
    } catch (error) {
        // 存储已满时只保留运行中的任务，避免把配额彻底占满。
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify([...records.values()].filter((record) => record.status === "running")));
        } catch {
            console.error("[hosted] 图片任务保存失败", error);
        }
    }
}

function publicTask(record: HostedTaskRecord): ModelTask {
    return {
        taskId: record.taskId, action: record.action, status: record.status, revision: record.revision,
        createdAt: record.createdAt, updatedAt: record.updatedAt, model: record.model, target: record.target,
        ...(record.text !== undefined && { text: record.text }),
        ...(record.result !== undefined && { result: record.result }),
        ...(record.code !== undefined && { code: record.code }),
        ...(record.message !== undefined && { message: record.message }),
    };
}

function taskRecord(taskId: string) {
    hydrate();
    const record = records.get(taskId);
    if (!record) throw new ModelExecutionError("MODEL_TASK_MISSING");
    return record;
}

function update(record: HostedTaskRecord, patch: Partial<HostedTaskRecord>) {
    Object.assign(record, patch, { updatedAt: Date.now(), revision: crypto.randomUUID() });
    persist();
    for (const wake of listeners.get(record.taskId) ?? []) wake();
}

function finish(record: HostedTaskRecord, status: "completed" | "failed" | "interrupted" | "cancelled", patch: { code?: ModelErrorCode; message?: string; result?: ModelAsset[] } = {}) {
    update(record, { status, ...patch });
}

function activeCount() {
    hydrate();
    let count = 0;
    for (const record of records.values()) if (record.status === "running" && record.upstreamTaskId) count += 1;
    return count;
}

function pollInterval() {
    return Math.min(20_000, Math.max(POLL_INTERVAL, activeCount() * 1_000));
}

function ensurePolling(record: HostedTaskRecord) {
    if (!record.upstreamTaskId || pollers.has(record.taskId)) return;
    const controller = new AbortController();
    pollers.set(record.taskId, controller);
    void pollLoop(record.taskId, controller.signal).finally(() => {
        if (pollers.get(record.taskId) === controller) pollers.delete(record.taskId);
    });
}

async function pollLoop(taskId: string, signal: AbortSignal) {
    const deadline = Date.now() + POLL_TIMEOUT;
    let failures = 0;
    try {
        while (!signal.aborted) {
            const record = records.get(taskId);
            if (!record || record.status !== "running") return;
            if (Date.now() > deadline) {
                finish(record, "failed", { code: "MODEL_TIMEOUT", message: "任务长时间没有返回结果，请稍后到原渠道查看生成记录。" });
                return;
            }
            try {
                const data = await readUpstreamTask(record, signal);
                failures = 0;
                await applyUpstream(record, data, signal);
            } catch (error) {
                if (signal.aborted) return;
                if (error instanceof ModelExecutionError) {
                    finish(record, "failed", { code: error.code, message: error.detail });
                    return;
                }
                failures += 1;
                if (failures >= 3) {
                    finish(record, "failed", { code: "MODEL_NETWORK", message: "暂时无法查询图片任务，请检查网络后重试。" });
                    return;
                }
            }
            if (records.get(taskId)?.status !== "running") return;
            await sleep(pollInterval(), signal);
        }
    } catch (error) {
        if (!signal.aborted) console.error("[hosted] 图片任务轮询异常", error);
    }
}

async function readUpstreamTask(record: HostedTaskRecord, signal: AbortSignal) {
    const url = buildModelApiUrl(record.baseUrl, `/tasks/${encodeURIComponent(record.upstreamTaskId!)}`);
    const response = await fetch(network.url(url), { signal, cache: "no-store" });
    const data = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) throw responseError(response.status, data);
    if (!data) throw new ModelExecutionError("MODEL_UNAVAILABLE");
    return data;
}

function taskState(data: Record<string, unknown>) {
    const nested = data.data;
    if (nested && !Array.isArray(nested) && typeof nested === "object" && "status" in nested) return nested as Record<string, unknown>;
    return data;
}

async function applyUpstream(record: HostedTaskRecord, data: Record<string, unknown>, signal: AbortSignal) {
    const state = taskState(data);
    const status = typeof state.status === "string" ? state.status : "";
    if (status === "failed" || status === "cancelled") {
        const detail = typeof state.error === "string" ? state.error : typeof data.error === "string" ? data.error : "图片生成失败";
        finish(record, "failed", { code: "MODEL_FAILED", message: detail });
        return;
    }
    if (status !== "succeeded" && status !== "completed" && status !== "success" && status !== "partial_success") return;
    const items = Array.isArray(state.data) ? state.data : Array.isArray(state.images) ? state.images : Array.isArray(state.results) ? state.results : [];
    try {
        const result = await materialize(items, record.format, signal);
        finish(record, "completed", { result });
    } catch (error) {
        if (signal.aborted) return;
        const code: ModelErrorCode = error instanceof ModelExecutionError ? error.code : "MODEL_RESULT_MISSING";
        finish(record, "failed", { code, message: error instanceof ModelExecutionError ? error.detail : undefined });
    }
}

async function materialize(items: unknown[], format: "png" | "gif", signal?: AbortSignal): Promise<ModelAsset[]> {
    const assets: ModelAsset[] = [];
    for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const value = item as { b64_json?: unknown; url?: unknown; dataUrl?: unknown };
        let blob: Blob;
        try {
            if (typeof value.b64_json === "string" && value.b64_json) blob = base64Blob(value.b64_json, format === "gif" ? "image/gif" : "image/png");
            else if (typeof value.dataUrl === "string" && value.dataUrl) blob = await fetchImageBlob(value.dataUrl, { signal });
            else if (typeof value.url === "string" && value.url) blob = await fetchImageBlob(value.url, { signal });
            else continue;
        } catch {
            signal?.throwIfAborted();
            throw new ModelExecutionError("MODEL_RESULT_MISSING");
        }
        if (!blob.size || blob.type.startsWith("text/") || blob.type.includes("json")) throw new ModelExecutionError("MODEL_RESULT_MISSING");
        const key = await saveImageBlob(blob);
        assets.push({ collection: "images", key, mimeType: blob.type || (format === "gif" ? "image/gif" : "image/png") });
        signal?.throwIfAborted();
    }
    if (!assets.length) throw new ModelExecutionError("MODEL_RESULT_MISSING");
    return assets;
}

function base64Blob(value: string, type: string) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new Blob([bytes], { type });
}

function waitForUpdate(taskId: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const set = listeners.get(taskId) ?? new Set<() => void>();
    listeners.set(taskId, set);
    const wake = () => resolve();
    set.add(wake);
    const abort = () => {
        set.delete(wake);
        reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    return promise.finally(() => {
        set.delete(wake);
        signal?.removeEventListener("abort", abort);
        if (!set.size && listeners.get(taskId) === set) listeners.delete(taskId);
    });
}

function sleep(ms: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", abort);
            resolve();
        }, ms);
        const abort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        signal.addEventListener("abort", abort, { once: true });
    });
}

function responseError(status: number, data: Record<string, unknown> | null) {
    const message = readErrorMessage(data) ?? `图片任务查询失败（${status}）`;
    const code: ModelErrorCode = status === 401 || status === 403 ? "MODEL_AUTH"
        : status === 429 ? "MODEL_LIMITED"
            : status === 404 ? "MODEL_NOT_FOUND"
                : status === 502 ? "MODEL_BAD_GATEWAY"
                    : status === 503 ? "MODEL_BUSY"
                        : "MODEL_FAILED";
    return new ModelExecutionError(code, message);
}

function readErrorMessage(data: Record<string, unknown> | null) {
    if (!data) return undefined;
    if (typeof data.error === "string") return data.error;
    if (data.error && typeof data.error === "object") {
        const message = (data.error as { message?: unknown }).message;
        if (typeof message === "string") return message;
    }
    if (typeof data.message === "string") return data.message;
    return undefined;
}

export const hostedTasks: NonNullable<ModelAdapter["tasks"]> = {
    async read(taskId) {
        return publicTask(taskRecord(taskId));
    },
    async wait(taskId, { signal, target, resume, onTerminalFailure } = {}) {
        let record = taskRecord(taskId);
        assertModelTaskTarget(record, taskId, target);
        if (resume && record.status === "paused") {
            // 服务端模式没有暂停态；保留接口兼容，暂停视为不可继续。
        }
        while (record.status === "running") {
            signal?.throwIfAborted();
            ensurePolling(record);
            await waitForUpdate(taskId, signal);
            record = taskRecord(taskId);
            assertModelTaskTarget(record, taskId, target);
        }
        if (record.status === "completed") return publicTask(record);
        onTerminalFailure?.(publicTask(record));
        throw new ModelExecutionError(record.code ?? "MODEL_TASK_FAILED", record.message);
    },
    async cancel(taskId, target, signal) {
        let record = taskRecord(taskId);
        assertModelTaskTarget(record, taskId, target);
        if (record.status !== "running") return publicTask(record);
        signal?.throwIfAborted();
        pollers.get(taskId)?.abort();
        pollers.delete(taskId);
        finish(record, "cancelled", { code: "MODEL_TASK_CANCELLED" });
        return publicTask(taskRecord(taskId));
    },
};

/** 服务端模式的图片提交：openai-image 走兼容中转的异步任务；其它脚本退回浏览器执行并记录一个临时任务。 */
export async function submitHostedImageTask(
    request: ImageModelRequest,
    options: ModelRequestOptions,
    fallback: () => Promise<string[]>,
): Promise<string[]> {
    const taskId = options.taskId;
    if (!taskId) return fallback();
    hydrate();
    const existing = records.get(taskId);
    if (existing) {
        assertModelTaskTarget(existing, taskId, options.target);
        const task = await hostedTasks.wait(taskId, { signal: options.signal, target: options.target });
        return ((task.result as ModelAsset[] | undefined) ?? []).map(modelAssetUrl);
    }
    const call = request.call;
    const format = request.options.format === "gif" ? "gif" : "png";
    const direct = call.scriptId === "openai-image" && /^https?:\/\//i.test(call.baseUrl);
    const record: HostedTaskRecord = {
        taskId, action: "image", status: "running", revision: crypto.randomUUID(),
        createdAt: Date.now(), updatedAt: Date.now(), model: call.model, target: options.target,
        groupId: call.groupId, baseUrl: call.baseUrl, format,
    };
    records.set(taskId, record);
    persist();
    try {
        options.signal?.throwIfAborted();
        await options.beforeSubmit?.();
        options.signal?.throwIfAborted();
        if (!direct) {
            const urls = await fallback();
            // 其它脚本仍在浏览器里阻塞执行，结果无法跨刷新恢复；完成后标记为中断，避免恢复时误判为成功。
            finish(record, "interrupted", { code: "MODEL_TASK_INTERRUPTED", message: "该调用方式暂不支持刷新后恢复，请重新生成。" });
            return urls;
        }
        const submission = submitUpstream(record, request, options.signal);
        options.onTaskSubmission?.(submission);
        await submission;
        const snapshot = await hostedTasks.wait(taskId, { signal: options.signal, target: options.target });
        return ((snapshot.result as ModelAsset[] | undefined) ?? []).map(modelAssetUrl);
    } catch (error) {
        options.signal?.throwIfAborted();
        if (record.status === "running") {
            const code = error instanceof ModelExecutionError ? error.code : "MODEL_FAILED";
            const message = error instanceof ModelExecutionError ? error.detail : undefined;
            finish(record, "failed", { code, message });
        }
        throw error;
    }
}

async function submitUpstream(record: HostedTaskRecord, request: ImageModelRequest, signal?: AbortSignal): Promise<ModelTask> {
    const body = await buildRequestBody(request, signal);
    const path = request.images.length ? "/images/edits" : "/images/generations";
    const response = await fetch(network.url(buildModelApiUrl(record.baseUrl, path)), {
        method: "POST", body, signal,
        ...(body instanceof FormData ? {} : { headers: { "content-type": "application/json" } }),
    });
    const data = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) throw responseError(response.status, data);
    if (!data) throw new ModelExecutionError("MODEL_UNAVAILABLE");
    const upstreamTaskId = readUpstreamTaskId(data);
    if (upstreamTaskId) {
        update(record, { upstreamTaskId });
        const state = taskState(data);
        if (typeof state.status === "string" && state.status !== "queued" && state.status !== "processing" && state.status !== "pending") {
            await applyUpstream(record, data, signal ?? new AbortController().signal);
        } else {
            ensurePolling(record);
        }
        return publicTask(taskRecord(record.taskId));
    }
    const items = Array.isArray(data.data) && data.data.every((item) => !isStatusObject(item)) ? data.data : Array.isArray(data.images) ? data.images : Array.isArray(data.results) ? data.results : [];
    if (!items.length) throw new ModelExecutionError("MODEL_RESULT_MISSING");
    const result = await materialize(items, record.format, signal);
    finish(record, "completed", { result });
    return publicTask(taskRecord(record.taskId));
}

function isStatusObject(value: unknown) {
    return Boolean(value && typeof value === "object" && "status" in value && !("b64_json" in value) && !("url" in value) && !("dataUrl" in value));
}

function readUpstreamTaskId(data: Record<string, unknown>) {
    const state = taskState(data);
    const value = data.task_id ?? state.task_id ?? state.id;
    return typeof value === "string" && value ? value : undefined;
}

async function buildRequestBody(request: ImageModelRequest, signal?: AbortSignal): Promise<BodyInit> {
    const { call, options } = request;
    const format = options.format === "gif" ? "gif" : "png";
    const fields: Record<string, string> = {
        model: call.model,
        prompt: request.prompt,
        n: String(Math.max(1, Math.min(15, Math.floor(options.count) || 1))),
        output_format: format,
    };
    if (format === "gif") {
        fields.frame_count = String(Math.max(2, Math.min(16, Math.floor(Number(options.frameCount)) || 8)));
        fields.frame_duration_ms = String(Math.max(50, Math.min(1_000, Math.floor(Number(options.frameDurationMs)) || 120)));
    }
    if (options.size) fields.size = options.size;
    if (options.quality) fields.quality = options.quality;
    if (options.background) fields.background = options.background;
    if (!call.model.includes("gpt-image")) fields.response_format = "b64_json";
    if (!request.images.length) return JSON.stringify(fields);
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    const field = request.images.length > 1 ? "image[]" : "image";
    for (const image of request.images) {
        signal?.throwIfAborted();
        const blob = await readImageBlob(image.storageKey, image.url, { signal });
        form.append(field, blob, "ref.png");
    }
    return form;
}
