import { describe, test } from "node:test";
import { expect } from "./helpers/expect";

import { moveReference } from "../src/lib/reference-order";

const items = [{ id: "a" }, { id: "b" }, { id: "c" }];

describe("参考图排序", () => {
    test("前移和后移都只交换相邻位置", () => {
        expect(moveReference(items, "b", -1).map((item) => item.id)).toEqual(["b", "a", "c"]);
        expect(moveReference(items, "b", 1).map((item) => item.id)).toEqual(["a", "c", "b"]);
    });

    test("首位前移与末位后移保持原顺序", () => {
        expect(moveReference(items, "a", -1)).toBe(items);
        expect(moveReference(items, "c", 1)).toBe(items);
    });

    test("未知编号和越界偏移不会改动列表", () => {
        expect(moveReference(items, "missing", -1)).toBe(items);
        expect(moveReference(items, "a", 3)).toBe(items);
        expect(moveReference(items, "c", -3)).toBe(items);
    });

    test("返回新数组，不修改调用方数据", () => {
        const source = [{ id: "a" }, { id: "b" }];
        const next = moveReference(source, "a", 1);
        expect(next).not.toBe(source);
        expect(source.map((item) => item.id)).toEqual(["a", "b"]);
        expect(next.map((item) => item.id)).toEqual(["b", "a"]);
    });
});
