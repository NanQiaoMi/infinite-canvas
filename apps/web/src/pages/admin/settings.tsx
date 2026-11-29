import { useCallback, useEffect, useMemo, useState } from "react";
import { KeyRound, Megaphone, RefreshCw, Save, Settings2 } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import type { HostedCapability } from "@workbench/types/hosted";

import { adminApi } from "./api";
import type { AdminSettings } from "./types";
import { Banner, Card, CardHeader, Field, Loading, capabilityLabels, capabilityOrder } from "./ui";

const NONE = "__none__";

export function SettingsPanel() {
    const [settings, setSettings] = useState<AdminSettings | null>(null);
    const [channels, setChannels] = useState<ModelChannel[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    const load = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const [settingsData, channelsData] = await Promise.all([adminApi.settings(), adminApi.channels()]);
            setSettings({
                ...settingsData,
                publicSettings: { ...settingsData.publicSettings },
                systemSettings: { ...settingsData.systemSettings },
                defaultModels: { ...settingsData.defaultModels },
            });
            setChannels(channelsData.channels);
            setNotice("");
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "读取站点设置失败");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const modelOptions = useMemo(() => {
        const options: Array<{ value: string; label: string; capability: HostedCapability }> = [];
        for (const channel of channels) {
            for (const group of channel.groups) {
                for (const model of group.models) {
                    options.push({
                        value: `${group.id}::${model.name}`,
                        label: `${channel.name.trim() || "未命名渠道"} / ${group.name.trim() || "默认分组"} / ${model.name}`,
                        capability: model.capability,
                    });
                }
            }
        }
        return options;
    }, [channels]);

    const save = async () => {
        if (!settings || saving) return;
        setSaving(true);
        setError("");
        setNotice("");
        try {
            const saved = await adminApi.saveSettings({
                publicSettings: settings.publicSettings,
                systemSettings: settings.systemSettings,
                defaultModels: settings.defaultModels,
            });
            setSettings({
                ...saved,
                publicSettings: { ...saved.publicSettings },
                systemSettings: { ...saved.systemSettings },
                defaultModels: { ...saved.defaultModels },
            });
            setNotice("站点设置已保存。");
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "保存站点设置失败");
        } finally {
            setSaving(false);
        }
    };

    if (loading && !settings) return <Loading label="正在读取站点设置…" />;
    if (!settings) return <Banner>{error || "读取站点设置失败"}</Banner>;

    return <div className="grid gap-5">
        {error ? <Banner>{error}</Banner> : null}
        {notice ? <Banner tone="success">{notice}</Banner> : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
                <h1 className="m-0 text-xl font-semibold">站点设置</h1>
                <p className="m-0 mt-1 text-sm text-muted-foreground">公开信息、默认模型与数据保留策略。</p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={saving}><RefreshCw aria-hidden />重新读取</Button>
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
            <Card>
                <CardHeader title="公开设置" description="访客打开画布时可见的站点信息。" />
                <div className="grid gap-4 p-5">
                    <div className="flex items-start justify-between gap-4 rounded-xl border border-border px-4 py-3">
                        <div>
                            <div className="text-sm font-medium">允许访客切换模型</div>
                            <div className="mt-0.5 text-xs leading-5 text-muted-foreground">关闭后只使用下方默认模型，不再显示模型选择入口。</div>
                        </div>
                        <Switch
                            checked={settings.publicSettings.allowModelSelection}
                            onCheckedChange={(checked) => {
                                setSettings({ ...settings, publicSettings: { ...settings.publicSettings, allowModelSelection: checked } });
                                setNotice("");
                            }}
                            aria-label="允许访客切换模型"
                        />
                    </div>
                    <Field label={<span className="flex items-center gap-1.5"><Megaphone className="size-4" />站点公告</span>} hint="显示在画布顶部，留空则不显示。最多 2000 字。">
                        <Textarea
                            rows={4}
                            maxLength={2_000}
                            value={settings.publicSettings.announcement}
                            onChange={(event) => {
                                setSettings({ ...settings, publicSettings: { ...settings.publicSettings, announcement: event.target.value } });
                                setNotice("");
                            }}
                            placeholder="例如：今晚 23:00–24:00 维护，期间可能无法生成。"
                        />
                    </Field>
                </div>
            </Card>

            <Card>
                <CardHeader title="默认模型" description="访客未选择模型时使用；关闭模型切换后全部请求都使用这里的默认值。" />
                <div className="grid gap-4 p-5">
                    {capabilityOrder.map((capability) => {
                        const options = modelOptions.filter((option) => option.capability === capability);
                        const current = settings.defaultModels[capability] ?? NONE;
                        return <Field key={capability} label={capabilityLabels[capability]}>
                            <Select value={current} onValueChange={(value) => {
                                const next = { ...settings.defaultModels };
                                if (value === NONE) delete next[capability];
                                else next[capability] = value;
                                setSettings({ ...settings, defaultModels: next });
                                setNotice("");
                            }}>
                                <SelectTrigger><SelectValue placeholder="不指定" /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value={NONE}>不指定</SelectItem>
                                    {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                                </SelectContent>
                            </Select>
                        </Field>;
                    })}
                    {modelOptions.length === 0 ? <p className="m-0 text-xs leading-5 text-muted-foreground">还没有可用模型，请先在「渠道与模型」中添加。</p> : null}
                </div>
            </Card>
        </div>

        <Card>
            <CardHeader title="数据保留" description="用量记录与审计日志的保留天数，超出后自动清理。" />
            <div className="grid gap-4 p-5 sm:max-w-sm">
                <Field label="保留天数" hint="范围 1–3650 天，默认 180 天。">
                    <Input
                        type="number"
                        min={1}
                        max={3_650}
                        step={1}
                        value={settings.systemSettings.retentionDays}
                        onChange={(event) => {
                            const value = Math.max(1, Math.min(3_650, Math.floor(Number(event.target.value) || 1)));
                            setSettings({ ...settings, systemSettings: { ...settings.systemSettings, retentionDays: value } });
                            setNotice("");
                        }}
                    />
                </Field>
            </div>
        </Card>

        <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-background/95 p-3 shadow-lg backdrop-blur">
            <span className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground"><Settings2 className="size-3.5" />设置改动会记录到审计日志。</span>
            <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => void load()} disabled={saving}>放弃修改</Button>
                <Button type="button" onClick={() => void save()} disabled={saving}><Save aria-hidden />{saving ? "保存中…" : "保存设置"}</Button>
            </div>
        </div>

        <PasswordCard />
    </div>;
}

