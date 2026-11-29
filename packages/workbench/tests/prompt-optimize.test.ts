import { describe, test } from "node:test";
import { expect } from "./helpers/expect";

import { cleanOptimizedPrompt, PROMPT_OPTIMIZER_SYSTEM } from "../src/lib/prompt-optimize";

describe("生图提示词优化", () => {
    test("去掉模型可能附带的代码块围栏", () => {
        expect(cleanOptimizedPrompt("```\n一只橘猫\n```")).toBe("一只橘猫");
        expect(cleanOptimizedPrompt("```text\n一只橘猫\n```")).toBe("一只橘猫");
    });

    test("去掉首尾成对的引号并保留内部标点", () => {
        expect(cleanOptimizedPrompt("\"一只橘猫，坐在窗台上\"")).toBe("一只橘猫，坐在窗台上");
        expect(cleanOptimizedPrompt("「一只橘猫」")).toBe("一只橘猫");
        expect(cleanOptimizedPrompt("『一只橘猫』")).toBe("一只橘猫");
        expect(cleanOptimizedPrompt("一只“橘猫”")).toBe("一只“橘猫”");
    });

    test("清理空白与空结果", () => {
        expect(cleanOptimizedPrompt("  一只橘猫  \n")).toBe("一只橘猫");
        expect(cleanOptimizedPrompt("")).toBe("");
        expect(cleanOptimizedPrompt("   ")).toBe("");
    });

    test("系统提示要求保留原语言并只输出提示词本身", () => {
        expect(PROMPT_OPTIMIZER_SYSTEM).toContain("保留原意和原语言");
        expect(PROMPT_OPTIMIZER_SYSTEM).toContain("只输出优化后的提示词本身");
    });
});
