import { nanoid } from "nanoid";

import { requestEdit, requestGeneration } from "@workbench/services/api/image";
import { uploadImage, type UploadedImage } from "@workbench/services/image-storage";
import { modelOptionName, selectableModelsByCapability, useConfigStore, type AiConfig } from "@workbench/stores/use-config-store";
import type { ReferenceImage } from "@workbench/types/image";

import { inferImageSizeFromPrompt } from "./aspect-ratio";
import { CANVAS_AGENT_TOOLS, executeCanvasAgentTool, isCanvasTool } from "./canvas-tools";
import { isRetryableGenerationError, pickFallbackImageModel, runWithGenerationRetry } from "./generation-retry";
import { validateArguments } from "./protocol";
import type { AgentImageRef, AgentToolCall, AgentToolDefinition, AgentToolErrorCode, AgentToolResult } from "./types";

export const AGENT_TOOLS: AgentToolDefinition[] = [
    {
        name: "generate_image",
        description: "根据提示词生成图片。仅在用户明确要求生成/修改图片时调用；返回图片引用信息。",
        parameters: {
            type: "object",
            properties: {
                prompt: { type: "string", description: "完整的生图提示词" },
                count: { type: "integer", minimum: 1, maximum: 12, description: "生成张数，默认 1，最多 12" },
                size: {
                    type: "string",
                    description: "画幅尺寸/比例（可选，推荐由你根据画面自行判断）。如 1024x1024、1536x1024、1024x1536、768x1024、864x1536、1536x864 等；省略时系统按提示词自动推断，不必套用固定比例。",
                },
                quality: { type: "string", enum: ["low", "medium", "high", "xhigh", "max"], description: "质量，省略时使用默认质量" },
                background: {
                    type: "string",
                    enum: ["transparent", "auto"],
                    description: "背景模式。当用户明确要求「透明底 / 透明背景 / 透明图 / PNG透明图片」时必须传 \"transparent\"；默认为 \"auto\"",
                },
                format: {
                    type: "string",
                    enum: ["png", "gif"],
                    description: "图片输出格式，默认 png。用户明确要动图时传 gif；需要上游图片服务支持 GIF。",
                },
                frame_count: { type: "integer", minimum: 2, maximum: 16, description: "GIF 动图帧数，默认 8（仅 format 为 gif 时生效）" },
                frame_duration_ms: { type: "integer", minimum: 50, maximum: 1000, description: "GIF 每帧时长（毫秒），默认 120（仅 format 为 gif 时生效）" },
                model: { type: "string", description: "图片模型名；必须是当前可用图片模型之一" },
            },
            required: ["prompt"],
        },
    },
    {
        name: "edit_image",
        description: "基于用户本轮提供的参考图修改图片（换风格、改背景、加元素等）。参考图由系统自动传入，arguments 只需要 prompt；没有参考图时改用 generate_image。",
        parameters: {
            type: "object",
            properties: {
                prompt: { type: "string", description: "修改要求/提示词" },
                count: { type: "integer", minimum: 1, maximum: 12, description: "生成张数，默认 1，最多 12" },
                size: {
                    type: "string",
                    description: "画幅尺寸/比例（可选）。省略时沿用参考图尺寸或由系统按修改场景推断。",
                },
                quality: { type: "string", enum: ["low", "medium", "high", "xhigh", "max"] },
                background: { type: "string", enum: ["transparent", "auto"] },
                model: { type: "string", description: "图片模型名；必须是当前可用图片模型之一" },
            },
            required: ["prompt"],
        },
    },
    {
        name: "apply_prompt",
        description: "把提示词和参数带入创作页，供用户手动生成；默认不自动运行。",
        parameters: {
            type: "object",
            properties: {
                target: { type: "string", enum: ["image", "video"], description: "目标创作类型" },
                prompt: { type: "string", description: "要填入的提示词" },
                model: { type: "string", description: "该能力下可用的模型名" },
                size: { type: "string", description: "生图尺寸（仅 image）" },
                quality: { type: "string", description: "生图质量（仅 image）" },
                count: { type: "integer", minimum: 1, maximum: 9, description: "生成张数（仅 image）" },
                run: { type: "boolean", description: "是否同时开始生成，默认 false" },
            },
            required: ["target", "prompt"],
        },
    },
];

