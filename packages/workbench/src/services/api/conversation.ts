import type { AiTextMessage } from "@infinite-canvas/shared/model-execution";

import { callScriptsReady } from "@workbench/stores/use-call-script-store";
import { channelWrites, resolveModelRequestConfig, useConfigStore } from "@workbench/stores/use-config-store";

import { runModelCall } from "./model-plugin";

export type ConversationTurn = { content: string; toolCalls: [] };

/**
 * 文本协议对话调用：走所选文本模型的调用脚本，不声明原生 tools。
 * 工具说明由系统提示词提供，模型输出的 ```tool 代码块由 conversation-agent 运行时解析执行。
 */
export async function requestConversationTurn(
    messages: AiTextMessage[],
    options: { systemPrompt: string; signal?: AbortSignal; onDelta?: (text: string) => void },
): Promise<ConversationTurn> {
    const config = useConfigStore.getState().config;
    if (!config.textModel) throw new Error("请先在设置中选择文本对话模型");
    await Promise.all([callScriptsReady, channelWrites.flush()]);
    options.signal?.throwIfAborted();
    const requestConfig = resolveModelRequestConfig(config, config.textModel);
    const systemPrompt = options.systemPrompt.trim();
    const answer = await runModelCall<string | { text?: string }>({
        capability: "text",
        script: requestConfig.script,
        config: {
            ...requestConfig,
            systemPrompt,
            reasoningEffort: requestConfig.agentSettings?.reasoningEffort ?? config.reasoningEffort,
        },
        messages: systemPrompt
            ? [{ role: "system" as const, content: systemPrompt }, ...messages]
            : messages,
        signal: options.signal,
        onDelta: options.onDelta,
    });
    options.signal?.throwIfAborted();
    const content = typeof answer === "string" ? answer : String(answer?.text ?? "");
    return { content: content.trim(), toolCalls: [] };
}