function PasswordCard() {
    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    const submit = async () => {
        if (busy) return;
        setError("");
        setNotice("");
        if (newPassword.length < 8) return setError("新密码至少 8 位。");
        if (newPassword !== confirmPassword) return setError("两次输入的新密码不一致。");
        setBusy(true);
        try {
            await adminApi.changePassword(currentPassword, newPassword);
            setCurrentPassword("");
            setNewPassword("");
            setConfirmPassword("");
            setNotice("管理员密码已更新，其他已登录会话已失效。");
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "修改密码失败");
        } finally {
            setBusy(false);
        }
    };

    return <Card>
        <CardHeader title="修改管理员密码" description="修改后所有旧会话立即失效，当前浏览器会收到新的登录凭证。" />
        <form className="grid gap-4 p-5" onSubmit={(event) => {
            event.preventDefault();
            void submit();
        }}>
            {error ? <Banner>{error}</Banner> : null}
            {notice ? <Banner tone="success">{notice}</Banner> : null}
            <div className="grid gap-4 sm:grid-cols-3">
                <Field label="当前密码"><Input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required /></Field>
                <Field label="新密码" hint="至少 8 位。"><Input type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /></Field>
                <Field label="确认新密码"><Input type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required /></Field>
            </div>
            <div className="flex justify-end">
                <Button type="submit" disabled={busy || !currentPassword || !newPassword || !confirmPassword}>
                    <KeyRound aria-hidden />{busy ? "修改中…" : "修改密码"}
                </Button>
            </div>
        </form>
    </Card>;
}
