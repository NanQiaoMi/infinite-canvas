import { useEffect, useState } from "react";
import { Dialog } from "radix-ui";
import { X } from "lucide-react";

import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import type { PromptOptimization } from "@workbench/lib/prompt-optimize";

/** 生成前的提示词优化确认：用户可以继续编辑优化结果，也可以直接使用原文。 */
export function PromptOptimizeDialog({ value, onUseOriginal, onUseOptimized, onCancel }: {
    value: PromptOptimization | null;
    onUseOriginal: () => void;
    onUseOptimized: (text: string) => void;
    onCancel: () => void;
}) {
    const [edited, setEdited] = useState("");
    useEffect(() => setEdited(value?.optimized ?? ""), [value]);
    return (
        <Dialog.Root open={Boolean(value)} onOpenChange={(open) => { if (!open) onCancel(); }}>
            <Dialog.Portal>
                <Dialog.Overlay className="fixed inset-0 z-[1100] bg-black/45" />
                <Dialog.Content className="fixed left-1/2 top-1/2 z-[1100] w-[min(760px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border bg-card p-5 text-card-foreground shadow-2xl outline-none">
                    <Dialog.Close aria-label="关闭" className="absolute right-3 top-3 grid size-8 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"><X className="size-4" /></Dialog.Close>
                    <Dialog.Title className="text-base font-semibold">优化提示词</Dialog.Title>
                    <Dialog.Description className="mt-1 text-sm text-muted-foreground">文本模型已改写提示词。确认后才会开始生成，你也可以继续修改。</Dialog.Description>
                    <div className="mt-4 space-y-4">
                        <div>
                            <div className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">原文</div>
                            <div className="thin-scrollbar max-h-40 overflow-y-auto whitespace-pre-wrap rounded-xl border bg-muted/40 p-3 text-sm leading-6 text-muted-foreground">{value?.original}</div>
                        </div>
                        <div>
                            <div className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">优化结果（可编辑）</div>
                            <Textarea value={edited} onChange={(event) => setEdited(event.target.value)} className="min-h-40 resize-y text-sm leading-6" aria-label="优化后的提示词" />
                        </div>
                    </div>
                    <footer className="mt-5 flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onCancel}>取消</Button>
                        <Button type="button" variant="outline" onClick={onUseOriginal}>使用原文</Button>
                        <Button type="button" disabled={!edited.trim()} onClick={() => onUseOptimized(edited)}>使用优化结果</Button>
                    </footer>
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
