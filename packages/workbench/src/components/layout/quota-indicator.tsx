import { useState } from "react";
import { Gauge, RefreshCw, ShieldAlert } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { hostedQuotaRemaining, useHostingStore } from "@workbench/stores/use-hosting-store";
import type { HostedCapability, HostedCapabilityUsage } from "@workbench/types/hosted";

const capabilityLabels: Record<HostedCapability, string> = { image: "图片", text: "文本", video: "视频", audio: "音频" };
const capabilityOrder: HostedCapability[] = ["image", "text", "video", "audio"];

/** 顶栏额度胶囊；仅在服务端模式下渲染。 */
export function QuotaIndicator() {
    const serverMode = useHostingStore((state) => state.serverMode);
    const quota = useHostingStore((state) => state.quota);
    const blocked = useHostingStore((state) => state.blocked);
    const admin = useHostingStore((state) => state.admin);
    const announcement = useHostingStore((state) => state.publicSettings.announcement);
    const refreshQuota = useHostingStore((state) => state.refreshQuota);
    const [open, setOpen] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    if (!serverMode) return null;
    const image = quota?.capabilities.image;
    const remaining = hostedQuotaRemaining(quota, "image");
    const summary = blocked ? "访问受限" : quota?.exempt ? "管理员额度" : image && image.dailyLimit > 0 ? `图片 ${remaining}/${image.dailyLimit}` : "额度";

    const refresh = async () => {
        setRefreshing(true);
        try { await refreshQuota(); }
        finally { setRefreshing(false); }
    };

    return <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className={`h-7 gap-1.5 rounded-full px-2.5 text-xs ${blocked ? "text-destructive" : ""}`} aria-label="查看额度">
                {blocked ? <ShieldAlert className="size-3.5" /> : <Gauge className="size-3.5" />}
                <span className="hidden sm:inline">{summary}</span>
            </Button>
        </PopoverTrigger>
        <PopoverContent align="end" sideOffset={6} className="w-[min(22rem,calc(100vw-2rem))] p-0">
            <div className="flex items-center justify-between border-b px-4 py-3">
                <div>
                    <div className="text-sm font-medium">本期额度</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{quota?.exempt ? "管理员不受额度限制" : "按站点时区自动重置"}</div>
                </div>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="刷新额度" disabled={refreshing} onClick={() => void refresh()}>
                    <RefreshCw className={refreshing ? "size-3.5 animate-spin" : "size-3.5"} />
                </Button>
            </div>
            <div className="grid gap-3 p-4">
                {blocked ? <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">当前访问已被管理员限制，生成请求会被拒绝。</div> : null}
                {announcement ? <p className="m-0 rounded-lg bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground">{announcement}</p> : null}
                {quota ? capabilityOrder.map((capability) => <QuotaRow key={capability} capability={capability} usage={quota.capabilities[capability]} exempt={quota.exempt} />) : <p className="m-0 text-xs text-muted-foreground">暂时无法读取额度，请稍后刷新。</p>}
                {quota ? <div className="grid gap-1 border-t pt-3 text-[11px] text-muted-foreground">
                    <span>今日重置：{formatReset(quota.dailyResetAt)}</span>
                    <span>本周重置：{formatReset(quota.weeklyResetAt)}</span>
                </div> : null}
                {admin ? <a href="/admin" className="text-xs font-medium text-primary underline-offset-4 hover:underline">进入管理后台</a> : null}
            </div>
        </PopoverContent>
    </Popover>;
}

function QuotaRow({ capability, usage, exempt }: { capability: HostedCapability; usage: HostedCapabilityUsage; exempt: boolean }) {
    return <div className="grid gap-1.5">
        <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="font-medium">{capabilityLabels[capability]}</span>
            <span className="text-muted-foreground">{exempt ? "不限" : `${formatLimit(usage.dailyUsed, usage.dailyLimit)} 今日 · ${formatLimit(usage.weeklyUsed, usage.weeklyLimit)} 本周`}</span>
        </div>
        <div className="flex gap-1.5">
            <Meter used={usage.dailyUsed} limit={usage.dailyLimit} />
            <Meter used={usage.weeklyUsed} limit={usage.weeklyLimit} />
        </div>
    </div>;
}

function Meter({ used, limit }: { used: number; limit: number }) {
    const percent = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
    return <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
        <div className={percent >= 100 ? "h-full rounded-full bg-destructive" : percent >= 80 ? "h-full rounded-full bg-amber-500" : "h-full rounded-full bg-primary"} style={{ width: limit > 0 ? `${Math.max(percent, used > 0 ? 3 : 0)}%` : "0%" }} />
    </div>;
}

function formatLimit(used: number, limit: number) {
    return limit > 0 ? `${used}/${limit}` : "不限";
}

function formatReset(value: string) {
    return value.slice(0, 16).replace("T", " ");
}
