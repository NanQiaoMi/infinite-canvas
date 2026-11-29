/**
 * 轻量 expect 兼容层：把 fork 时代 bun:test 的断言迁移到 node:test。
 * 只实现移植测试实际用到的匹配器，行为对齐 Bun/Jest：
 * - toEqual 忽略值为 undefined 的键
 * - toContain 对字符串做子串匹配，对数组做严格相等匹配
 * - rejects.toThrow 等待 Promise 拒绝并校验错误信息
 */

type MatcherName = string;

function formatValue(value: unknown): string {
    if (typeof value === "string") return JSON.stringify(value);
    if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`;
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

function deepEqualIgnoringUndefined(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== typeof b) return false;
    if (a === null || b === null) return false;
    if (typeof a !== "object") return false;

    if (a instanceof Date || b instanceof Date) {
        return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
    }
    if (a instanceof RegExp || b instanceof RegExp) {
        return a instanceof RegExp && b instanceof RegExp && String(a) === String(b);
    }
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        return a.every((item, index) => deepEqualIgnoringUndefined(item, b[index]));
    }

    const normalized = (value: object) =>
        Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, entry]) => entry !== undefined));
    const left = normalized(a);
    const right = normalized(b);
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && deepEqualIgnoringUndefined(left[key], right[key]));
}

function matchesMessage(actual: unknown, expected?: string | RegExp): boolean {
    if (expected === undefined) return true;
    const message = actual instanceof Error ? actual.message : String(actual);
    return typeof expected === "string" ? message.includes(expected) : expected.test(message);
}

export class Expectation {
    constructor(
        protected readonly actual: unknown,
        protected readonly negated = false,
    ) {}

    get not(): Expectation {
        return new Expectation(this.actual, !this.negated);
    }

    protected assert(pass: boolean, matcher: MatcherName, detail: string): void {
        if (this.negated ? pass : !pass) {
            const prefix = this.negated ? "Expected value NOT to" : "Expected value to";
            throw new Error(`${prefix} ${matcher}: ${detail}\n  actual: ${formatValue(this.actual)}`);
        }
    }

    toBe(expected: unknown): void {
        this.assert(Object.is(this.actual, expected), "toBe", `expected ${formatValue(expected)}`);
    }

    toEqual(expected: unknown): void {
        this.assert(deepEqualIgnoringUndefined(this.actual, expected), "toEqual", `expected ${formatValue(expected)}`);
    }

    toContain(expected: unknown): void {
        const actual = this.actual;
        let pass = false;
        if (typeof actual === "string") {
            pass = actual.includes(String(expected));
        } else if (Array.isArray(actual)) {
            pass = actual.some((item) => Object.is(item, expected));
        } else if (actual instanceof Set) {
            pass = actual.has(expected);
        }
        this.assert(pass, "toContain", `expected to contain ${formatValue(expected)}`);
    }

    toHaveLength(expected: number): void {
        const length = (this.actual as { length?: unknown } | null | undefined)?.length;
        this.assert(length === expected, "toHaveLength", `expected length ${expected}, got ${formatValue(length)}`);
    }

    toBeNull(): void {
        this.assert(this.actual === null, "toBeNull", "expected null");
    }

    toBeUndefined(): void {
        this.assert(this.actual === undefined, "toBeUndefined", "expected undefined");
    }

    toBeDefined(): void {
        this.assert(this.actual !== undefined, "toBeDefined", "expected not undefined");
    }

    toBeTruthy(): void {
        this.assert(Boolean(this.actual), "toBeTruthy", "expected truthy");
    }

    toBeFalsy(): void {
        this.assert(!this.actual, "toBeFalsy", "expected falsy");
    }

    toBeNumber(): void {
        this.assert(typeof this.actual === "number" && !Number.isNaN(this.actual), "toBeNumber", "expected a number");
    }

    toBeGreaterThan(expected: number): void {
        this.assert(typeof this.actual === "number" && this.actual > expected, "toBeGreaterThan", `expected > ${expected}`);
    }

    toBeGreaterThanOrEqual(expected: number): void {
        this.assert(typeof this.actual === "number" && this.actual >= expected, "toBeGreaterThanOrEqual", `expected >= ${expected}`);
    }

    toBeLessThan(expected: number): void {
        this.assert(typeof this.actual === "number" && this.actual < expected, "toBeLessThan", `expected < ${expected}`);
    }

    toBeLessThanOrEqual(expected: number): void {
        this.assert(typeof this.actual === "number" && this.actual <= expected, "toBeLessThanOrEqual", `expected <= ${expected}`);
    }

    toMatch(expected: string | RegExp): void {
        const actual = String(this.actual);
        const pass = typeof expected === "string" ? actual.includes(expected) : expected.test(actual);
        this.assert(pass, "toMatch", `expected to match ${String(expected)}`);
    }

    toThrow(expected?: string | RegExp): void {
        if (typeof this.actual !== "function") {
            throw new Error("toThrow 只能用于函数");
        }
        let thrown = false;
        let error: unknown;
        try {
            (this.actual as () => unknown)();
        } catch (caught) {
            thrown = true;
            error = caught;
        }
        if (!thrown) {
            this.assert(false, "toThrow", "expected function to throw");
            return;
        }
        const pass = matchesMessage(error, expected);
        this.assert(pass, "toThrow", `expected thrown message to match ${String(expected)}, got ${formatValue(error)}`);
    }

    get rejects(): PromiseExpectation {
        return new PromiseExpectation(this.actual as Promise<unknown>, this.negated, "rejects");
    }

    get resolves(): PromiseExpectation {
        return new PromiseExpectation(this.actual as Promise<unknown>, this.negated, "resolves");
    }
}

class PromiseExpectation {
    constructor(
        private readonly promise: Promise<unknown>,
        private readonly negated: boolean,
        private readonly mode: "rejects" | "resolves",
    ) {}

    async toThrow(expected?: string | RegExp): Promise<void> {
        let settled: "fulfilled" | "rejected" = "fulfilled";
        let value: unknown;
        let error: unknown;
        try {
            value = await this.promise;
        } catch (caught) {
            settled = "rejected";
            error = caught;
        }

        if (this.mode === "resolves") {
            const pass = settled === "fulfilled";
            if (this.negated ? pass : !pass) {
                throw new Error(`Expected promise NOT to resolve, got ${formatValue(value)}`);
            }
            return;
        }

        if (settled === "fulfilled") {
            if (this.negated) return;
            throw new Error(`Expected promise to reject, but it resolved with ${formatValue(value)}`);
        }
        const pass = matchesMessage(error, expected);
        if (this.negated ? pass : !pass) {
            throw new Error(`Expected rejection ${this.negated ? "NOT " : ""}to match ${String(expected)}, got ${formatValue(error)}`);
        }
    }
}

export function expect(actual: unknown): Expectation {
    return new Expectation(actual);
}
