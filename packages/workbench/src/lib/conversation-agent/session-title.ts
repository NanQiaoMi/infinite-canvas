/** 从首条用户消息提炼会话标题：去掉命令前缀与常见生图套话，过长时平滑省略。 */
export function formatSessionTitle(text: string): string {
    const cleaned = text
        .replace(/^\/(prompt|image|edit|model)\s+/, "")
        .replace(/^在画布(?:上|中)?(?:批量)?(?:创建|生成|排布|制作)?/i, "")
        .replace(/^(?:帮我|请帮我|请|给我)?(?:生成|画一张|画一个|制作)?(?:png)?(?:透明底|透明图片|透明背景)?(?:图片|图像)?[:：]?/i, "")
        .trim();
    const target = cleaned || text.trim();
    if (!target) return "";
    if (target.length <= 18) return target;
    return `${target.slice(0, 18)}...`;
}
