import { cleanOptimizedPrompt, PROMPT_OPTIMIZER_SYSTEM } from "@workbench/lib/prompt-optimize";
import { channelWrites, resolveModelRequestConfig, useConfigStore } from "@workbench/stores/use-config-store";
import { callScriptsReady } from "@workbench/stores/use-call-script-store";

import { models } from "./models/runtime";

/** 生成前可选优化：走当前文本模型改写提示词，由调用方询问用户是否采用。 */
export async function requestPromptOptimization(prompt: string, options?: { signal?: AbortSignal }) {
    const config = useConfigStore.getState().config;
    if (!config.textModel) throw new Error("请先在设置中选择文本模型");
    await Promise.all([callScriptsReady, channelWrites.flush()]);
    options?.signal?.throwIfAborted();
    const requestConfig = resolveModelRequestConfig(config, config.textModel);
    const text = await models.generateText({
        call: requestConfig,
        messages: [
            { role: "system", content: PROMPT_OPTIMIZER_SYSTEM },
            { role: "user", content: prompt },
        ],
    }, { signal: options?.signal, onEvent: () => undefined });
    options?.signal?.throwIfAborted();
    return cleanOptimizedPrompt(String(text ?? ""));
}
