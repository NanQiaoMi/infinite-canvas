import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { ArrowUp, Sparkles, Square } from "lucide-react";
import { nanoid } from "nanoid";

import { Conversation, ConversationContent, ConversationScrollButton } from "@workbench/components/ai-elements/conversation";
import { Shimmer } from "@workbench/components/ai-elements/shimmer";
import { ModelPicker } from "@workbench/components/model-picker";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { recordDiagnostic } from "@workbench/lib/conversation-agent/diagnostics";
import { formatAgentToolStepLabel, getInitialUnderstandStepLabel } from "@workbench/lib/conversation-agent/formatters";
import { detectAgentIntent } from "@workbench/lib/conversation-agent/intent";
import { appendAgentMessages, createAgentThread, migrateLegacySessionsForProject, threadToAgentMessages } from "@workbench/lib/conversation-agent/chat-store";
import { runAgentTurn } from "@workbench/lib/conversation-agent/runtime";
import { matchesCanvasProject } from "@workbench/lib/conversation-agent/session-select";
import { ALL_AGENT_TOOLS, executeAgentTool, setCreateWorkspaceOpener } from "@workbench/lib/conversation-agent/tools";
import type { AgentContextInput, AgentEvent, AgentImageRef, AgentMessage, AgentModelCall, AgentStep, AgentToolCall, AgentToolResult } from "@workbench/lib/conversation-agent/types";
import { serializeToolResult } from "@workbench/lib/conversation-agent/protocol";
import { requestConversationTurn } from "@workbench/services/api/conversation";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { useAgentChatStore } from "@workbench/stores/use-agent-chat-store";
import { useAgentStore } from "@workbench/stores/use-agent-store";
import { createSessionRunState, useConversationRunStore } from "@workbench/stores/use-conversation-run-store";
import { modelOptionName, selectableModelsByCapability, useConfigStore } from "@workbench/stores/use-config-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";

import { AgentStepTrail, CanvasAssistantMessage, StreamingAssistantMessage } from "./canvas-assistant-message";
import "./agent-chat.css";

const starterPrompts = [
    { label: "🎨 拆解海报多素材", text: "帮我做一张科幻机甲海报，把任务拆分为主体机甲、装饰边框和微标等透明底素材在画布上排开生成" },
    { label: "✨ 批量生成 4 张头像", text: "在画布上批量生成4张不同风格的赛博朋克猫咪头像，并排排开" },
    { label: "📦 生成透明底图标", text: "在画布上生成一套 3 个透明底游戏魔法药水图标（红色生命、蓝色魔法、绿色体力）" },
    { label: "🔍 查看画布节点", text: "获取当前画布的状态和所有节点信息" },
];

const NETWORK_ERROR_PATTERN = /network error|failed to fetch|load failed|networkerror|econnreset|socket hang up|fetch failed/i;
const emptySteps: AgentStep[] = [];

function isNetworkError(error: unknown) {
    return NETWORK_ERROR_PATTERN.test(error instanceof Error ? error.message : String(error));
}

function delay(ms: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
        const abort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
        signal.addEventListener("abort", abort, { once: true });
    });
}

