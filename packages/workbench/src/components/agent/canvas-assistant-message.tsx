import { useEffect, useRef, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@infinite-canvas/plugin-sdk/ui/collapsible";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { CheckCircle2, ChevronDown, Circle, Clock3, LoaderCircle, RefreshCw, TriangleAlert, XCircle } from "lucide-react";

import { Message, MessageContent, MessageResponse } from "@workbench/components/ai-elements/message";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import {
    formatToolInvocationDetail,
    formatToolName,
    formatToolResultSummary,
} from "@workbench/lib/conversation-agent/presentation";
import type { AgentImageRef, AgentMessage, AgentStep, AgentToolResult } from "@workbench/lib/conversation-agent/types";
import { useThemeStore } from "@workbench/stores/use-theme-store";

import { AgentChatImages } from "./agent-chat-images";

const emptySteps: AgentStep[] = [];

function useTheme() {
    return canvasThemes[useThemeStore((state) => state.theme)];
}

function toChatImages(images: AgentImageRef[] | undefined) {
    return (images ?? []).flatMap((image) => image.storageKey ? [{
        storageKey: image.storageKey,
        name: `${image.id}.png`,
        width: image.width,
        height: image.height,
        bytes: 0,
        mimeType: "image/png",
    }] : []);
}

function ImageStrip({ images, id }: { images: AgentImageRef[] | undefined; id: string }) {
    const activePreview = useRef<(() => void) | null>(null);
    const mapped = toChatImages(images);
    return mapped.length ? <AgentChatImages key={id} images={mapped} activePreview={activePreview} /> : null;
}

function StepStatusIcon({ step }: { step: AgentStep }) {
    if (step.status === "running") return <LoaderCircle className="size-3.5 animate-spin" aria-label="进行中" />;
    if (step.status === "correction") return <RefreshCw className="size-3.5 text-amber-600 dark:text-amber-400" aria-label="纠错" />;
    if (step.status === "waiting-retry") return <Clock3 className="size-3.5 text-orange-500" aria-label="等待重试" />;
    if (step.status === "error") return <XCircle className="size-3.5 text-red-500" aria-label="失败" />;
    return step.kind === "tool" ? <Circle className="size-3 fill-current opacity-40" aria-hidden /> : <CheckCircle2 className="size-3.5 opacity-60" aria-hidden />;
}

export function AgentStepTrail({ steps = emptySteps, running }: { steps?: AgentStep[]; running: boolean }) {
    const theme = useTheme();
    const [open, setOpen] = useState(running);
    useEffect(() => setOpen(running), [running]);
    if (!steps.length) return null;
    return (
        <Collapsible open={open} onOpenChange={setOpen} className="w-full">
            <CollapsibleTrigger className="flex w-full items-center gap-2 py-0.5 text-left text-xs" style={{ color: theme.node.muted }}>
                {running ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : <CheckCircle2 className="size-3.5 opacity-60" aria-hidden />}
                <span>{running ? `正在执行 · ${steps.length} 步` : `执行过程 · ${steps.length} 步`}</span>
                <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
            </CollapsibleTrigger>
            <CollapsibleContent>
                <ol className="mt-1.5 space-y-1.5 border-l pl-3" style={{ borderColor: theme.node.stroke }}>
                    {steps.map((step) => (
                        <li key={step.id} className="flex items-start gap-2 text-xs leading-5" style={{ color: step.status === "error" ? undefined : theme.node.muted }}>
                            <span className={cn("mt-0.5 shrink-0", step.status === "error" && "text-red-500")}><StepStatusIcon step={step} /></span>
                            <span className={cn("min-w-0 break-words", step.status === "error" && "text-red-600 dark:text-red-400")}>{step.label}</span>
                        </li>
                    ))}
                </ol>
            </CollapsibleContent>
        </Collapsible>
    );
}

function ToolResultBody({ result }: { result: AgentToolResult }) {
    const theme = useTheme();
    if (!result.ok) {
        return (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200/80 bg-red-50/70 px-3 py-2 text-xs leading-5 text-red-600 dark:border-red-950 dark:bg-red-950/20 dark:text-red-300">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span className="break-words">{result.error}</span>
            </div>
        );
    }
    if (result.tool === "generate_image" || result.tool === "edit_image") {
        return (
            <div className="space-y-2">
                <ImageStrip images={result.images} id={`${result.tool}-${result.model}-${result.count}`} />
                <p className="text-[11px]" style={{ color: theme.node.muted }}>{result.model} · {result.count} 张 · {result.size}</p>
            </div>
        );
    }
    if (result.tool === "canvas_create_image_node") {
        return (
            <div className="rounded-lg border px-2.5 py-2 text-xs" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                <div className="flex items-center justify-between gap-2">
                    <span className="font-medium" style={{ color: theme.node.text }}>{result.title}</span>
                    <span className="font-mono text-[10px]">{result.size}</span>
                </div>
                <div className="mt-1 line-clamp-2">{result.prompt}</div>
                <div className="mt-1 text-[10px]">已在画布创建节点并启动渲染 · ({result.position.x}, {result.position.y})</div>
            </div>
        );
    }
    if (result.tool === "canvas_batch_generate_nodes") {
        return (
            <div className="rounded-lg border px-2.5 py-2 text-xs" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                <div className="flex items-center justify-between gap-2">
                    <span className="font-medium" style={{ color: theme.node.text }}>批量排布 {result.count} 个节点</span>
                    <span className="text-[10px]">布局 {result.layout}</span>
                </div>
                <div className="mt-1.5 grid grid-cols-2 gap-1">
                    {result.nodes.map((node) => <div key={node.nodeId} className="truncate rounded border px-1.5 py-1 text-[10px]" style={{ borderColor: theme.node.stroke }}>{node.title}</div>)}
                </div>
            </div>
        );
    }
    if (result.tool === "canvas_create_text_node") {
        return <p className="text-xs" style={{ color: theme.node.muted }}>已在画布添加便签「{result.title}」：{result.text}</p>;
    }
    if (result.tool === "canvas_update_node") {
        return <p className="text-xs" style={{ color: theme.node.muted }}>已更新节点 {result.nodeId}（{result.updatedFields.join("、")}）{result.rerun ? "，并触发重新生成" : ""}</p>;
    }
    if (result.tool === "canvas_connect_nodes") {
        return <p className="text-xs" style={{ color: theme.node.muted }}>已建立连线：{result.fromNodeId} → {result.toNodeId}</p>;
    }
    if (result.tool === "canvas_delete_nodes") {
        return <p className="text-xs" style={{ color: theme.node.muted }}>已删除 {result.deletedCount} 个节点</p>;
    }
    if (result.tool === "canvas_focus_nodes") {
        return <p className="text-xs" style={{ color: theme.node.muted }}>视口已聚焦到 {result.focusedCount} 个节点</p>;
    }
    if (result.tool === "canvas_get_context") {
        return <p className="text-xs" style={{ color: theme.node.muted }}>已读取画布「{result.title}」，共 {result.nodeCount} 个节点</p>;
    }
    return <p className="text-xs" style={{ color: theme.node.muted }}>已填入{result.target === "video" ? "视频" : "图片"}工作台</p>;
}

function ToolMessage({ message, onRetry }: { message: Extract<AgentMessage, { role: "tool" }>; onRetry?: () => void }) {
    const theme = useTheme();
    const [open, setOpen] = useState(false);
    const failed = message.result.ok === false;
    return (
        <div className="w-full space-y-1.5">
            <Collapsible open={open} onOpenChange={setOpen}>
                <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition hover:bg-black/[.03] dark:hover:bg-white/[.04]" style={{ borderColor: theme.node.stroke, color: theme.node.text }}>
                    <span className={cn("grid size-4 shrink-0 place-items-center rounded-full font-mono text-[10px] font-bold", failed ? "bg-red-500/10 text-red-500" : "bg-emerald-500/10 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400")} aria-label={failed ? "失败" : "完成"}>
                        {failed ? "×" : "✓"}
                    </span>
                    <span className="shrink-0 font-medium">{formatToolName(message.call.tool)}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px]" style={{ color: theme.node.muted }}>{formatToolInvocationDetail(message.call)}</span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums" style={{ color: theme.node.muted }}>
                        {formatToolResultSummary(message.result)}{message.durationMs ? ` · ${(message.durationMs / 1000).toFixed(1)}s` : ""}
                    </span>
                    <ChevronDown className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")} style={{ color: theme.node.muted }} aria-hidden />
                </CollapsibleTrigger>
                <CollapsibleContent>
                    <pre className="mt-1.5 max-h-56 overflow-auto rounded-xl border px-3 py-2 font-mono text-[10.5px] leading-5" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>{JSON.stringify(message.call.arguments, null, 2)}</pre>
                </CollapsibleContent>
            </Collapsible>
            {failed && onRetry ? (
                <div className="flex justify-end">
                    <Button type="button" variant="ghost" size="xs" onClick={onRetry}>重试这次操作</Button>
                </div>
            ) : null}
            <ToolResultBody result={message.result} />
        </div>
    );
}

