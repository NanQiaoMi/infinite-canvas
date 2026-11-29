import type { AgentToolCall, AgentToolResult } from "./types";

const toolNames: Record<string, string> = {
    generate_image: "生成图片",
    edit_image: "修改图片",
    apply_prompt: "填入工作台",
    canvas_get_context: "读取画布",
    canvas_create_image_node: "创建生图节点",
    canvas_batch_generate_nodes: "批量排布生成",
    canvas_create_text_node: "创建文本便签",
    canvas_update_node: "更新节点",
    canvas_connect_nodes: "连接节点",
    canvas_delete_nodes: "删除节点",
    canvas_focus_nodes: "聚焦节点",
};

export function formatToolName(tool: string): string {
    return toolNames[tool] || tool || "画布操作";
}

/** 折叠卡片副标题：优先展示用户能认出这次操作的自然语言参数。 */
export function formatToolInvocationDetail(call: AgentToolCall): string {
    const prompt = typeof call.arguments.prompt === "string" ? call.arguments.prompt.trim() : "";
    if (prompt) return prompt;
    const title = typeof call.arguments.title === "string" ? call.arguments.title.trim() : "";
    if (title) return title;
    if (call.tool === "canvas_batch_generate_nodes" && Array.isArray(call.arguments.tasks)) return `${call.arguments.tasks.length} 个生成任务`;
    if (call.tool === "canvas_delete_nodes" && Array.isArray(call.arguments.nodeIds)) return `${call.arguments.nodeIds.length} 个节点`;
    if (typeof call.arguments.text === "string" && call.arguments.text.trim()) return call.arguments.text.trim().slice(0, 60);
    return "";
}

/** 工具结果的一行摘要；失败时只给状态，具体原因放在展开区。 */
export function formatToolResultSummary(result: AgentToolResult): string {
    if (!result.ok) return result.code === "canceled" ? "已取消" : "失败";
    if (result.tool === "generate_image" || result.tool === "edit_image") return `${result.count} 张 · ${result.size}`;
    if (result.tool === "canvas_create_image_node") return `${result.size} · 已创建`;
    if (result.tool === "canvas_batch_generate_nodes") return `${result.count} 个节点 · ${result.layout}`;
    if (result.tool === "canvas_create_text_node") return "已创建便签";
    if (result.tool === "canvas_update_node") return `已更新 ${result.updatedFields.length} 项`;
    if (result.tool === "canvas_connect_nodes") return "已建立连线";
    if (result.tool === "canvas_delete_nodes") return `已删除 ${result.deletedCount} 个`;
    if (result.tool === "canvas_focus_nodes") return `已聚焦 ${result.focusedCount} 个`;
    if (result.tool === "canvas_get_context") return `${result.nodeCount} 个节点`;
    if (result.tool === "apply_prompt") return result.target === "video" ? "已填入视频工作台" : "已填入图片工作台";
    return "完成";
}
