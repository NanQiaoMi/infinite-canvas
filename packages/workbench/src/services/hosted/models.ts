import { createBrowserModels } from "@workbench/services/api/models/browser";
import type { ModelAdapter } from "@workbench/services/api/models/types";

import { hostedTasks, submitHostedImageTask } from "./tasks";

/**
 * 服务端模式复用浏览器的脚本执行，但图片任务改用可持久化的异步队列：
 * 提交后只保存任务 ID，刷新页面仍能继续查询并应用结果。
 */
export function createHostedModels(): ModelAdapter {
    const browser = createBrowserModels();
    return {
        ...browser,
        tasks: hostedTasks,
        generateImages(request, options) {
            if (options?.taskId) return submitHostedImageTask(request, options, () => browser.generateImages(request, options));
            return browser.generateImages(request, options);
        },
    };
}
