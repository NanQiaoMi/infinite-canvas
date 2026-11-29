import { beforeEach, describe, it } from "node:test";

import { createMemoryStorage } from "./helpers/storage";
import { initializeStorage } from "../src/services/storage/runtime";
import { expect } from "./helpers/expect";

const localValues = new Map<string, string>();
if (!globalThis.localStorage) {
    Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
            getItem: (key: string) => localValues.get(key) ?? null,
            setItem: (key: string, value: string) => localValues.set(key, value),
            removeItem: (key: string) => localValues.delete(key),
        },
    });
}
initializeStorage(createMemoryStorage());

const { agentHistoryReady, readProjectChats, useAgentChatStore } = await import("../src/stores/use-agent-chat-store");
const { useCanvasStore } = await import("../src/stores/canvas/use-canvas-store");
const {
    agentMessageToChatItem,
    appendAgentMessages,
    applyLegacyImportSessions,
    chatItemToAgentMessage,
    createAgentThread,
    planLegacyImport,
    sanitizeLegacySessions,
    threadForProject,
    threadToAgentMessages,
    threadToAgentSession,
} = await import("../src/lib/conversation-agent/chat-store");
const { formatSessionTitle } = await import("../src/lib/conversation-agent/session-title");
const { useConversationRunStore } = await import("../src/stores/use-conversation-run-store");
import type { AgentMessage, AgentSession } from "../src/lib/conversation-agent/types";

await agentHistoryReady;

function userMessage(id: string, text: string): AgentMessage {
    return { id, role: "user", text, createdAt: 1 };
}

function assistantMessage(id: string, text: string): AgentMessage {
    return { id, role: "assistant", text, promptBlocks: [], createdAt: 2 };
}

function toolMessage(id: string): AgentMessage {
    return {
        id,
        role: "tool",
        call: { tool: "canvas_get_context", arguments: {} },
        result: { tool: "canvas_get_context", ok: false, code: "execution_failed", error: "读取失败" },
        text: "工具执行失败：读取失败",
        createdAt: 3,
    };
}

function legacyCanvasSession(id: string, projectId: string): AgentSession {
    return {
        id,
        title: "在画布上批量生成海报",
        scope: "canvas",
        canvasProjectId: projectId,
        messages: [userMessage(`${id}-u1`, "在画布上批量生成海报"), assistantMessage(`${id}-a1`, "已在画布上排布。")],
        createdAt: 1,
        updatedAt: 2,
    };
}

describe("会话标题提炼", () => {
    it("去掉命令前缀、画布套话与透明图描述，过长时平滑省略", () => {
        expect(formatSessionTitle("在画布上批量生成4张不同风格的赛博朋克猫咪头像，并排排开")).toBe("4张不同风格的赛博朋克猫咪头像，并排...");
        expect(formatSessionTitle("生成png透明图片：一个红苹果")).toBe("一个红苹果");
        expect(formatSessionTitle("生成png透明图片：一个红苹果，高光")).toBe("一个红苹果，高光");
        expect(formatSessionTitle("帮我生成海报素材")).toBe("海报素材");
        expect(formatSessionTitle("生成图片：苹果产品海报")).toBe("苹果产品海报");
        expect(formatSessionTitle("你好你能干什么")).toBe("你好你能干什么");
        expect(formatSessionTitle("/image 一只戴帽子的猫")).toBe("一只戴帽子的猫");
    });
});