export function CanvasAssistantMessage({ message, onRetryTool }: { message: AgentMessage; onRetryTool?: (message: Extract<AgentMessage, { role: "tool" }>) => void }) {
    if (message.role === "user") {
        return (
            <Message from="user" className="max-w-[85%]">
                {message.attachments?.length ? <ImageStrip images={message.attachments} id={message.id} /> : null}
                {message.text ? <MessageContent className="whitespace-pre-wrap break-words leading-7">{message.text}</MessageContent> : null}
            </Message>
        );
    }
    if (message.role === "assistant") {
        if (!message.text && !message.steps?.length) return null;
        return (
            <Message from="assistant" className="max-w-full">
                {message.steps?.length ? <AgentStepTrail steps={message.steps} running={false} /> : null}
                {message.text ? (
                    <MessageResponse
                        className="agent-streamdown"
                        isAnimating={false}
                        lineNumbers={false}
                        controls={{ code: { copy: true, download: false }, table: { copy: true, download: false, fullscreen: false } }}
                        translations={{ copyCode: "复制代码", copied: "已复制", copyLink: "复制链接" }}
                    >{message.text}</MessageResponse>
                ) : null}
            </Message>
        );
    }
    if (message.role === "tool") {
        return <ToolMessage message={message} onRetry={onRetryTool ? () => onRetryTool(message) : undefined} />;
    }
    return <p role="alert" className="text-sm leading-6 text-red-600 dark:text-red-400">{message.text}</p>;
}

export function StreamingAssistantMessage({ text }: { text: string }) {
    return (
        <Message from="assistant" className="max-w-full">
            <MessageResponse
                className="agent-streamdown"
                isAnimating
                lineNumbers={false}
                controls={{ code: { copy: true, download: false }, table: { copy: true, download: false, fullscreen: false } }}
                translations={{ copyCode: "复制代码", copied: "已复制", copyLink: "复制链接" }}
            >{text}</MessageResponse>
        </Message>
    );
}
