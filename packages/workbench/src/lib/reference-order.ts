/** 调整参考图顺序；越界或找不到目标时返回原数组，避免无意义的重渲染。 */
export function moveReference<T extends { id: string }>(items: T[], id: string, offset: number) {
    const index = items.findIndex((item) => item.id === id);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= items.length) return items;
    const next = [...items];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
}
