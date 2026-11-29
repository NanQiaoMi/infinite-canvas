import { create } from "zustand";

import type { AgentIntent } from "@workbench/lib/conversation-agent/intent";
import type { AgentImageRef, AgentLaunchContext, AgentStep, AgentToolCall, AgentToolResult } from "@workbench/lib/conversation-agent/types";

export type SessionRunState = {
    running: boolean;
    streamingText: string;
    runningTool: AgentToolCall | null;
    steps: AgentStep[];
    completedToolResults: Array<{ id: string; call: AgentToolCall; result: AgentToolResult }>;
    turnStartedAt: number;
    intent: AgentIntent | null;
    turnId: string | null;
};

export function createSessionRunState(): SessionRunState {
    return {
        running: false,
        streamingText: "",
        runningTool: null,
        steps: [],
        completedToolResults: [],
        turnStartedAt: 0,
        intent: null,
        turnId: null,
    };
}

type ConversationRunStore = {
    /** 当前画布面板选中的线程；仅用于把运行态镜像到面板。会话列表由 use-agent-chat-store 管理。 */
    activeSessionId: string | null;
    sessionRuns: Record<string, SessionRunState>;
    streamingText: string;
    running: boolean;
    runningTool: AgentToolCall | null;
    launchContext: AgentLaunchContext | null;
    artifact: AgentImageRef | null;
    pendingReference: AgentImageRef | null;
    pendingReferences: AgentImageRef[];
    composerDraft: string | null;
    setActiveSession: (id: string | null) => void;
    setSessionRun: (sessionId: string, updater: Partial<SessionRunState> | ((prev: SessionRunState) => SessionRunState)) => void;
    clearSessionRun: (sessionId: string) => void;
    setStreamingText: (text: string) => void;
    setRunning: (running: boolean) => void;
    setRunningTool: (call: AgentToolCall | null) => void;
    setLaunchContext: (context: AgentLaunchContext | null) => void;
    openArtifact: (image: AgentImageRef) => void;
    closeArtifact: () => void;
    requestReference: (image: AgentImageRef) => void;
    requestReferences: (images: AgentImageRef[]) => void;
    consumeReference: () => AgentImageRef | null;
    consumeReferences: () => AgentImageRef[];
    setComposerDraft: (text: string) => void;
    consumeComposerDraft: () => string | null;
    clearAll: () => void;
};

export const useConversationRunStore = create<ConversationRunStore>()((set, get) => ({
    activeSessionId: null,
    sessionRuns: {},
    streamingText: "",
    running: false,
    runningTool: null,
    launchContext: null,
    artifact: null,
    pendingReference: null,
    pendingReferences: [],
    composerDraft: null,
    setActiveSession: (id) => {
        const targetRun = id ? get().sessionRuns[id] : undefined;
        set({
            activeSessionId: id,
            streamingText: targetRun?.streamingText ?? "",
            runningTool: targetRun?.runningTool ?? null,
            running: targetRun?.running ?? false,
        });
    },
    setSessionRun: (sessionId, updater) => {
        set((state) => {
            const current = state.sessionRuns[sessionId] ?? createSessionRunState();
            const next = typeof updater === "function" ? updater(current) : { ...current, ...updater };
            const isActive = state.activeSessionId === sessionId;
            return {
                sessionRuns: { ...state.sessionRuns, [sessionId]: next },
                ...(isActive
                    ? {
                          running: next.running,
                          streamingText: next.streamingText,
                          runningTool: next.runningTool,
                      }
                    : {}),
            };
        });
    },
    clearSessionRun: (sessionId) => {
        set((state) => {
            const nextRuns = { ...state.sessionRuns };
            delete nextRuns[sessionId];
            if (state.activeSessionId !== sessionId) return { sessionRuns: nextRuns };
            return { sessionRuns: nextRuns, running: false, streamingText: "", runningTool: null };
        });
    },
    setStreamingText: (text) => set({ streamingText: text }),
    setRunning: (running) => set({ running, ...(running ? {} : { streamingText: "", runningTool: null }) }),
    setRunningTool: (call) => set({ runningTool: call }),
    setLaunchContext: (context) => set({ launchContext: context }),
    openArtifact: (image) => set({ artifact: image }),
    closeArtifact: () => set({ artifact: null }),
    requestReference: (image) => set((state) => ({ pendingReference: image, pendingReferences: [...state.pendingReferences, image] })),
    requestReferences: (images) => set((state) => ({ pendingReferences: [...state.pendingReferences, ...images], pendingReference: images[0] ?? state.pendingReference })),
    consumeReference: () => {
        const reference = get().pendingReference;
        if (reference) set({ pendingReference: null });
        return reference;
    },
    consumeReferences: () => {
        const list = get().pendingReferences;
        if (list.length) set({ pendingReferences: [], pendingReference: null });
        return list;
    },
    setComposerDraft: (text) => set({ composerDraft: text }),
    consumeComposerDraft: () => {
        const draft = get().composerDraft;
        if (draft !== null) set({ composerDraft: null });
        return draft;
    },
    clearAll: () => set({
        activeSessionId: null,
        sessionRuns: {},
        streamingText: "",
        running: false,
        runningTool: null,
        launchContext: null,
        artifact: null,
        pendingReference: null,
        pendingReferences: [],
        composerDraft: null,
    }),
}));