export const ALL_AGENT_TOOLS: AgentToolDefinition[] = [...AGENT_TOOLS, ...CANVAS_AGENT_TOOLS];

/** 生图执行依赖；默认使用 1.0 的图片服务，测试可注入替身。 */
export type AgentImageRuntime = {
    requestGeneration: typeof requestGeneration;
    requestEdit: typeof requestEdit;
    uploadImage: (input: string) => Promise<UploadedImage>;
};

const defaultImageRuntime: AgentImageRuntime = { requestGeneration, requestEdit, uploadImage };

/** 创作页跳转由 UI 层注册；未注册时退回整页导航。 */
export type CreateWorkspaceRequest = {
    target: "image" | "video";
    prompt: string;
    run: boolean;
    model?: string;
    size?: string;
    quality?: string;
    count?: number;
};

type CreateWorkspaceOpener = (request: CreateWorkspaceRequest) => void;
let createWorkspaceOpener: CreateWorkspaceOpener | null = null;

export function setCreateWorkspaceOpener(opener: CreateWorkspaceOpener | null) {
    createWorkspaceOpener = opener;
}

function openCreateWorkspace(request: CreateWorkspaceRequest): boolean {
    if (createWorkspaceOpener) {
        createWorkspaceOpener(request);
        return true;
    }
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams({ prompt: request.prompt, type: request.target });
    if (request.run) params.set("run", "1");
    window.location.assign(`/create?${params.toString()}`);
    return true;
}

function failure(tool: string, code: AgentToolErrorCode, error: string): AgentToolResult {
    return { tool, ok: false, code, error };
}

function normalizeError(error: unknown) {
    if (error instanceof Error) return error.message || String(error);
    return String(error);
}

function cancelFailure(tool: string) {
    return failure(tool, "canceled", "操作已取消");
}

function imageModelOptions() {
    return selectableModelsByCapability(useConfigStore.getState().config, "image");
}

function resolveImageModelOption(requested: string): { option: string } | { error: string } {
    const config = useConfigStore.getState().config;
    const options = selectableModelsByCapability(config, "image");
    if (!options.length) return { error: "未配置可用的图片模型，请先在设置中添加图片模型。" };
    const name = requested.trim();
    if (name) {
        const matched =
            options.find((option) => option === name) ??
            options.find((option) => modelOptionName(option) === name) ??
            options.find((option) => modelOptionName(option).toLowerCase() === name.toLowerCase());
        if (matched) return { option: matched };
    }
    const preferred = options.find((option) => option === config.imageModel) ?? options.find((option) => modelOptionName(option) === config.imageModel) ?? options[0];
    return { option: preferred };
}

function referenceImages(references: AgentImageRef[] | undefined): ReferenceImage[] {
    return (references ?? [])
        .filter((reference) => reference.storageKey)
        .map((reference) => ({ id: reference.id, name: `${reference.id}.png`, type: "image/png", storageKey: reference.storageKey }));
}

function toAgentImages(stored: UploadedImage[], prompt: string, model: string): AgentImageRef[] {
    return stored.map((image) => ({
        id: `img_${nanoid(6)}`,
        storageKey: image.storageKey,
        width: image.width,
        height: image.height,
        prompt,
        model,
    }));
}

async function finalizeGenerated(
    generated: Array<{ dataUrl: string }>,
    runtime: AgentImageRuntime,
    prompt: string,
    modelOption: string,
    size: string,
): Promise<AgentToolResult> {
    if (!generated.length) return failure("generate_image", "execution_failed", "模型未返回图片");
    const model = modelOptionName(modelOption);
    const stored = await Promise.all(generated.map((image) => runtime.uploadImage(image.dataUrl)));
    return {
        tool: "generate_image",
        ok: true,
        images: toAgentImages(stored, prompt, model),
        model,
        size,
        count: stored.length,
    };
}