export function CanvasAssistant({ projectId }: { projectId: string }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const config = useConfigStore((state) => state.config);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const ready = useAgentChatStore((state) => state.ready);
    const storageError = useAgentChatStore((state) => state.storageError);
    const projectOpen = useCanvasStore((state) => state.projects.some((project) => project.id === projectId));
    const threadId = useAgentChatStore((state) => state.activeThreadIds[projectId]);
    const thread = useAgentChatStore((state) => state.threads.find((item) => item.id === threadId));
    const threadLocked = useAgentChatStore((state) => Boolean(threadId && (state.receiving.has(threadId) || state.deletions.has(threadId))));
    const nativeRun = useAgentChatStore((state) => state.run);
    const runState = useConversationRunStore((state) => threadId ? state.sessionRuns[threadId] : undefined);
    const running = runState?.running ?? false;
    const streamingText = runState?.streamingText ?? "";
    const runningTool = runState?.runningTool ?? null;
    const steps = runState?.steps ?? emptySteps;

    const [input, setInput] = useState("");
    const [migrationNotice, setMigrationNotice] = useState("");
    const controllerRef = useRef<AbortController | null>(null);
    const runThreadRef = useRef<string | null>(null);
    const runProjectRef = useRef<string | null>(null);
    const migratedRef = useRef(false);
    const navigate = useNavigate();

    const historyReady = ready && !storageError;
    const messages = useMemo(() => thread ? threadToAgentMessages(thread) : [], [thread]);
    const busy = running || Boolean(nativeRun);

    useEffect(() => {
        useConversationRunStore.getState().setActiveSession(threadId ?? null);
    }, [threadId]);

    const lastViewRef = useRef<{ projectId: string; threadId: string | null } | null>(null);
    useEffect(() => {
        const next = { projectId, threadId: threadId ?? null };
        const previous = lastViewRef.current;
        lastViewRef.current = next;
        if (!previous) return;
        if (previous.projectId === next.projectId && previous.threadId === next.threadId) return;
        const controller = controllerRef.current;
        const sameRunView = Boolean(controller) && runThreadRef.current === next.threadId && runProjectRef.current === next.projectId;
        if (controller && !sameRunView) {
            controller.abort();
            controllerRef.current = null;
        }
        setInput("");
    }, [projectId, threadId]);

    useEffect(() => () => { controllerRef.current?.abort(); }, []);

    useEffect(() => {
        if (!historyReady || !projectOpen || migratedRef.current) return;
        migratedRef.current = true;
        let active = true;
        void migrateLegacySessionsForProject(projectId).then((count) => {
            if (active && count > 0) setMigrationNotice(`已导入 ${count} 个旧画布会话，可继续在右上角历史中查看。`);
        }).catch((error) => console.error("[canvas-assistant] legacy migration", error));
        return () => { active = false; };
    }, [historyReady, projectId, projectOpen]);

    useEffect(() => {
        setCreateWorkspaceOpener((request) => {
            const params = new URLSearchParams({ prompt: request.prompt, type: request.target });
            if (request.run) params.set("run", "1");
            navigate(`/create?${params.toString()}`);
        });
        return () => setCreateWorkspaceOpener(null);
    }, [navigate]);

    const updateSteps = (id: string, action: AgentStep[] | ((current: AgentStep[]) => AgentStep[])) => {
        useConversationRunStore.getState().setSessionRun(id, (current) => ({
            ...current,
            steps: typeof action === "function" ? action(current.steps) : action,
        }));
    };

    const buildContext = (): AgentContextInput => {
        const current = useConfigStore.getState().config;
        const imageModels = selectableModelsByCapability(current, "image").map(modelOptionName);
        return {
            imageModels,
            defaultImageModel: current.imageModel ? modelOptionName(current.imageModel) : imageModels[0] ?? "",
            defaultSize: current.size || "1024x1024",
            defaultQuality: current.quality || "auto",
            defaultCount: current.count || "1",
            pageContext: "canvas",
            toolChannel: "text",
        };
    };

    const executeGuardedTool = async (call: AgentToolCall, context: { signal: AbortSignal; references?: AgentImageRef[]; sessionId?: string }, expectedProjectId: string): Promise<AgentToolResult> => {
        if (call.tool.startsWith("canvas_")) {
            const currentProjectId = useAgentStore.getState().canvasContext?.snapshot.projectId;
            if (!matchesCanvasProject(expectedProjectId, currentProjectId)) {
                return { tool: call.tool, ok: false, code: "execution_failed", error: "画布项目已切换，已取消在旧画布上的操作；请在当前项目的画布助手中重新发起。" };
            }
        }
        return executeAgentTool(call, context);
    };

    const appendSafely = (id: string, messagesToAppend: AgentMessage[]) => {
        if (!messagesToAppend.length) return;
        try {
            appendAgentMessages(id, messagesToAppend);
        } catch (error) {
            console.error("[canvas-assistant] append messages", error);
        }
    };

    const send = async (rawText?: string) => {
        const text = (rawText ?? input).trim();
        if (!text || running || !historyReady || threadLocked) return;
        const historyState = useAgentChatStore.getState();
        if (historyState.run || useAgentStore.getState().runningThreadId) return;
        if (!useCanvasStore.getState().openProject(projectId)) return;
        let targetThreadId = historyState.activeThreadIds[projectId];
        if (!targetThreadId || !historyState.threads.some((item) => item.id === targetThreadId && item.projectId === projectId)) {
            try {
                targetThreadId = createAgentThread(projectId);
            } catch (error) {
                console.error("[canvas-assistant] create thread", error);
                return;
            }
        }
        const userMessage: AgentMessage = { id: nanoid(), role: "user", text, createdAt: Date.now() };
        try {
            appendAgentMessages(targetThreadId, [userMessage]);
        } catch (error) {
            console.error("[canvas-assistant] append user message", error);
            return;
        }
        setInput("");
        useConversationRunStore.getState().setActiveSession(targetThreadId);
        const currentThread = useAgentChatStore.getState().threads.find((item) => item.id === targetThreadId);
        const historyMessages = currentThread ? threadToAgentMessages(currentThread) : [userMessage];
        const intent = detectAgentIntent(text, { history: historyMessages });
        useConversationRunStore.getState().setSessionRun(targetThreadId, () => ({
            ...createSessionRunState(),
            running: true,
            steps: [{ id: "understand", kind: "understand", label: getInitialUnderstandStepLabel(text, intent), status: "running" }],
            turnStartedAt: Date.now(),
            intent,
            turnId: `turn_${nanoid()}`,
        }));

        const controller = new AbortController();
        controllerRef.current = controller;
        runThreadRef.current = targetThreadId;
        runProjectRef.current = projectId;
        let finish!: () => void;
        const run = { projectId, threadId: targetThreadId, controller, done: new Promise<void>((resolve) => { finish = resolve; }) };
        useAgentChatStore.setState({ run });

        const callModel: AgentModelCall = async ({ systemPrompt, messages: modelMessages, signal, onDelta }) => {
            let attempt = 0;
            for (;;) {
                signal.throwIfAborted();
                try {
                    const turn = await requestConversationTurn(modelMessages, { systemPrompt, signal, onDelta });
                    return { content: turn.content, toolCalls: turn.toolCalls };
                } catch (error) {
                    if (signal.aborted || !isNetworkError(error) || attempt >= 2) throw error;
                    attempt += 1;
                    updateSteps(targetThreadId, (current) => [...current, { id: `retry-${Date.now()}-${attempt}`, kind: "retry", label: `网络波动，正在重试（${attempt}/2）`, status: "waiting-retry" }]);
                    await delay(900 * attempt, signal);
                    updateSteps(targetThreadId, (current) => current.map((item) => item.status === "waiting-retry" ? { ...item, status: "done" as const } : item));
                }
            }
        };

        try {
            const result = await runAgentTurn({
                locale: "zh",
                messages: historyMessages,
                tools: ALL_AGENT_TOOLS,
                sessionId: targetThreadId,
                buildContext,
                callModel,
                executeTool: (call, context) => executeGuardedTool(call, context, projectId),
                onEvent: (event: AgentEvent) => {
                    if (event.type === "assistant-stream") {
                        useConversationRunStore.getState().setSessionRun(targetThreadId, (current) => ({ ...current, streamingText: event.text }));
                        if (event.text.trim()) {
                            updateSteps(targetThreadId, (current) => {
                                const hasTool = current.some((item) => item.kind === "tool");
                                const isActionIntent = intent.kind === "generate_image" || intent.kind === "edit_image" || intent.isCanvas;
                                if (isActionIntent && !hasTool) return current;
                                const next = current.map((item) => (item.status === "running" && item.kind === "understand") || item.status === "correction" ? { ...item, status: "done" as const } : item);
                                if (!next.some((item) => item.status === "running")) next.push({ id: `respond-${next.length}`, kind: "respond", label: "组织回复与排版说明", status: "running" });
                                return next;
                            });
                        }
                    } else if (event.type === "tool-start") {
                        useConversationRunStore.getState().setSessionRun(targetThreadId, (current) => ({ ...current, streamingText: "", runningTool: event.call }));
                        updateSteps(targetThreadId, (current) => [...current.map((item) => item.status === "running" || item.status === "correction" ? { ...item, status: "done" as const } : item), { id: `tool-${Date.now()}-${current.length}`, kind: "tool", label: formatAgentToolStepLabel(event.call), status: "running" }]);
                    } else if (event.type === "correction-start") {
                        updateSteps(targetThreadId, (current) => [...current.map((item) => item.status === "running" ? { ...item, status: "done" as const } : item), { id: `correction-${Date.now()}-${current.length}`, kind: "correction", label: "检测到指令偏差 · 重新解析并执行", status: "correction" }]);
                    } else if (event.type === "tool-end") {
                        useConversationRunStore.getState().setSessionRun(targetThreadId, (current) => ({ ...current, runningTool: null }));
                        updateSteps(targetThreadId, (current) => current.map((item) => item.status === "running" ? { ...item, status: "done" as const } : item));
                    }
                },
                signal: controller.signal,
                maxRounds: 8,
            });

            const finalSteps = (useConversationRunStore.getState().sessionRuns[targetThreadId]?.steps ?? []).map((item) => item.status === "running" ? { ...item, status: "done" as const } : item);
            if (result.messages.length) {
                let messagesToAppend = [...result.messages];
                if (finalSteps.length > 0) {
                    const firstToolIdx = messagesToAppend.findIndex((message) => message.role === "tool");
                    const firstAssistantIdx = messagesToAppend.findIndex((message) => message.role === "assistant");
                    if (firstToolIdx !== -1 && (firstAssistantIdx === -1 || firstToolIdx < firstAssistantIdx)) {
                        messagesToAppend.unshift({ id: nanoid(), role: "assistant", text: "", steps: finalSteps, promptBlocks: [], createdAt: Date.now() });
                    } else if (firstAssistantIdx !== -1) {
                        messagesToAppend = messagesToAppend.map((message, index) => index === firstAssistantIdx ? { ...message, steps: finalSteps } : message);
                    } else {
                        messagesToAppend.unshift({ id: nanoid(), role: "assistant", text: "", steps: finalSteps, promptBlocks: [], createdAt: Date.now() });
                    }
                }
                appendSafely(targetThreadId, messagesToAppend);
            }
            if (result.roundLimitReached) appendSafely(targetThreadId, [{ id: nanoid(), role: "error", text: "已达最大循环轮次，任务中止", createdAt: Date.now() }]);
        } catch (error) {
            const aborted = controller.signal.aborted;
            const partial = useConversationRunStore.getState().sessionRuns[targetThreadId]?.streamingText ?? "";
            if (aborted) {
                if (partial.trim()) appendSafely(targetThreadId, [{ id: nanoid(), role: "assistant", text: partial, promptBlocks: [], createdAt: Date.now() }]);
            } else {
                const raw = error instanceof Error ? error.message : String(error);
                const message = isNetworkError(error) ? "网络连接异常，请重试" : raw || "本轮回复未完成，请重试";
                recordDiagnostic({ category: "model", level: "error", message: isNetworkError(error) ? `canvas assistant network error: ${raw}` : `canvas assistant failed: ${raw}`, detail: { threadId: targetThreadId, projectId } });
                appendSafely(targetThreadId, [{ id: nanoid(), role: "error", text: message, createdAt: Date.now() }]);
            }
        } finally {
            useConversationRunStore.getState().clearSessionRun(targetThreadId);
            if (useAgentChatStore.getState().run === run) useAgentChatStore.setState({ run: null });
            finish();
            if (controllerRef.current === controller) controllerRef.current = null;
            if (runThreadRef.current === targetThreadId) {
                runThreadRef.current = null;
                runProjectRef.current = null;
            }
        }
    };

    const retryTool = async (message: Extract<AgentMessage, { role: "tool" }>) => {
        const state = useAgentChatStore.getState();
        const sessionId = state.activeThreadIds[projectId];
        if (!sessionId || !state.threads.some((item) => item.id === sessionId && item.projectId === projectId)) return;
        if (useConversationRunStore.getState().sessionRuns[sessionId]?.running || state.run) return;
        const controller = new AbortController();
        const startedAt = Date.now();
        try {
            const result = await executeGuardedTool(message.call, { signal: controller.signal, sessionId }, projectId);
            appendSafely(sessionId, [{ id: nanoid(), role: "tool", call: message.call, result, text: serializeToolResult(message.call, result), createdAt: Date.now(), durationMs: Date.now() - startedAt }]);
        } catch (error) {
            appendSafely(sessionId, [{ id: nanoid(), role: "error", text: error instanceof Error ? error.message : String(error), createdAt: Date.now() }]);
        }
    };

    const canSend = Boolean(input.trim()) && !busy && !threadLocked && historyReady;

    return (
        <>
            {messages.length ? (
                <Conversation className="min-h-0 flex-1">
                    <ConversationContent className="gap-5 px-5 py-5">
                        {messages.map((message) => <CanvasAssistantMessage key={message.id} message={message} onRetryTool={retryTool} />)}
                        {running ? (
                            <div className="space-y-2">
                                <AgentStepTrail steps={steps} running />
                                {runningTool ? (
                                    <div className="flex items-center gap-2 rounded-xl border px-3 py-2 text-xs" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                                        <span className="size-2 animate-pulse rounded-full bg-emerald-500" aria-hidden />
                                        <span>{formatAgentToolStepLabel(runningTool)}</span>
                                    </div>
                                ) : streamingText ? <StreamingAssistantMessage text={streamingText} /> : <Shimmer className="text-sm">正在思考…</Shimmer>}
                            </div>
                        ) : null}
                    </ConversationContent>
                    <ConversationScrollButton aria-label="回到最新消息" />
                </Conversation>
            ) : (
                <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-5 text-center">
                    <span className="grid size-10 place-items-center rounded-2xl bg-emerald-500/10 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400"><Sparkles className="size-5" /></span>
                    <h3 className="text-sm font-medium">让画布助手帮你创作</h3>
                    <p className="max-w-[280px] text-xs leading-5" style={{ color: theme.node.muted }}>描述画面会自动拆解为画布节点；也可以直接让我读取、修改和排布现有内容。</p>
                </div>
            )}
            <div className="shrink-0 px-3 pb-3">
                {storageError ? <p role="alert" className="mb-2 text-xs text-red-600 dark:text-red-400">聊天记录暂时无法读取或保存，请检查存储后重试。</p> : null}
                {!historyReady && !storageError ? <p role="status" className="mb-2 text-xs" style={{ color: theme.node.muted }}>正在读取聊天记录…</p> : null}
                {migrationNotice ? <p role="status" className="mb-2 text-xs" style={{ color: theme.node.muted }}>{migrationNotice}</p> : null}
                <div className="mb-2 flex gap-1.5 overflow-x-auto pb-1">
                    {starterPrompts.map((prompt) => (
                        <Button key={prompt.label} type="button" variant="outline" size="xs" className="shrink-0 rounded-full" disabled={!historyReady || busy || threadLocked} onClick={() => void send(prompt.text)}>{prompt.label}</Button>
                    ))}
                </div>
                <div className="rounded-2xl border px-3 pb-2 pt-2" style={{ borderColor: theme.node.stroke }}>
                    <Textarea
                        className="agent-chat-input"
                        rows={3}
                        value={input}
                        onChange={(event) => setInput(event.target.value)}
                        placeholder="给画布助手发送创作或修改指令…"
                        aria-label="画布助手消息"
                        disabled={!historyReady || threadLocked}
                        onKeyDown={(event) => {
                            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                                event.preventDefault();
                                void send();
                            }
                        }}
                    />
                    <div className="mt-2 flex items-center gap-2">
                        <div className="min-w-0 flex-1"><ModelPicker config={config} capability="text" value={config.textModel} onChange={(model) => updateConfig("textModel", model)} className="!min-w-0 !border-0 !px-1 !shadow-none" /></div>
                        {running ? (
                            <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label="停止回复" onClick={() => controllerRef.current?.abort()}><Square className="size-4" /></Button>
                        ) : (
                            <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label="发送消息" disabled={!canSend} onClick={() => void send()}><ArrowUp className="size-4" /></Button>
                        )}
                    </div>
                </div>
            </div>
        </>
    );
}