describe("AgentMessage 与 1.0 chat item 互转", () => {
    it("用户消息保留富文本、附件与 agentMessage", () => {
        const message: AgentMessage = {
            id: "u-1",
            role: "user",
            text: "参考这张图继续改",
            attachments: [{ id: "img-1", storageKey: "images/cat.png", width: 512, height: 512, prompt: "猫", model: "img-1" }],
            createdAt: 1,
        };
        const item = agentMessageToChatItem(message);
        expect(item.role).toBe("user");
        expect(item.agentMessage).toBe(message);
        expect(item.images?.[0]).toEqual({ storageKey: "images/cat.png", name: "img-1.png", width: 512, height: 512, bytes: 0, mimeType: "image/png" });
        expect(chatItemToAgentMessage(item, 99)).toBe(message);
    });

    it("工具消息按结果状态映射为 done/failed，并保留完整调用", () => {
        const message = toolMessage("t-1");
        const item = agentMessageToChatItem(message);
        expect(item.role).toBe("tool");
        expect(item.toolName).toBe("canvas_get_context");
        expect(item.status).toBe("failed");
        expect(chatItemToAgentMessage(item, 99)).toBe(message);
    });

    it("原生 Agent 写入的 item 没有 agentMessage 时按文本降级", () => {
        const user = chatItemToAgentMessage({ id: "native-u", role: "user", text: "你好" }, 42);
        expect(user).toEqual({ id: "native-u", role: "user", text: "你好", createdAt: 42 });
        const assistant = chatItemToAgentMessage({ id: "native-a", role: "assistant", text: "在" }, 42);
        expect(assistant).toEqual({ id: "native-a", role: "assistant", text: "在", promptBlocks: [], createdAt: 42 });
        expect(chatItemToAgentMessage({ id: "native-n", role: "notice", text: "提示" }, 42)).toBeNull();
    });
});

describe("会话写入 1.0 chat store", () => {
    it("创建线程、追加消息并按首条用户消息命名", () => {
        const projectId = useCanvasStore.getState().createProject("会话写入");
        const threadId = createAgentThread(projectId);
        appendAgentMessages(threadId, [userMessage("u-1", "画一只戴帽子的猫"), assistantMessage("a-1", "好的")]);
        const thread = threadForProject(projectId);
        expect(thread?.id).toBe(threadId);
        expect(thread?.title).toBe("画一只戴帽子的猫");
        expect(thread?.items.length).toBe(2);
        expect(threadToAgentMessages(thread!).map((message) => message.id)).toEqual(["u-1", "a-1"]);
    });

    it("重复追加相同消息幂等，线程可还原为画布会话", () => {
        const projectId = useCanvasStore.getState().createProject("幂等追加");
        const threadId = createAgentThread(projectId);
        const message = userMessage("u-dup", "在画布上排布三张图");
        appendAgentMessages(threadId, [message]);
        appendAgentMessages(threadId, [message]);
        const thread = threadForProject(projectId)!;
        expect(thread.items.length).toBe(1);
        const session = threadToAgentSession(thread);
        expect(session.scope).toBe("canvas");
        expect(session.canvasProjectId).toBe(projectId);
        expect(session.messages.map((item) => item.id)).toEqual(["u-dup"]);
    });

    it("agentMessage 随 1.0 chat 记录持久化并能读回", async () => {
        const projectId = useCanvasStore.getState().createProject("持久化");
        const threadId = createAgentThread(projectId);
        appendAgentMessages(threadId, [userMessage("u-1", "画一只猫"), assistantMessage("a-1", "已生成"), toolMessage("t-1")]);
        await useAgentChatStore.getState().flush(projectId);
        const { threads } = await readProjectChats(projectId);
        const stored = threads.find((thread) => thread.id === threadId)!;
        expect(stored.items.length).toBe(3);
        expect(stored.items[0]?.agentMessage?.role).toBe("user");
        expect(stored.items[1]?.agentMessage?.role).toBe("assistant");
        expect(stored.items[2]?.agentMessage?.role).toBe("tool");
        expect(stored.title).toBe("画一只猫");
    });
});

