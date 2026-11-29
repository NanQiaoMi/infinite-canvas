import { useCallback, useEffect, useState } from "react";
import { Ban, ChevronLeft, ChevronRight, RefreshCw, RotateCcw, Search, ShieldCheck } from "lucide-react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import type { HostedCapability } from "@workbench/types/hosted";

import { adminApi } from "./api";
import type { AdminClientDetail, AdminClients } from "./types";
import { Banner, Card, CardHeader, EmptyState, Loading, capabilityLabels, capabilityOrder, formatDateTime, formatNumber } from "./ui";

const PAGE_SIZE = 20;

export function ClientsPanel() {
    const [query, setQuery] = useState("");
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const [data, setData] = useState<AdminClients | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [selectedId, setSelectedId] = useState("");
    const [detail, setDetail] = useState<AdminClientDetail | null>(null);
    const [detailError, setDetailError] = useState("");
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");

    const load = useCallback(async (currentPage: number, currentSearch: string, quiet = false) => {
        if (!quiet) setLoading(true);
        setError("");
        try {
            setData(await adminApi.clients({ q: currentSearch, page: currentPage, pageSize: PAGE_SIZE }));
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "读取访客列表失败");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load(page, search);
    }, [page, search, load]);

    const openDetail = useCallback(async (id: string) => {
        setSelectedId(id);
        setDetail(null);
        setDetailError("");
        setNotice("");
        try {
            setDetail(await adminApi.client(id));
        } catch (reason) {
            setDetailError(reason instanceof Error ? reason.message : "读取访客详情失败");
        }
    }, []);

    const refresh = async () => {
        await load(page, search, true);
        if (selectedId) await openDetail(selectedId);
    };

    const toggleBlock = async () => {
        if (!detail || busy) return;
        const blocked = !detail.client.blocked;
        if (blocked && !window.confirm("封禁后该访客将无法继续使用站点，确定封禁吗？")) return;
        setBusy(true);
        setNotice("");
        try {
            await adminApi.blockClient(detail.client.id, blocked);
            setNotice(blocked ? "已封禁该访客。" : "已解除封禁。");
            await refresh();
        } catch (reason) {
            setDetailError(reason instanceof Error ? reason.message : "操作失败");
        } finally {
            setBusy(false);
        }
    };

    const resetQuota = async (scope: "daily" | "weekly" | "all") => {
        if (!detail || busy) return;
        setBusy(true);
        setNotice("");
        try {
            const result = await adminApi.resetClientQuota(detail.client.id, scope);
            setNotice(`已重置额度（${result.changes} 项计数）。`);
            await refresh();
        } catch (reason) {
            setDetailError(reason instanceof Error ? reason.message : "重置额度失败");
        } finally {
            setBusy(false);
        }
    };

    return <div className="grid gap-5">
        {error ? <Banner>{error}</Banner> : null}
        <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 className="m-0 text-xl font-semibold">访客管理</h1>
                <p className="m-0 mt-1 text-sm text-muted-foreground">按指纹与 IP 识别访客，可查看额度、封禁与重置用量。</p>
            </div>
            <form className="flex items-center gap-2" onSubmit={(event) => {
                event.preventDefault();
                setPage(1);
                setSearch(query.trim());
            }}>
                <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索指纹、IP 或 UA" className="w-64" aria-label="搜索访客" />
                <Button type="submit" variant="outline" size="sm"><Search aria-hidden />搜索</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => void refresh()}><RefreshCw aria-hidden />刷新</Button>
            </form>
        </div>

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <Card>
                <CardHeader title="访客列表" description={data ? `共 ${formatNumber(data.total)} 位访客，按最近访问排序。` : "按最近访问排序。"} />
                {loading && !data ? <Loading label="正在读取访客…" /> : !data || data.items.length === 0 ? <div className="p-5">
                    <EmptyState title={search ? "没有匹配的访客" : "还没有访客"} description={search ? "换一个关键词，或清空搜索查看全部访客。" : "访客首次打开画布并生成请求后会出现在这里。"} />
                </div> : <div className="overflow-x-auto">
                    <table className="w-full min-w-[720px] text-left text-sm">
                        <thead className="border-b border-border text-xs text-muted-foreground">
                            <tr>
                                <th className="px-5 py-3 font-medium">访客</th>
                                <th className="px-3 py-3 font-medium">最近 IP</th>
                                <th className="px-3 py-3 font-medium">今日 / 本周</th>
                                <th className="px-3 py-3 font-medium">最近访问</th>
                                <th className="px-5 py-3 font-medium">状态</th>
                            </tr>
                        </thead>
                        <tbody>{data.items.map((client) => <tr
                            key={client.id}
                            className={`cursor-pointer border-b border-border/60 transition-colors last:border-0 hover:bg-muted/40 ${selectedId === client.id ? "bg-muted/50" : ""}`}
                            onClick={() => void openDetail(client.id)}
                        >
                            <td className="px-5 py-3">
                                <div className="font-mono text-xs">{client.fingerprint.slice(0, 16) || client.id.slice(0, 8)}</div>
                                <div className="mt-0.5 max-w-[18rem] truncate text-xs text-muted-foreground" title={client.userAgent}>{client.userAgent || "未知 UA"}</div>
                            </td>
                            <td className="px-3 py-3 font-mono text-xs">{client.lastIp || "—"}<span className="ml-1 text-muted-foreground">({client.ipCount})</span></td>
                            <td className="px-3 py-3 tabular-nums">{formatNumber(client.usage.today.requests)} / {formatNumber(client.usage.week.requests)}</td>
                            <td className="px-3 py-3 text-xs text-muted-foreground">{formatDateTime(client.lastSeenAt)}</td>
                            <td className="px-5 py-3">{client.blocked ? <Badge variant="destructive">已封禁</Badge> : <Badge variant="secondary">正常</Badge>}</td>
                        </tr>)}</tbody>
                    </table>
                </div>}
                {data && data.total > PAGE_SIZE ? <div className="flex items-center justify-between border-t border-border px-5 py-3 text-sm">
                    <span className="text-xs text-muted-foreground">第 {data.page} 页，共 {Math.max(1, Math.ceil(data.total / PAGE_SIZE))} 页</span>
                    <div className="flex gap-1">
                        <Button type="button" variant="outline" size="icon-sm" aria-label="上一页" disabled={data.page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}><ChevronLeft aria-hidden /></Button>
                        <Button type="button" variant="outline" size="icon-sm" aria-label="下一页" disabled={data.page * PAGE_SIZE >= data.total} onClick={() => setPage((current) => current + 1)}><ChevronRight aria-hidden /></Button>
                    </div>
                </div> : null}
            </Card>

            <Card>
                <CardHeader title="访客详情" description={selectedId ? "额度按站点时区计算。" : "在左侧选择一位访客。"} />
                {!selectedId ? <div className="p-5"><EmptyState title="未选择访客" description="点击左侧列表中的任意一行查看详情。" /></div>
                    : detailError ? <div className="p-5"><Banner>{detailError}</Banner></div>
                        : !detail ? <Loading label="正在读取访客详情…" />
                            : <div className="grid gap-4 p-5">
                                {notice ? <Banner tone="success">{notice}</Banner> : null}
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <div className="font-mono text-xs">{detail.client.fingerprint || detail.client.id}</div>
                                        <div className="mt-1 text-xs text-muted-foreground">首次访问 {formatDateTime(detail.client.firstSeenAt)}</div>
                                    </div>
                                    <Badge variant={detail.client.blocked ? "destructive" : "secondary"}>{detail.client.blocked ? "已封禁" : "正常"}</Badge>
                                </div>
                                <div className="grid gap-2">
                                    {capabilityOrder.map((capability) => <QuotaRow key={capability} capability={capability} quota={detail.quota.capabilities[capability]} />)}
                                </div>
                                <div className="grid gap-2 rounded-xl border border-border px-3 py-3">
                                    <div className="text-xs font-medium text-muted-foreground">重置额度</div>
                                    <div className="flex flex-wrap gap-2">
                                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void resetQuota("daily")}><RotateCcw aria-hidden />今日</Button>
                                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void resetQuota("weekly")}><RotateCcw aria-hidden />本周</Button>
                                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void resetQuota("all")}><RotateCcw aria-hidden />全部</Button>
                                    </div>
                                </div>
                                <Button type="button" variant={detail.client.blocked ? "outline" : "destructive"} disabled={busy} onClick={() => void toggleBlock()}>
                                    {detail.client.blocked ? <ShieldCheck aria-hidden /> : <Ban aria-hidden />}{detail.client.blocked ? "解除封禁" : "封禁访客"}
                                </Button>
                                <div>
                                    <div className="mb-2 text-xs font-medium text-muted-foreground">IP 记录（{detail.ips.length}）</div>
                                    <div className="grid gap-1.5">{detail.ips.slice(0, 10).map((item) => <div key={item.ip} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 px-3 py-1.5 text-xs">
                                        <span className="font-mono">{item.ip}</span>
                                        <span className="text-muted-foreground">{formatNumber(item.hits)} 次 · {formatDateTime(item.lastSeenAt)}</span>
                                    </div>)}</div>
                                </div>
                                <div>
                                    <div className="mb-2 text-xs font-medium text-muted-foreground">最近请求（{detail.events.length}）</div>
                                    {detail.events.length === 0 ? <p className="m-0 text-xs text-muted-foreground">还没有请求记录。</p> : <div className="grid gap-1.5">{detail.events.slice(0, 10).map((event) => <div key={event.id} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 px-3 py-1.5 text-xs">
                                        <span>{capabilityLabels[event.capability]} · {event.model || "未知模型"}</span>
                                        <span className="text-muted-foreground">{formatDateTime(event.createdAt)} · {event.units} 单位</span>
                                    </div>)}</div>}
                                </div>
                            </div>}
            </Card>
        </div>
    </div>;
}

function QuotaRow({ capability, quota }: { capability: HostedCapability; quota: { dailyUsed: number; dailyLimit: number; weeklyUsed: number; weeklyLimit: number } }) {
    const daily = quota.dailyLimit > 0 ? `${formatNumber(quota.dailyUsed)} / ${formatNumber(quota.dailyLimit)}` : `${formatNumber(quota.dailyUsed)} / 不限`;
    const weekly = quota.weeklyLimit > 0 ? `${formatNumber(quota.weeklyUsed)} / ${formatNumber(quota.weeklyLimit)}` : `${formatNumber(quota.weeklyUsed)} / 不限`;
    return <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 px-3 py-2 text-sm">
        <span className="font-medium">{capabilityLabels[capability]}</span>
        <span className="text-xs text-muted-foreground">今日 <span className="tabular-nums text-foreground">{daily}</span> · 本周 <span className="tabular-nums text-foreground">{weekly}</span></span>
    </div>;
}
