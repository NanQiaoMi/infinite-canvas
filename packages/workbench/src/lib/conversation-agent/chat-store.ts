import localforage from "localforage";

import { useAgentChatStore, type AgentChatItem, type AgentThread } from "@workbench/stores/use-agent-chat-store";

import { resolvePersistedScope } from "./session-select";
import { formatSessionTitle } from "./session-title";
import type { AgentMessage, AgentSession } from "./types";

const LEGACY_STORAGE_KEY = "state";
const MIGRATION_MARKER_KEY = "infinite-canvas:conversation-agent-migration";
const legacyStorage = localforage.createInstance({ name: "infinite-canvas", storeName: "agent_conversations" });

type LegacyMarker = Record<string, string>;

/** 把文本协议消息映射为 1.0 chat item；完整消息放进 agentMessage 随记录一起持久化。 */
export function agentMessageToChatItem(message: AgentMessage): AgentChatItem {
    if (message.role === "user") {
        const images = (message.attachments ?? [])
            .filter((image) => image.storageKey)
            .map((image) => ({ storageKey: image.storageKey as string, name: `${image.id}.png`, width: image.width, height: image.height, bytes: 0, mimeType: "image/png" }));
        return { id: message.id, role: "user", text: message.text, ...(images.length ? { images } : {}), agentMessage: message };
    }
    if (message.role === "assistant") {
        return { id: message.id, role: "assistant", text: message.text, status: "done", agentMessage: message };
    }
    if (message.role === "tool") {
        return { id: message.id, role: "tool", text: message.text, toolName: message.call.tool, status: message.result.ok ? "done" : "failed", agentMessage: message };
    }
    return { id: message.id, role: "error", text: message.text, agentMessage: message };
}

/** 读取 item 的富消息；原生 Agent 写入的 item 没有 agentMessage 时按文本降级。 */
export function chatItemToAgentMessage(item: AgentChatItem, fallbackTime: number): AgentMessage | null {
    if (item.agentMessage) return item.agentMessage;
    if (item.role === "user") {
        const attachments = item.images?.map((image) => ({
            id: image.storageKey || item.id,
            storageKey: image.storageKey,
            width: image.width,
            height: image.height,
            prompt: "",
            model: "",
        }));
        return { id: item.id, role: "user", text: item.text, ...(attachments?.length ? { attachments } : {}), createdAt: fallbackTime };
    }
    if (item.role === "assistant") return { id: item.id, role: "assistant", text: item.text, promptBlocks: [], createdAt: fallbackTime };
    if (item.role === "error") return { id: item.id, role: "error", text: item.text, createdAt: fallbackTime };
    return null;
}

export function threadToAgentMessages(thread: AgentThread): AgentMessage[] {
    const fallbackTime = Date.parse(thread.updatedAt) || Date.now();
    return thread.items.flatMap((item) => {
        const message = chatItemToAgentMessage(item, fallbackTime);
        return message ? [message] : [];
    });
}

export function threadToAgentSession(thread: AgentThread): AgentSession {
    const timestamp = Date.parse(thread.updatedAt) || Date.now();
    return {
        id: thread.id,
        title: thread.title,
        messages: threadToAgentMessages(thread),
        createdAt: timestamp,
        updatedAt: timestamp,
        scope: "canvas",
        canvasProjectId: thread.projectId,
    };
}

export function threadForProject(projectId: string): AgentThread | null {
    const state = useAgentChatStore.getState();
    const activeId = state.activeThreadIds[projectId];
    return state.threads.find((thread) => thread.id === activeId && thread.projectId === projectId) ?? null;
}

export function selectThreadForProject(projectId: string, threadId: string) {
    useAgentChatStore.getState().selectThread(projectId, threadId);
}

export function createAgentThread(projectId: string, title?: string): string {
    const threadId = useAgentChatStore.getState().createThread(projectId);
    if (title?.trim()) useAgentChatStore.getState().updateThread(threadId, { title: title.trim() });
    return threadId;
}