describe("旧 localforage 会话迁移", () => {
    it("sanitize 只接受合法记录：显式 chat 不改判，无主画布会话丢弃", () => {
        const sessions = sanitizeLegacySessions([
            { id: "chat-explicit", scope: "chat", title: "在画布上生成猫咪海报", messages: [{ id: "m1", role: "user", text: "在画布上画猫", createdAt: 1 }], createdAt: 1, updatedAt: 1 },
            { id: "canvas-explicit", scope: "canvas", canvasProjectId: "proj-A", messages: [], createdAt: 2, updatedAt: 2 },
            { id: "legacy-canvas", title: "画布布局", messages: [{ id: "m2", role: "tool", call: { tool: "canvas_get_context", arguments: {} }, createdAt: 3 }], createdAt: 3, updatedAt: 3 },
            { id: "canvas-unowned", scope: "canvas", messages: [{ id: "m3", role: "user", text: "hi", createdAt: 4 }], createdAt: 4, updatedAt: 4 },
            { id: 42 },
        ]);
        const byId = new Map(sessions.map((session) => [session.id, session]));
        expect(byId.get("chat-explicit")?.scope).toBe("chat");
        expect(byId.get("canvas-explicit")?.scope).toBe("canvas");
        expect(byId.get("legacy-canvas")).toBeUndefined();
        expect(byId.get("canvas-unowned")).toBeUndefined();
        expect(byId.size).toBe(2);
    });

    it("只计划当前项目的 canvas 会话，已迁移与空会话跳过", () => {
        const sessions = [
            legacyCanvasSession("canvas-a", "proj-a"),
            legacyCanvasSession("canvas-b", "proj-b"),
            { ...legacyCanvasSession("canvas-empty", "proj-a"), messages: [] },
            { ...legacyCanvasSession("chat-a", "proj-a"), scope: "chat" as const },
        ];
        expect(planLegacyImport(sessions, "proj-a", {}).map((session) => session.id)).toEqual(["canvas-a"]);
        expect(planLegacyImport(sessions, "proj-a", { "canvas-a": "thread-1" })).toEqual([]);
    });

    it("导入后成为 1.0 线程，重复执行不会重复导入", () => {
        const projectId = useCanvasStore.getState().createProject("旧会话迁移");
        localStorage.removeItem("infinite-canvas:conversation-agent-migration");
        const sessions = [legacyCanvasSession("legacy-a", projectId), legacyCanvasSession("legacy-b", "another-project")];
        expect(applyLegacyImportSessions(projectId, sessions)).toBe(1);
        const threads = useAgentChatStore.getState().threads.filter((thread) => thread.projectId === projectId);
        expect(threads.length).toBe(1);
        expect(threads[0].title).toBe("在画布上批量生成海报");
        expect(threads[0].items.length).toBe(2);
        expect(threads[0].items[1].agentMessage?.role).toBe("assistant");
        expect(applyLegacyImportSessions(projectId, sessions)).toBe(0);
        expect(useAgentChatStore.getState().threads.filter((thread) => thread.projectId === projectId).length).toBe(1);
    });
});

describe("会话运行态隔离", () => {
    beforeEach(() => {
        useConversationRunStore.getState().clearAll();
    });

    it("不同会话运行态互不串台，全局只镜像当前会话", () => {
        const store = () => useConversationRunStore.getState();
        store().setSessionRun("session-a", { running: true, streamingText: "A 的流式文字" });
        store().setSessionRun("session-b", { running: true, streamingText: "B 的流式文字" });
        expect(store().running).toBe(false);
        expect(store().streamingText).toBe("");
        store().setActiveSession("session-a");
        expect(store().running).toBe(true);
        expect(store().streamingText).toBe("A 的流式文字");
        store().setActiveSession("session-b");
        expect(store().streamingText).toBe("B 的流式文字");
        expect(store().sessionRuns["session-a"]?.streamingText).toBe("A 的流式文字");
    });

    it("清理单个会话只重置它的运行态，其余会话保留", () => {
        const store = () => useConversationRunStore.getState();
        store().setSessionRun("session-a", { running: true, streamingText: "A 未完成" });
        store().setSessionRun("session-b", { running: true, streamingText: "B 未完成" });
        store().setActiveSession("session-b");
        store().clearSessionRun("session-b");
        expect(store().sessionRuns["session-b"]).toBeUndefined();
        expect(store().running).toBe(false);
        expect(store().streamingText).toBe("");
        expect(store().sessionRuns["session-a"]?.streamingText).toBe("A 未完成");
    });

    it("参考图与输入草稿一次消费后清空", () => {
        const store = () => useConversationRunStore.getState();
        const image = { id: "img-1", storageKey: "images/a.png", width: 10, height: 10, prompt: "", model: "" };
        store().requestReferences([image]);
        expect(store().consumeReferences()).toEqual([image]);
        expect(store().consumeReferences()).toEqual([]);
        store().setComposerDraft("继续优化");
        expect(store().consumeComposerDraft()).toBe("继续优化");
        expect(store().consumeComposerDraft()).toBeNull();
    });
});