export async function executeGenerateImage(
    call: AgentToolCall,
    context: { signal: AbortSignal },
    runtime: AgentImageRuntime = defaultImageRuntime,
): Promise<AgentToolResult> {
    const args = call.arguments;
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt) return failure("generate_image", "invalid_args", "提示词不能为空");
    // 模型显式传 png 时尊重选择；未传格式但提示词明确要动图时自动按 GIF 请求。
    const gif = args.format === "gif" || (args.format !== "png" && /动图|动态表情包|动态图|\bgif\b|会动的/i.test(prompt));
    const resolved = resolveImageModelOption(typeof args.model === "string" ? args.model : "");
    if ("error" in resolved) return failure("generate_image", "invalid_args", resolved.error);

    const config = useConfigStore.getState().config;
    const count = Math.max(1, Math.min(12, typeof args.count === "number" ? args.count : 1));
    const modelOption = resolved.option;
    const requestedSize = typeof args.size === "string" && args.size.trim() ? args.size.trim() : "";
    const size = requestedSize || inferImageSizeFromPrompt(prompt, config.size);
    const generationConfig: AiConfig = {
        ...config,
        model: modelOption,
        count: String(count),
        size,
        imageFormat: gif ? "gif" : "png",
        ...(gif
            ? {
                  imageFrameCount: String(Math.max(2, Math.min(16, Math.floor(Number(args.frame_count)) || 8))),
                  imageFrameDurationMs: String(Math.max(50, Math.min(1000, Math.floor(Number(args.frame_duration_ms)) || 120))),
              }
            : {}),
        ...(typeof args.quality === "string" ? { quality: args.quality } : {}),
        ...(typeof args.background === "string" ? { background: args.background } : {}),
    };
    const options = { signal: context.signal };

    try {
        const generated = await runWithGenerationRetry(() => runtime.requestGeneration(generationConfig, prompt, options), context.signal);
        return await finalizeGenerated(generated, runtime, prompt, modelOption, generationConfig.size);
    } catch (error) {
        if (context.signal.aborted) return cancelFailure("generate_image");
        // 可恢复失败：自动降级到同能力的另一个图片模型再试一次，避免单个模型抖动导致整次生成失败。
        const fallbackOption = isRetryableGenerationError(error) ? pickFallbackImageModel(imageModelOptions(), modelOption, false) : null;
        if (fallbackOption) {
            try {
                const generated = await runtime.requestGeneration({ ...generationConfig, model: fallbackOption }, prompt, options);
                return await finalizeGenerated(generated, runtime, prompt, fallbackOption, generationConfig.size);
            } catch (fallbackError) {
                if (context.signal.aborted) return cancelFailure("generate_image");
                return failure("generate_image", "execution_failed", normalizeError(fallbackError));
            }
        }
        return failure("generate_image", "execution_failed", normalizeError(error));
    }
}

export async function executeEditImage(
    call: AgentToolCall,
    context: { signal: AbortSignal; references?: AgentImageRef[] },
    runtime: AgentImageRuntime = defaultImageRuntime,
): Promise<AgentToolResult> {
    const args = call.arguments;
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt) return failure("edit_image", "invalid_args", "提示词不能为空");
    const references = referenceImages(context.references);
    if (!references.length) return failure("edit_image", "invalid_args", "当前没有可用的参考图");
    const resolved = resolveImageModelOption(typeof args.model === "string" ? args.model : "");
    if ("error" in resolved) return failure("edit_image", "invalid_args", resolved.error);

    const config = useConfigStore.getState().config;
    const count = Math.max(1, Math.min(12, typeof args.count === "number" ? args.count : 1));
    const modelOption = resolved.option;
    const requestedSize = typeof args.size === "string" && args.size.trim() ? args.size.trim() : "";
    const size = requestedSize || inferImageSizeFromPrompt(prompt, config.size);
    const generationConfig: AiConfig = {
        ...config,
        model: modelOption,
        count: String(count),
        size,
        ...(typeof args.quality === "string" ? { quality: args.quality } : {}),
        ...(typeof args.background === "string" ? { background: args.background } : {}),
    };

    try {
        const generated = await runWithGenerationRetry(() => runtime.requestEdit(generationConfig, prompt, references, { signal: context.signal }), context.signal);
        if (!generated.length) return failure("edit_image", "execution_failed", "模型未返回图片");
        const model = modelOptionName(modelOption);
        const stored = await Promise.all(generated.map((image) => runtime.uploadImage(image.dataUrl)));
        return {
            tool: "edit_image",
            ok: true,
            images: toAgentImages(stored, prompt, model),
            model,
            size: generationConfig.size,
            count: stored.length,
        };
    } catch (error) {
        if (context.signal.aborted) return cancelFailure("edit_image");
        return failure("edit_image", "execution_failed", normalizeError(error));
    }
}

