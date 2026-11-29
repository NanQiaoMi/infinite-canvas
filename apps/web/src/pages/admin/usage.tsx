import { useCallback, useEffect, useState } from "react";
import { BarChart3, RefreshCw, Workflow } from "lucide-react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";

import { adminApi } from "./api";
import type { AdminUsage, AdminUsageEvent } from "./types";
import { Banner, Card, CardHeader, Loading, StatCard, capabilityLabels, capabilityOrder, formatDateTime, formatNumber } from "./ui";

const ranges = [7, 30, 90];

export function UsagePanel() {
    const [days, setDays] = useState(7);
    const [data, setData] = useState<AdminUsage | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const load = useCallback(async (range: number, quiet = false) => {
        if (!quiet) setLoading(true);
        setError("");
        try {
            setData(await adminApi.usage(range));
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "读取用量失败");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load(days);
    }, [days, load]);

    if (loading && !data) return <Loading label="正在统计用量…" />;
    if (!data) return <Banner>{error || "读取用量失败"}</Banner>;

    return <div className="grid gap-5">
        {error ? <Banner>{error}</Banner> : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
                <h1 className="m-0 text-xl font-semibold">用量统计</h1>
                <p className="m-0 mt-1 text-sm text-muted-foreground">成功结算的请求按站点时区按天汇总，失败退款的请求不计入。</p>
            </div>
            <div className="flex items-center gap-2">
                <Select value={String(days)} onValueChange={(value) => setDays(Number(value))}>
                    <SelectTrigger className="w-32" aria-label="统计范围"><SelectValue /></SelectTrigger>
                    <SelectContent>{ranges.map((range) => <SelectItem key={range} value={String(range)}>最近 {range} 天</SelectItem>)}</SelectContent>
                </Select>
                <Button type="button" variant="outline" size="sm" onClick={() => void load(days, true)}>
                    <RefreshCw aria-hidden />刷新
                </Button>
            </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="请求总数" value={formatNumber(data.totals.requests)} detail={`最近 ${data.days} 天`} icon={<Workflow className="size-4" />} />
            <StatCard label="计费单位" value={formatNumber(data.totals.units)} detail="图片按张，其余按次" icon={<BarChart3 className="size-4" />} />
            {capabilityOrder.slice(0, 2).map((capability) => <StatCard
                key={capability}
                label={`${capabilityLabels[capability]}用量`}
                value={formatNumber(data.totals.byCapability[capability]?.units ?? 0)}
                detail={`${formatNumber(data.totals.byCapability[capability]?.requests ?? 0)} 次请求`}
                icon={<BarChart3 className="size-4" />}
            />)}
        </div>

        <Card>
            <CardHeader title="每日用量" description="按天拆分的请求次数与计费单位。" />
            <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-sm">
                    <thead className="border-b border-border text-xs text-muted-foreground">
                        <tr>
                            <th className="px-5 py-3 font-medium">日期</th>
                            {capabilityOrder.map((capability) => <th key={capability} className="px-3 py-3 font-medium">{capabilityLabels[capability]}</th>)}
                            <th className="px-5 py-3 font-medium">合计</th>
                        </tr>
                    </thead>
                    <tbody>
                        {data.daily.map((day) => <tr key={day.date} className="border-b border-border/60 last:border-0">
                            <td className="px-5 py-3 font-medium tabular-nums">{day.date}</td>
                            {capabilityOrder.map((capability) => <td key={capability} className="px-3 py-3">
                                <span className="font-medium tabular-nums">{formatNumber(day.byCapability[capability]?.units ?? 0)}</span>
                                <span className="ml-1.5 text-xs text-muted-foreground">{formatNumber(day.byCapability[capability]?.requests ?? 0)} 次</span>
                            </td>)}
                            <td className="px-5 py-3 tabular-nums">{formatNumber(day.requests)} 次 / {formatNumber(day.units)} 单位</td>
                        </tr>)}
                    </tbody>
                </table>
            </div>
        </Card>

        <Card>
            <CardHeader title="最近请求" description="最多显示区间内最近 50 条。" />
            <div className="overflow-x-auto">
                {data.recent.length === 0 ? <p className="m-0 px-5 py-8 text-center text-sm text-muted-foreground">区间内还没有请求。</p> : <table className="w-full min-w-[760px] text-left text-sm">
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
                    <tbody>{data.recent.map((event) => <EventRow key={event.id} event={event} />)}</tbody>
                </table>}
            </div>
        </Card>
    </div>;
}

function EventRow({ event }: { event: AdminUsageEvent }) {
    return <tr className="border-b border-border/60 last:border-0">
        <td className="px-5 py-3 text-xs text-muted-foreground">{formatDateTime(event.createdAt)}</td>
        <td className="px-3 py-3">{capabilityLabels[event.capability]}</td>
        <td className="max-w-[16rem] truncate px-3 py-3" title={event.model}>{event.model || "—"}</td>
        <td className="max-w-[18rem] truncate px-3 py-3 text-xs text-muted-foreground" title={event.endpoint}>{event.endpoint || "—"}</td>
        <td className="px-3 py-3 tabular-nums">{event.units}</td>
        <td className="px-5 py-3"><Badge variant={event.state === "committed" ? "secondary" : event.state === "released" ? "outline" : "destructive"}>
            {event.state === "committed" ? "已结算" : event.state === "released" ? "已退回" : "进行中"}
        </Badge></td>
    </tr>;
}
