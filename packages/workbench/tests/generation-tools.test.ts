import { beforeEach, describe, it } from "node:test";
import { createMemoryStorage } from "./helpers/storage";
import { initializeStorage } from "../src/services/storage/runtime";
import { expect } from "./helpers/expect";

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

const { AGENT_TOOLS, ALL_AGENT_TOOLS, executeAgentTool, executeApplyPrompt, executeEditImage, executeGenerateImage, setCreateWorkspaceOpener } = await import("../src/lib/conversation-agent/tools");
const { createModelChannel, createModelGroup, encodeGroupModel, modelOptionName, useConfigStore } = await import("../src/stores/use-config-store");
const { defaultConfig } = await import("../src/stores/use-config-store");
import type { AgentImageRuntime, CreateWorkspaceRequest } from "../src/lib/conversation-agent/tools";

const imageOption = encodeGroupModel("g-1", "img-1");
const videoOption = encodeGroupModel("g-1", "video-1");

function resetConfig() {
    useConfigStore.setState({
        config: {
            ...defaultConfig,
            channels: [
                createModelChannel({
                    id: "ch-1",
                    name: "测试渠道",
                    baseUrl: "https://example.com",
                    groups: [
                        createModelGroup({
                            id: "g-1",
                            name: "默认分组",
                            apiKey: "sk-test",
                            models: [
                                { name: "img-1", capability: "image" },
                                { name: "img-2", capability: "image" },
                                { name: "video-1", capability: "video" },
                            ],
                        }),
                    ],
                }),
            ],
            imageModel: imageOption,
            videoModel: videoOption,
            size: "1024x1024",
            quality: "auto",
            count: "1",
        },
    });
}

function fakeRuntime(overrides: Partial<AgentImageRuntime> = {}): { runtime: AgentImageRuntime; calls: { generation: unknown[]; edit: unknown[] } } {
    const calls = { generation: [] as unknown[], edit: [] as unknown[] };
    const runtime: AgentImageRuntime = {
        requestGeneration: async (config, prompt, options) => {
            calls.generation.push({ config, prompt, options });
            return Array.from({ length: Math.max(1, Number(config.count) || 1) }, (_, index) => ({
                id: `gen-${index + 1}`,
                dataUrl: "data:image/png;base64,aaa",
            }));
        },
        requestEdit: async (config, prompt, references, options) => {
            calls.edit.push({ config, prompt, references, options });
            return [{ id: "edit-1", dataUrl: "data:image/png;base64,bbb" }];
        },
        uploadImage: async () => ({ url: "blob:fake", storageKey: "images/fake-key", width: 512, height: 512, bytes: 128, mimeType: "image/png" }),
        ...overrides,
    };
    return { runtime, calls };
}

const signal = () => new AbortController().signal;

describe("生成工具定义与模型解析", () => {
    beforeEach(() => {
        resetConfig();
        setCreateWorkspaceOpener(null);
    });

    it("注册 3 个生成工具，并与 8 个画布工具合并为 11 个", () => {
        expect(AGENT_TOOLS.map((tool) => tool.name)).toEqual(["generate_image", "edit_image", "apply_prompt"]);
        expect(ALL_AGENT_TOOLS.length).toBe(11);
        expect(ALL_AGENT_TOOLS.some((tool) => tool.name === "canvas_get_context")).toBe(true);
    });

    it("generate_image 按参数组装 1.0 图片请求并上传返回图片", async () => {
        const { runtime, calls } = fakeRuntime();
        const res = await executeGenerateImage(
            { tool: "generate_image", arguments: { prompt: "一只橘猫", count: 2, background: "transparent" } },
            { signal: signal() },
            runtime,
        );

        expect(res.ok).toBe(true);
        if (res.ok && res.tool === "generate_image") {
            expect(res.count).toBe(2);
            expect(res.images.length).toBe(2);
            expect(res.images[0].storageKey).toBe("images/fake-key");
            expect(res.model).toBe("img-1");
        }
        expect(calls.generation.length).toBe(1);
        const request = calls.generation[0] as { config: { model: string; count: string; background: string; imageFormat?: string }; prompt: string };
        expect(request.config.model).toBe(imageOption);
        expect(request.config.count).toBe("2");
        expect(request.config.background).toBe("transparent");
        expect(request.config.imageFormat).toBe("png");
        expect(request.prompt).toBe("一只橘猫");
    });

    it("generate_image 对 GIF 需求传递格式与帧参数", async () => {
        const { runtime, calls } = fakeRuntime();
        const res = await executeGenerateImage(
            { tool: "generate_image", arguments: { prompt: "一只会动的橘猫", format: "gif", frame_count: 12, frame_duration_ms: 200 } },
            { signal: signal() },
            runtime,
        );
        expect(res.ok).toBe(true);
        expect(calls.generation.length).toBe(1);
        const request = calls.generation[0] as { config: { imageFormat?: string; imageFrameCount?: string; imageFrameDurationMs?: string } };
        expect(request.config.imageFormat).toBe("gif");
        expect(request.config.imageFrameCount).toBe("12");
        expect(request.config.imageFrameDurationMs).toBe("200");
    });

    it("generate_image 在未显式指定格式时按提示词识别 GIF", async () => {
        const { runtime, calls } = fakeRuntime();
        const res = await executeGenerateImage(
            { tool: "generate_image", arguments: { prompt: "做一张会动的橘猫表情包" } },
            { signal: signal() },
            runtime,
        );
        expect(res.ok).toBe(true);
        const request = calls.generation[0] as { config: { imageFormat?: string; imageFrameCount?: string } };
        expect(request.config.imageFormat).toBe("gif");
        expect(request.config.imageFrameCount).toBe("8");
    });

    it("generate_image 缺少提示词时返回参数错误", async () => {
        const { runtime } = fakeRuntime();
        const res = await executeGenerateImage({ tool: "generate_image", arguments: { prompt: "  " } }, { signal: signal() }, runtime);
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe("invalid_args");
    });

    it("edit_image 把参考图的 storageKey 传给 1.0 改图请求", async () => {
        const { runtime, calls } = fakeRuntime();
        const references = [{ id: "ref-1", storageKey: "images/ref-key", width: 512, height: 512, prompt: "原图", model: "img-1" }];
        const res = await executeEditImage(
            { tool: "edit_image", arguments: { prompt: "改成水彩风格", size: "768x1024" } },
            { signal: signal(), references },
            runtime,
        );

        expect(res.ok).toBe(true);
        if (res.ok && res.tool === "edit_image") {
            expect(res.count).toBe(1);
            expect(res.size).toBe("768x1024");
        }
        const request = calls.edit[0] as { references: Array<{ storageKey?: string }> };
        expect(request.references.length).toBe(1);
        expect(request.references[0].storageKey).toBe("images/ref-key");
    });

    it("edit_image 没有参考图时返回参数错误", async () => {
        const { runtime, calls } = fakeRuntime();
        const res = await executeEditImage({ tool: "edit_image", arguments: { prompt: "换背景" } }, { signal: signal() }, runtime);
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe("invalid_args");
        expect(calls.edit.length).toBe(0);
    });
});