export async function executeApplyPrompt(call: AgentToolCall, context: { signal: AbortSignal }): Promise<AgentToolResult> {
    const args = call.arguments;
    if (context.signal.aborted) return cancelFailure("apply_prompt");
    const target = args.target === "video" ? "video" : args.target === "image" ? "image" : null;
    if (!target) return failure("apply_prompt", "invalid_args", "目标必须是 image 或 video");
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt) return failure("apply_prompt", "invalid_args", "提示词不能为空");

    const configStore = useConfigStore.getState();
    const capability = target === "image" ? "image" : "video";
    let matchedModel: string | undefined;
    if (typeof args.model === "string" && args.model.trim()) {
        const options = selectableModelsByCapability(configStore.config, capability);
        const name = args.model.trim();
        matchedModel = options.find((option) => option === name) ?? options.find((option) => modelOptionName(option) === name);
        if (!matchedModel) return failure("apply_prompt", "invalid_args", `未知模型: ${name}`);
        configStore.updateConfig(target === "image" ? "imageModel" : "videoModel", matchedModel);
    }
    if (target === "image") {
        if (typeof args.size === "string" && args.size.trim()) configStore.updateConfig("size", args.size.trim());
        if (typeof args.quality === "string" && args.quality.trim()) configStore.updateConfig("quality", args.quality.trim());
        if (typeof args.count === "number") configStore.updateConfig("count", String(Math.max(1, Math.min(9, args.count))));
    }

    const run = args.run === true;
    const opened = openCreateWorkspace({
        target,
        prompt,
        run,
        ...(matchedModel ? { model: matchedModel } : {}),
        ...(typeof args.size === "string" && args.size.trim() ? { size: args.size.trim() } : {}),
        ...(typeof args.quality === "string" && args.quality.trim() ? { quality: args.quality.trim() } : {}),
        ...(typeof args.count === "number" ? { count: Math.max(1, Math.min(9, args.count)) } : {}),
    });
    if (!opened) return failure("apply_prompt", "execution_failed", "当前环境无法打开创作页");
    return { tool: "apply_prompt", ok: true, target, prompt };
}

export async function executeAgentTool(
    call: AgentToolCall,
    context: { signal: AbortSignal; references?: AgentImageRef[]; sessionId?: string },
): Promise<AgentToolResult> {
    const definition = ALL_AGENT_TOOLS.find((tool) => tool.name === call.tool);
    if (!definition) return failure(call.tool || "unknown", "unsupported", `不支持的工具: ${call.tool || "?"}`);
    const validation = validateArguments(definition.parameters, call.arguments);
    if (!validation.ok) return failure(call.tool, "invalid_args", validation.error);
    try {
        if (isCanvasTool(call.tool)) return await executeCanvasAgentTool(call);
        if (call.tool === "generate_image") return await executeGenerateImage({ ...call, arguments: validation.value }, context);
        if (call.tool === "edit_image") return await executeEditImage({ ...call, arguments: validation.value }, context);
        return await executeApplyPrompt({ ...call, arguments: validation.value }, context);
    } catch (error) {
        if (context.signal.aborted) return cancelFailure(call.tool);
        return failure(call.tool, "execution_failed", normalizeError(error));
    }
}
