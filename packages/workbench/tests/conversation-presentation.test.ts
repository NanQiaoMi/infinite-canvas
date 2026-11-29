import { describe, it } from "node:test";

import { expect } from "./helpers/expect";
import { formatToolInvocationDetail, formatToolName, formatToolResultSummary } from "../src/lib/conversation-agent/presentation";
import type { AgentToolResult } from "../src/lib/conversation-agent/types";

describe("画布助手工具卡片文案", () => {
    it("工具名覆盖生成与画布操作，未知工具原样展示", () => {
        expect(formatToolName("generate_image")).toBe("生成图片");
        expect(formatToolName("canvas_batch_generate_nodes")).toBe("批量排布生成");
        expect(formatToolName("custom_tool")).toBe("custom_tool");
        expect(formatToolName("")).toBe("画布操作");
    });

    it("折叠卡片优先展示提示词、标题或批量任务数", () => {
        expect(formatToolInvocationDetail({ tool: "generate_image", arguments: { prompt: "  一只猫 " } })).toBe("一只猫");
        expect(formatToolInvocationDetail({ tool: "canvas_create_text_node", arguments: { title: "分镜" } })).toBe("分镜");
        expect(formatToolInvocationDetail({ tool: "canvas_batch_generate_nodes", arguments: { tasks: [{}, {}, {}] } })).toBe("3 个生成任务");
        expect(formatToolInvocationDetail({ tool: "canvas_get_context", arguments: {} })).toBe("");
    });

    it("生成结果摘要包含张数与尺寸", () => {
        const result: AgentToolResult = { tool: "generate_image", ok: true, images: [], model: "img-1", size: "1024x1024", count: 2 };
        expect(formatToolResultSummary(result)).toBe("2 张 · 1024x1024");
    });

    it("画布结果摘要按工具类型给出节点与布局信息", () => {
        expect(formatToolResultSummary({ tool: "canvas_batch_generate_nodes", ok: true, count: 4, layout: "grid", nodes: [] })).toBe("4 个节点 · grid");
        expect(formatToolResultSummary({ tool: "canvas_delete_nodes", ok: true, deletedCount: 3, deletedIds: ["a", "b", "c"] })).toBe("已删除 3 个");
        expect(formatToolResultSummary({ tool: "canvas_get_context", ok: true, projectId: "p", title: "画布", nodeCount: 6, selectedNodeIds: [], nodes: [], connections: [] })).toBe("6 个节点");
        expect(formatToolResultSummary({ tool: "apply_prompt", ok: true, target: "video", prompt: "镜头" })).toBe("已填入视频工作台");
    });

    it("失败与取消只显示状态，错误正文留在展开区", () => {
        expect(formatToolResultSummary({ tool: "generate_image", ok: false, code: "execution_failed", error: "模型未返回图片" })).toBe("失败");
        expect(formatToolResultSummary({ tool: "canvas_update_node", ok: false, code: "canceled", error: "已取消" })).toBe("已取消");
    });
});