/** 追加消息并维护会话标题；重复 id 会被忽略，便于重试/重复回写时幂等。 */
export function appendAgentMessages(threadId: string, messages: AgentMessage[]): void {
    if (!messages.length) return;
    const state = useAgentChatStore.getState();
    const thread = state.threads.find((item) => item.id === threadId);
    if (!thread) throw new Error("THREAD_NOT_FOUND");
    const existing = new Set(thread.items.map((item) => item.id));
    const additions = messages.filter((message) => !existing.has(message.id)).map(agentMessageToChatItem);
    if (!additions.length) return;
    const firstUser = thread.items.some((item) => item.role === "user") ? undefined : messages.find((message) => message.role === "user");
    const title = thread.title === "新对话" && firstUser?.text ? formatSessionTitle(firstUser.text) : thread.title;
    useAgentChatStore.getState().updateThread(threadId, {
        items: [...thread.items, ...additions],
        ...(title !== thread.title ? { title } : {}),
    });
}

export function appendAgentMessage(threadId: string, message: AgentMessage): void {
    appendAgentMessages(threadId, [message]);
}

function readMarker(): LegacyMarker {
    try {
        const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(MIGRATION_MARKER_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === "object" ? parsed as LegacyMarker : {};
    } catch {
        return {};
    }
}

function writeMarker(marker: LegacyMarker) {
    try {
        if (typeof localStorage !== "undefined") localStorage.setItem(MIGRATION_MARKER_KEY, JSON.stringify(marker));
    } catch {
        // 迁移标记写入失败时下次会重复导入，由 marker 内的旧 id 去重。
    }
}

function sanitizeLegacyMessages(value: unknown): AgentMessage[] {
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is AgentMessage => {
        if (!item || typeof item !== "object") return false;
        const record = item as Record<string, unknown>;
        return typeof record.id === "string" && ["user", "assistant", "tool", "error"].includes(String(record.role));
    }).map((message) => message.role === "assistant" ? { ...message, promptBlocks: Array.isArray(message.promptBlocks) ? message.promptBlocks : [] } : message);
}

export function sanitizeLegacySessions(value: unknown): AgentSession[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const record = item as Record<string, unknown>;
        if (typeof record.id !== "string" || !record.id) return [];
        const scope = resolvePersistedScope(record);
        const canvasProjectId = scope === "canvas" && typeof record.canvasProjectId === "string" ? record.canvasProjectId : undefined;
        if (scope === "canvas" && !canvasProjectId) return [];
        return [{
            id: record.id,
            title: String(record.title || ""),
            scope,
            ...(canvasProjectId ? { canvasProjectId } : {}),
            messages: sanitizeLegacyMessages(record.messages),
            createdAt: Number(record.createdAt) || Date.now(),
            updatedAt: Number(record.updatedAt) || Date.now(),
        }];
    });
}

export async function readLegacySessions(): Promise<AgentSession[]> {
    try {
        const saved = await legacyStorage.getItem<{ sessions?: unknown }>(LEGACY_STORAGE_KEY);
        return sanitizeLegacySessions(saved?.sessions);
    } catch {
        return [];
    }
}

/** 只迁移绑定当前画布项目、有内容且尚未迁移过的 canvas 会话；旧 chat 会话没有项目归属，保持原样。 */
export function planLegacyImport(sessions: AgentSession[], projectId: string, marker: LegacyMarker = readMarker()): AgentSession[] {
    return sessions.filter((session) => session.scope === "canvas" && session.canvasProjectId === projectId && !marker[session.id] && session.messages.length > 0);
}

export function applyLegacyImportSessions(projectId: string, sessions: AgentSession[]): number {
    const marker = readMarker();
    const pending = planLegacyImport(sessions, projectId, marker);
    let imported = 0;
    for (const session of pending) {
        const threadId = createAgentThread(projectId);
        const firstUser = session.messages.find((message) => message.role === "user");
        const title = session.title.trim() || (firstUser?.text ? formatSessionTitle(firstUser.text) : "") || "画布对话";
        useAgentChatStore.getState().updateThread(threadId, {
            title,
            items: session.messages.map(agentMessageToChatItem),
        });
        marker[session.id] = threadId;
        writeMarker(marker);
        imported += 1;
    }
    return imported;
}

/** 画布面板打开项目时调用；读取旧 localforage 数据并把 canvas 会话导入 1.0 chat 存储。 */
export async function migrateLegacySessionsForProject(projectId: string): Promise<number> {
    const sessions = await readLegacySessions();
    return applyLegacyImportSessions(projectId, sessions);
}
