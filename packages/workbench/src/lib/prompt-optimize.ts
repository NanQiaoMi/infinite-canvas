/** 生图提示词优化：只改写提示词本身，保持原语言与核心主体。 */
export const PROMPT_OPTIMIZER_SYSTEM = [
    "你是专业的 AI 生图提示词工程师。",
    "请把用户提供的生图提示词改写得更具体、可执行：补充主体细节、构图、镜头、光线、色彩、风格与氛围；",
    "保留原意和原语言，不要改变核心主体；如果原文已经足够完整，只做小幅润色。",
    "只输出优化后的提示词本身，不要解释、不要引号、不要 Markdown 代码块。",
].join("");

/** 清理模型偶尔带回的代码块、引号与首尾空白。 */
export function cleanOptimizedPrompt(value: string) {
    return value
        .replace(/^```[a-z]*\n?/i, "")
        .replace(/```$/i, "")
        .replace(/^["'「『]+|["'」』]+$/g, "")
        .trim();
}

export type PromptOptimization = { original: string; optimized: string };
