import { useCallback, useEffect, useState } from "react";
import { Clock3, RefreshCw, Save, ShieldCheck } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import type { HostedCapability, HostedCapabilityLimits, HostedQuotaPolicy } from "@workbench/types/hosted";

import { adminApi } from "./api";
import type { AdminQuotaWindow } from "./types";
import { Banner, Card, CardHeader, Field, Loading, capabilityLabels, capabilityOrder, formatReset } from "./ui";

const limitFields: Array<{ key: keyof HostedCapabilityLimits; label: string }> = [
    { key: "daily", label: "每日限额" },
    { key: "weekly", label: "每周限额" },
    { key: "ipDaily", label: "单 IP 每日" },
    { key: "ipWeekly", label: "单 IP 每周" },
];

export function QuotaPolicyPanel() {
    const [policy, setPolicy] = useState<HostedQuotaPolicy | null>(null);
    const [quotaWindow, setQuotaWindow] = useState<AdminQuotaWindow | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    const load = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const data = await adminApi.quota();
            setPolicy(clonePolicy(data.policy));
            setQuotaWindow(data.window);
            setNotice("");
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "读取额度策略失败");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const updateLimit = (capability: HostedCapability, key: keyof HostedCapabilityLimits, value: string) => {
        const number = Math.max(0, Math.min(1_000_000, Math.floor(Number(value) || 0)));
        setPolicy((current) => current ? {
            ...current,
            capabilities: {
                ...current.capabilities,
                [capability]: { ...current.capabilities[capability], [key]: number },
            },
        } : current);
        setNotice("");
    };

    const save = async () => {
        if (!policy) return;
        setSaving(true);
        setError("");
        setNotice("");
        try {
            const data = await adminApi.saveQuota(policy);
            setPolicy(clonePolicy(data.policy));
            setQuotaWindow(data.window);
            setNotice("额度策略已保存，新的请求立即按新策略计费。");
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "保存额度策略失败");
        } finally {
            setSaving(false);
        }
    };

    if (loading && !policy) return <Loading label="正在读取额度策略…" />;
    if (!policy) return <Banner>{error || "读取额度策略失败"}</Banner>;

    return <div className="grid gap-5">
        {error ? <Banner>{error}</Banner> : null}
        {notice ? <Banner tone="success">{notice}</Banner> : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
                <h1 className="m-0 text-xl font-semibold">额度策略</h1>
                <p className="m-0 mt-1 text-sm text-muted-foreground">按站点时区自动重置；0 表示不限或关闭对应限制。</p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={saving}>
                <RefreshCw aria-hidden />重新读取
            </Button>
        </div>

        <Card>
            <CardHeader title="时间与口径" description="每日按站点时区 00:00 重置，每周从周一开始。" />
            <div className="grid gap-4 p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                <Field label="站点时区" hint="IANA 时区名称，例如 Asia/Shanghai、UTC、America/New_York。">
                    <Input
                        list="admin-timezones"
                        value={policy.timezone}
                        placeholder="Asia/Shanghai"
                        onChange={(event) => {
                            setPolicy({ ...policy, timezone: event.target.value });
                            setNotice("");
                        }}
                    />
                    <datalist id="admin-timezones">
                        {["Asia/Shanghai", "Asia/Hong_Kong", "Asia/Tokyo", "Asia/Singapore", "UTC", "America/New_York", "Europe/London"].map((zone) => <option key={zone} value={zone} />)}
                    </datalist>
                </Field>
                <div className="grid gap-2 rounded-xl border border-border bg-muted/30 p-4 text-xs leading-5 text-muted-foreground">
                    <div className="flex items-center gap-2 text-sm font-medium text-foreground"><Clock3 className="size-4" />当前窗口</div>
                    <div>今日开始：{quotaWindow ? formatReset(quotaWindow.dayStart) : "—"}</div>
                    <div>本周开始：{quotaWindow ? formatReset(quotaWindow.weekStart) : "—"}</div>
                    <div>下次日重置：{quotaWindow ? formatReset(quotaWindow.nextDayReset) : "—"}</div>
                    <div>下次周重置：{quotaWindow ? formatReset(quotaWindow.nextWeekReset) : "—"}</div>
                </div>
            </div>
        </Card>

        <div className="grid gap-5 lg:grid-cols-2">
            {capabilityOrder.map((capability) => <Card key={capability}>
                <CardHeader title={`${capabilityLabels[capability]}额度`} description={capability === "image" ? "按生成张数计费。" : "按请求次数计费。"} />
                <div className="grid gap-4 p-5 sm:grid-cols-2">
                    {limitFields.map((field) => <Field key={field.key} label={field.label}>
                        <Input
                            type="number"
                            min={0}
                            max={1_000_000}
                            step={1}
                            inputMode="numeric"
                            value={policy.capabilities[capability][field.key]}
                            onChange={(event) => updateLimit(capability, field.key, event.target.value)}
                        />
                    </Field>)}
                </div>
            </Card>)}
        </div>

        <Card>
            <CardHeader title="管理员与失败退款" description="这些开关影响所有访客的计费行为。" />
            <div className="grid gap-4 p-5">
                <ToggleRow
                    title="管理员不受额度限制"
                    description="带有有效管理员登录 Cookie 的请求不扣减额度，也不会被 429 拦截。"
                    checked={policy.adminExempt}
                    onChange={(checked) => {
                        setPolicy({ ...policy, adminExempt: checked });
                        setNotice("");
                    }}
                />
                <ToggleRow
                    title="失败请求自动退回额度"
                    description="上游返回非 2xx、网络错误或任务创建失败时，把预留的额度退回给访客。"
                    checked={policy.refundOnFailure}
                    onChange={(checked) => {
                        setPolicy({ ...policy, refundOnFailure: checked });
                        setNotice("");
                    }}
                />
            </div>
        </Card>

        <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-background/95 p-3 shadow-lg backdrop-blur">
            <span className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground"><ShieldCheck className="size-3.5" />额度改动会记录到审计日志。</span>
            <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => void load()} disabled={saving}>放弃修改</Button>
                <Button type="button" onClick={() => void save()} disabled={saving}>
                    <Save aria-hidden />{saving ? "保存中…" : "保存策略"}
                </Button>
            </div>
        </div>
    </div>;
}

function ToggleRow({ title, description, checked, onChange }: { title: string; description: string; checked: boolean; onChange: (checked: boolean) => void }) {
    return <div className="flex items-start justify-between gap-4 rounded-xl border border-border px-4 py-3">
        <div>
            <div className="text-sm font-medium">{title}</div>
            <div className="mt-0.5 text-xs leading-5 text-muted-foreground">{description}</div>
        </div>
        <Switch checked={checked} onCheckedChange={onChange} aria-label={title} />
    </div>;
}

function clonePolicy(policy: HostedQuotaPolicy): HostedQuotaPolicy {
    return {
        ...policy,
        capabilities: Object.fromEntries(capabilityOrder.map((capability) => [capability, { ...policy.capabilities[capability] }])) as HostedQuotaPolicy["capabilities"],
    };
}