describe("apply_prompt 打开创作页", () => {
    let opened: CreateWorkspaceRequest[];

    beforeEach(() => {
        resetConfig();
        opened = [];
        setCreateWorkspaceOpener((request) => opened.push(request));
    });

    it("更新模型与图片参数后打开创作页，并带上运行标记", async () => {
        const res = await executeApplyPrompt(
            {
                tool: "apply_prompt",
                arguments: { target: "image", prompt: "赛博朋克海报", model: "img-1", size: "768x1024", quality: "high", count: 3, run: true },
            },
            { signal: signal() },
        );

        expect(res.ok).toBe(true);
        expect(opened.length).toBe(1);
        expect(opened[0].target).toBe("image");
        expect(opened[0].prompt).toBe("赛博朋克海报");
        expect(opened[0].run).toBe(true);
        expect(opened[0].model).toBe(imageOption);
        expect(opened[0].size).toBe("768x1024");
        expect(opened[0].count).toBe(3);

        const config = useConfigStore.getState().config;
        expect(modelOptionName(config.imageModel)).toBe("img-1");
        expect(config.size).toBe("768x1024");
        expect(config.quality).toBe("high");
        expect(config.count).toBe("3");
    });

    it("未知模型或非法目标返回参数错误且不打开页面", async () => {
        const unknown = await executeApplyPrompt(
            { tool: "apply_prompt", arguments: { target: "image", prompt: "海报", model: "missing-model" } },
            { signal: signal() },
        );
        expect(unknown.ok).toBe(false);
        if (!unknown.ok) expect(unknown.code).toBe("invalid_args");

        const invalidTarget = await executeApplyPrompt({ tool: "apply_prompt", arguments: { target: "audio", prompt: "旁白" } }, { signal: signal() });
        expect(invalidTarget.ok).toBe(false);
        if (!invalidTarget.ok) expect(invalidTarget.code).toBe("invalid_args");
        expect(opened.length).toBe(0);
    });
});

describe("executeAgentTool 统一分发", () => {
    beforeEach(() => {
        resetConfig();
        setCreateWorkspaceOpener(null);
    });

    it("未知工具返回 unsupported", async () => {
        const res = await executeAgentTool({ tool: "unknown_tool", arguments: {} }, { signal: signal() });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe("unsupported");
    });

    it("apply_prompt 经分发后仍会执行", async () => {
        const opened: CreateWorkspaceRequest[] = [];
        setCreateWorkspaceOpener((request) => opened.push(request));
        const res = await executeAgentTool(
            { tool: "apply_prompt", arguments: { target: "video", prompt: "一段产品短片" } },
            { signal: signal() },
        );
        expect(res.ok).toBe(true);
        expect(opened.length).toBe(1);
        expect(opened[0].target).toBe("video");
        expect(opened[0].run).toBe(false);
    });
});
