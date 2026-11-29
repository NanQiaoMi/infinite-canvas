import { useCallback, useEffect, useState } from "react";
import { Activity, Clock3, Image as ImageIcon, RefreshCw, Server, Users } from "lucide-react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";

import { adminApi } from "./api";
import type { AdminCapabilityUsage, AdminOverview } from "./types";
import { Banner, Card, CardHeader, Loading, StatCard, capabilityLabels, capabilityOrder, formatDateTime, formatDuration, formatNumber, formatReset } from "./ui";

export function OverviewPanel() {
    const [data, setData] = useState<AdminOverview | null>(null);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);

    const load = useCallback(async (quiet = false) => {
        if (!quiet) setLoading(true);
        setError("");
        try {
            setData(await adminApi.overview());
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "读取概览失败");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    if (loading && !data) return <Loading label="正在读取站点概览…" />;
    if (!data) return <Banner>{error || "读取概览失败"}</Banner>;

    const configuredChannels = data.channels.total > 0 ? `${data.channels.configured}/${data.channels.total}` : "0";
    return <div className="grid gap-5">
        {error ? <Banner>{error}</Banner> : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
                <h1 className="m-0 text-xl font-semibold">概览</h1>
                <p className="m-0 mt-1 text-sm text-muted-foreground">站点版本、访客与今日用量。</p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => void load(true)}>
                <RefreshCw aria-hidden />刷新
            </Button>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="服务版本" value={data.version || "dev"} detail={`已运行 ${formatDuration(data.uptimeSeconds)}`} icon={<Server className="size-4" />} />
            <StatCard label="渠道" value={configuredChannels} detail="已配置密钥 / 渠道总数" icon={<Activity className="size-4" />} />
            <StatCard label="访客" value={formatNumber(data.clients.total)} detail={`今日活跃 ${formatNumber(data.clients.activeToday)}`} icon={<Users className="size-4" />} />
            <StatCard
                label="今日请求"
                value={formatNumber(data.usage.today.reduce((sum, item) => sum + item.requests, 0))}
                detail={`本周 ${formatNumber(data.usage.week.reduce((sum, item) => sum + item.requests, 0))}`}
                icon={<Clock3 className="size-4" />}
            />
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
            <UsageCard title="今日用量" usage={data.usage.today} />
            <UsageCard title="本周用量" usage={data.usage.week} />
        </div>

        <Card>
            <CardHeader title="最近请求" description={`今日共 ${formatNumber(data.usage.today.reduce((sum, item) => sum + item.requests, 0))} 次请求`} />
            <div className="overflow-x-auto">
                {data.recent.length === 0 ? <p className="m-0 px-5 py-8 text-center text-sm text-muted-foreground">今天还没有生成请求。</p> : <table className="w-full min-w-[720px] text-left text-sm">
                    <thead className="border-b border-border text-xs text-muted-foreground">
                        <tr>
                            <th className="px-5 py-3 font-medium">时间</th>
                            <th className="px-3 py-3 font-medium">用途</th>
                            <th className="px-3 py-3 font-medium">模型</th>
                            <th className="px-3 py-3 font-medium">接口</th>
                            <th className="px-3 py-3 font-medium">数量</th>
                            <th className="px-5 py-3 font-medium">状态</th>
                        </tr>
                    </thead>
                    <tbody>
                        {data.recent.map((event) => <tr key={event.id} className="border-b border-border/60 last:border-0">
                            <td className="px-5 py-3 text-xs text-muted-foreground">{formatDateTime(event.createdAt)}</td>
                            <td className="px-3 py-3">{capabilityLabels[event.capability]}</td>
                            <td className="max-w-[16rem] truncate px-3 py-3" title={event.model}>{event.model || "—"}</td>
                            <td className="max-w-[18rem] truncate px-3 py-3 text-xs text-muted-foreground" title={event.endpoint}>{event.endpoint || "—"}</td>
                            <td className="px-3 py-3 tabular-nums">{event.units}</td>
                            <td className="px-5 py-3"><Badge variant={event.state === "committed" ? "secondary" : event.state === "released" ? "outline" : "destructive"}>
                                {event.state === "committed" ? "已结算" : event.state === "released" ? "已退回" : "进行中"}
                            </Badge></td>
                        </tr>)}
                    </tbody>
                </table>}
            </div>
        </Card>

        <p className="m-0 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1"><ImageIcon className="size-3.5" />额度窗口按站点时区计算</span>
            <span>今日开始：{formatReset(data.quotaWindow.dayStart)}</span>
            <span>本周开始：{formatReset(data.quotaWindow.weekStart)}</span>
            <span>下次日重置：{formatReset(data.quotaWindow.nextDayReset)}</span>
        </p>
    </div>;
}

function UsageCard({ title, usage }: { title: string; usage: AdminCapabilityUsage[] }) {
    const byCapability = new Map(usage.map((item) => [item.capability, item]));
    return <Card>
        <CardHeader title={title} description="按用途统计成功结算的生成单位。" />
        <div className="grid gap-3 p-5">
            {capabilityOrder.map((capability) => {
                const item = byCapability.get(capability);
                return <div key={capability} className="flex items-center justify-between gap-3 rounded-xl border border-border/70 px-3 py-2.5">
                    <div className="text-sm font-medium">{capabilityLabels[capability]}</div>
                    <div className="flex items-baseline gap-2 text-sm">
                        <span className="font-semibold tabular-nums">{formatNumber(item?.units ?? 0)}</span>
                        <span className="text-xs text-muted-foreground">{formatNumber(item?.requests ?? 0)} 次</span>
                    </div>
                </div>;
            })}
        </div>
    </Card>;
}
