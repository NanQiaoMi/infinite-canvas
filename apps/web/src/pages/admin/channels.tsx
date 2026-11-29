import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, KeyRound, Plus, RefreshCw, Save, Server, Trash2 } from "lucide-react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import type { ChannelModel, ModelChannel, ModelGroup } from "@infinite-canvas/shared/channels";
import type { HostedCapability } from "@workbench/types/hosted";

import { adminApi } from "./api";
import { Banner, Card, CardHeader, EmptyState, Field, Loading, capabilityLabels, capabilityOrder } from "./ui";

type TestResult = { models: string[]; error?: string };
type DefaultModels = Partial<Record<HostedCapability, string>>;

const SEPARATOR = "::";
const capabilities = capabilityOrder;

export function ChannelsPanel() {
    const [channels, setChannels] = useState<ModelChannel[] | null>(null);
    const [defaults, setDefaults] = useState<DefaultModels>({});
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [testing, setTesting] = useState("");
    const [testResults, setTestResults] = useState<Record<string, TestResult>>({});
    const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

    const load = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const data = await adminApi.channels();
            setChannels(cloneChannels(data.channels));
            setDefaults({ ...data.defaultModels });
            setTestResults({});
            setNotice("");
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "读取渠道失败");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const modelOptions = useMemo(() => {
        const options: Array<{ value: string; label: string; capability: ChannelModel["capability"] }> = [];
        const seen = new Set<string>();
        for (const channel of channels ?? []) {
            for (const group of channel.groups) {
                for (const model of group.models) {
                    const name = model.name.trim();
                    const value = `${group.id}${SEPARATOR}${name}`;
                    if (!name || seen.has(value)) continue;
                    seen.add(value);
                    options.push({
                        value,
                        capability: model.capability,
                        label: `${channel.name.trim() || "未命名渠道"} / ${group.name.trim() || "默认分组"} / ${name}`,
                    });
                }
            }
        }
        return options;
    }, [channels]);

    const mutate = (updater: (current: ModelChannel[]) => ModelChannel[]) => {
        if (!channels) return;
        const next = updater(channels);
        setChannels(next);
        setDefaults((current) => validDefaults(next, current));
        setNotice("");
    };

    const patchChannel = (channelIndex: number, patch: Partial<ModelChannel>) => {
        mutate((current) => current.map((channel, index) => index === channelIndex ? { ...channel, ...patch } : channel));
    };

    const patchGroup = (channelIndex: number, groupIndex: number, patch: Partial<ModelGroup>) => {
        mutate((current) => current.map((channel, index) => index !== channelIndex ? channel : {
            ...channel,
            groups: channel.groups.map((group, groupIdx) => groupIdx === groupIndex ? { ...group, ...patch } : group),
        }));
    };

    const patchModel = (channelIndex: number, groupIndex: number, modelIndex: number, patch: Partial<ChannelModel>) => {
        mutate((current) => current.map((channel, index) => index !== channelIndex ? channel : {
            ...channel,
            groups: channel.groups.map((group, groupIdx) => groupIdx !== groupIndex ? group : {
                ...group,
                models: group.models.map((model, idx) => idx === modelIndex ? { ...model, ...patch } : model),
            }),
        }));
    };

    const addChannel = () => {
        mutate((current) => [...current, { id: newId(), name: "新渠道", baseUrl: "", groups: [newGroup()] }]);
    };

    const removeChannel = (channelIndex: number) => {
        const target = channels?.[channelIndex];
        if (!target || !window.confirm(`确定删除渠道「${target.name || "未命名渠道"}」及其全部密钥吗？`)) return;
        mutate((current) => current.filter((_, index) => index !== channelIndex));
    };

    const addGroup = (channelIndex: number) => {
        mutate((current) => current.map((channel, index) => index === channelIndex ? { ...channel, groups: [...channel.groups, newGroup()] } : channel));
    };

    const removeGroup = (channelIndex: number, groupIndex: number) => {
        const target = channels?.[channelIndex]?.groups[groupIndex];
        if (!target || !window.confirm(`确定删除分组「${target.name || "默认分组"}」及其密钥吗？`)) return;
        mutate((current) => current.map((channel, index) => index !== channelIndex ? channel : {
            ...channel,
            groups: channel.groups.filter((_, idx) => idx !== groupIndex),
        }));
    };

    const addModel = (channelIndex: number, groupIndex: number) => {
        mutate((current) => current.map((channel, index) => index !== channelIndex ? channel : {
            ...channel,
            groups: channel.groups.map((group, idx) => idx !== groupIndex ? group : {
                ...group,
                models: [...group.models, { name: "", capability: "image" }],
            }),
        }));
    };

    const removeModel = (channelIndex: number, groupIndex: number, modelIndex: number) => {
        mutate((current) => current.map((channel, index) => index !== channelIndex ? channel : {
            ...channel,
            groups: channel.groups.map((group, idx) => idx !== groupIndex ? group : {
                ...group,
                models: group.models.filter((_, modelIdx) => modelIdx !== modelIndex),
            }),
        }));
    };

    const testGroup = async (channel: ModelChannel, group: ModelGroup) => {
        if (!channel.baseUrl.trim()) {
            setTestResults((current) => ({ ...current, [group.id]: { models: [], error: "请先填写渠道服务地址" } }));
            return;
        }
        setTesting(`${channel.id}:${group.id}`);
        setTestResults((current) => {
            const next = { ...current };
            delete next[group.id];
            return next;
        });
        try {
            const result = await adminApi.testChannel({
                baseUrl: channel.baseUrl,
                apiKey: group.apiKey,
                channelId: channel.id,
                groupId: group.id,
            });
            setTestResults((current) => ({ ...current, [group.id]: { models: result.models } }));
        } catch (reason) {
            setTestResults((current) => ({ ...current, [group.id]: { models: [], error: reason instanceof Error ? reason.message : "读取模型失败" } }));
        } finally {
            setTesting("");
        }
    };

    const addFetchedModel = (channelIndex: number, groupIndex: number, name: string) => {
        mutate((current) => current.map((channel, index) => index !== channelIndex ? channel : {
            ...channel,
            groups: channel.groups.map((group, idx) => {
                if (idx !== groupIndex || group.models.some((model) => model.name.trim() === name)) return group;
                return { ...group, models: [...group.models, { name, capability: inferCapability(name) }] };
            }),
        }));
    };

    const save = async () => {
        if (!channels) return;
        const missingBaseUrl = channels.find((channel) => !channel.baseUrl.trim());
        if (missingBaseUrl) {
            setError(`渠道「${missingBaseUrl.name.trim() || "未命名渠道"}」缺少服务地址。`);
            setNotice("");
            return;
        }
        setSaving(true);
        setError("");
        setNotice("");
        try {
            const payload = channels.map((channel) => ({
                ...channel,
                name: channel.name.trim() || "未命名渠道",
                baseUrl: channel.baseUrl.trim(),
                groups: channel.groups.map((group) => ({
                    ...group,
                    name: group.name.trim() || "默认分组",
                    models: group.models
                        .map((model) => ({ ...model, name: model.name.trim(), scriptId: model.scriptId?.trim() || undefined }))
                        .filter((model) => model.name),
                })),
            }));
            const result = await adminApi.saveChannels(payload, defaults);
            setChannels(cloneChannels(result.channels));
            setDefaults({ ...result.defaultModels });
            setTestResults({});
            setNotice("渠道与默认模型已保存，访客刷新页面后生效。");
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "保存渠道失败");
        } finally {
            setSaving(false);
        }
    };

    const setDefault = (capability: HostedCapability, value: string) => {
        setDefaults((current) => {
            const next = { ...current };
            if (value === "__none") delete next[capability];
            else next[capability] = value;
            return next;
        });
        setNotice("");
    };

    if (loading && !channels) return <Loading label="正在读取渠道配置…" />;
    if (!channels) return <Banner>{error || "读取渠道失败"}</Banner>;

    return <div className="grid gap-5">
        {error ? <Banner>{error}</Banner> : null}
        {notice ? <Banner tone="success">{notice}</Banner> : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
                <h1 className="m-0 text-xl font-semibold">渠道与模型</h1>
                <p className="m-0 mt-1 text-sm text-muted-foreground">密钥只保存在服务端，保存后不会再回传到浏览器。</p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={saving}>
                <RefreshCw aria-hidden />重新读取
            </Button>
        </div>

        {channels.length === 0 ? <EmptyState
            title="还没有配置渠道"
            description="添加一个上游服务并填入 API Key，访客才能开始生成。"
            action={<Button type="button" onClick={addChannel}><Plus aria-hidden />添加渠道</Button>}
        /> : channels.map((channel, channelIndex) => {
            const isCollapsed = collapsed[channel.id] === true;
            return <Card key={channel.id || channelIndex}>
                <div className="flex flex-wrap items-start gap-3 border-b border-border px-5 py-4">
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={isCollapsed ? "展开渠道" : "收起渠道"}
                        onClick={() => setCollapsed((current) => ({ ...current, [channel.id]: !isCollapsed }))}
                    >
                        {isCollapsed ? <ChevronRight aria-hidden /> : <ChevronDown aria-hidden />}
                    </Button>
                    <div className="grid min-w-[12rem] flex-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                        <Input
                            aria-label="渠道名称"
                            className="font-semibold"
                            placeholder="渠道名称"
                            value={channel.name}
                            onChange={(event) => patchChannel(channelIndex, { name: event.target.value })}
                        />
                        <Input
                            aria-label="渠道服务地址"
                            placeholder="https://api.openai.com 或 https://gateway.example/v1"
                            value={channel.baseUrl}
                            onChange={(event) => patchChannel(channelIndex, { baseUrl: event.target.value })}
                        />
                    </div>
                    <Badge variant={channel.groups.some((group) => group.hasApiKey) ? "secondary" : "outline"}>
                        {channel.groups.filter((group) => group.hasApiKey).length} 个已配置密钥
                    </Badge>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="删除渠道" onClick={() => removeChannel(channelIndex)}>
                        <Trash2 aria-hidden />
                    </Button>
                </div>

                {isCollapsed ? <p className="m-0 px-5 py-4 text-xs text-muted-foreground">已收起 {channel.groups.length} 个分组。</p> : <div className="grid gap-4 p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-medium"><Server className="size-4" />分组</div>
                        <Button type="button" variant="outline" size="sm" onClick={() => addGroup(channelIndex)}><Plus aria-hidden />添加分组</Button>
                    </div>

                    {channel.groups.length === 0 ? <EmptyState title="这个渠道还没有分组" description="分组用于隔离不同 API Key 下的模型。" action={<Button type="button" size="sm" onClick={() => addGroup(channelIndex)}>添加分组</Button>} /> : channel.groups.map((group, groupIndex) => {
                        const test = testResults[group.id];
                        const testKey = `${channel.id}:${group.id}`;
                        const busy = testing === testKey;
                        return <div key={group.id || groupIndex} className="grid gap-4 rounded-xl border border-border bg-muted/25 p-4">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="flex items-center gap-2">
                                    <Badge variant="outline">分组 {groupIndex + 1}</Badge>
                                    {group.hasApiKey ? <Badge variant="secondary"><KeyRound aria-hidden />密钥已保存</Badge> : <Badge variant="outline">未配置密钥</Badge>}
                                </div>
                                <Button type="button" variant="ghost" size="icon-sm" aria-label="删除分组" onClick={() => removeGroup(channelIndex, groupIndex)}>
                                    <Trash2 aria-hidden />
                                </Button>
                            </div>

                            <div className="grid gap-3 lg:grid-cols-2">
                                <Field label="分组名称">
                                    <Input value={group.name} placeholder="例如：主账号" onChange={(event) => patchGroup(channelIndex, groupIndex, { name: event.target.value })} />
                                </Field>
                                <Field label="API Key" hint="留空保存时保留原有密钥；服务端不会把密钥返回浏览器。">
                                    <div className="flex flex-wrap gap-2">
                                        <Input
                                            className="min-w-[12rem] flex-1"
                                            type="password" autoComplete="off"
                                            placeholder={group.hasApiKey ? "已保存，留空保持不变" : "sk-…"}
                                            value={group.apiKey}
                                            onChange={(event) => patchGroup(channelIndex, groupIndex, { apiKey: event.target.value })}
                                        />
                                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void testGroup(channel, group)}>
                                            {busy ? <RefreshCw className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}拉取模型
                                        </Button>
                                        {group.hasApiKey ? <Button type="button" variant="ghost" size="sm" onClick={() => patchGroup(channelIndex, groupIndex, { apiKey: "", hasApiKey: false })}>清除密钥</Button> : null}
                                    </div>
                                </Field>
                            </div>

                            {test ? test.error ? <Banner>{test.error}</Banner> : <div className="rounded-xl border border-border bg-background/70 p-3">
                                <div className="text-xs text-muted-foreground">上游返回 {test.models.length} 个模型，点击即可添加：</div>
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                    {test.models.map((name) => {
                                        const added = group.models.some((model) => model.name.trim() === name);
                                        return <Button key={name} type="button" variant="outline" size="xs" disabled={added} onClick={() => addFetchedModel(channelIndex, groupIndex, name)}>
                                            {name}{added ? null : <Plus aria-hidden />}
                                        </Button>;
                                    })}
                                    {test.models.length === 0 ? <span className="text-xs text-muted-foreground">上游没有返回模型。</span> : null}
                                </div>
                            </div> : null}

                            <div className="grid gap-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="text-sm font-medium">模型</div>
                                    <Button type="button" variant="outline" size="sm" onClick={() => addModel(channelIndex, groupIndex)}><Plus aria-hidden />添加模型</Button>
                                </div>
                                {group.models.length === 0 ? <p className="m-0 rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">还没有模型；可以填写名称，或点「拉取模型」从上游读取。</p> : <div className="grid gap-2">
                                    <div className="hidden gap-2 px-1 text-[11px] text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1fr)_8rem_minmax(0,10rem)_2rem]">
                                        <span>模型名称</span><span>用途</span><span>调用脚本（可选）</span><span />
                                    </div>
                                    {group.models.map((model, modelIndex) => <div key={modelIndex} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_minmax(0,10rem)_2rem]">
                                        <Input
                                            aria-label="模型名称"
                                            placeholder="例如：gpt-image-1"
                                            value={model.name}
                                            onChange={(event) => patchModel(channelIndex, groupIndex, modelIndex, { name: event.target.value })}
                                        />
                                        <Select value={model.capability} onValueChange={(value) => patchModel(channelIndex, groupIndex, modelIndex, { capability: value as ChannelModel["capability"] })}>
                                            <SelectTrigger className="w-full" aria-label="模型用途"><SelectValue /></SelectTrigger>
                                            <SelectContent>
                                                {capabilities.map((capability) => <SelectItem key={capability} value={capability}>{capabilityLabels[capability]}</SelectItem>)}
                                            </SelectContent>
                                        </Select>
                                        <Input
                                            aria-label="调用脚本"
                                            placeholder="自动匹配"
                                            value={model.scriptId ?? ""}
                                            onChange={(event) => patchModel(channelIndex, groupIndex, modelIndex, { scriptId: event.target.value || undefined })}
                                        />
                                        <Button type="button" variant="ghost" size="icon-sm" aria-label="删除模型" onClick={() => removeModel(channelIndex, groupIndex, modelIndex)}>
                                            <Trash2 aria-hidden />
                                        </Button>
                                    </div>)}
                                </div>}
                            </div>
                        </div>;
                    })}
                </div>}
            </Card>;
        })}

        <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="outline" onClick={addChannel} disabled={saving}><Plus aria-hidden />添加渠道</Button>
        </div>

        <Card>
            <CardHeader title="默认模型" description="新访客会优先使用这里的模型；没有设置时按用途自动选择第一个可用模型。" />
            <div className="grid gap-4 p-5 sm:grid-cols-2">
                {capabilities.map((capability) => <Field key={capability} label={`${capabilityLabels[capability]}默认模型`}>
                    <Select value={defaults[capability] ?? "__none"} onValueChange={(value) => setDefault(capability, value)}>
                        <SelectTrigger className="w-full"><SelectValue placeholder="自动选择" /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="__none">自动选择</SelectItem>
                            {modelOptions.filter((option) => option.capability === capability).map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </Field>)}
            </div>
        </Card>

        <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-background/95 p-3 shadow-lg backdrop-blur">
            <span className="px-1 text-xs text-muted-foreground">保存后立即对新的生成请求生效。画布页面需要刷新才能读取新渠道。</span>
            <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => void load()} disabled={saving}>放弃修改</Button>
                <Button type="button" onClick={() => void save()} disabled={saving}>
                    <Save aria-hidden />{saving ? "保存中…" : "保存渠道"}
                </Button>
            </div>
        </div>
    </div>;
}

function newId() {
    return globalThis.crypto?.randomUUID?.() ?? `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function newGroup(): ModelGroup {
    return { id: newId(), name: "默认分组", apiKey: "", hasApiKey: false, models: [] };
}

function cloneChannels(channels: ModelChannel[]): ModelChannel[] {
    return channels.map((channel) => ({
        ...channel,
        groups: channel.groups.map((group) => ({
            ...group,
            apiKey: group.apiKey ?? "",
            hasApiKey: Boolean(group.hasApiKey),
            models: group.models.map((model) => ({ ...model })),
        })),
    }));
}

function validDefaults(channels: ModelChannel[], current: DefaultModels): DefaultModels {
    const options = new Set<string>();
    for (const channel of channels) {
        for (const group of channel.groups) {
            for (const model of group.models) {
                const name = model.name.trim();
                if (name) options.add(`${group.id}${SEPARATOR}${name}`);
            }
        }
    }
    const next: DefaultModels = {};
    for (const capability of capabilities) {
        const value = current[capability];
        if (value && options.has(value)) next[capability] = value;
    }
    return next;
}

function inferCapability(name: string): ChannelModel["capability"] {
    if (/video|veo|kling|sora|runway|pika/i.test(name)) return "video";
    if (/audio|tts|speech|voice|whisper|music/i.test(name)) return "audio";
    if (/image|dall-e|dalle|flux|midjourney|stable-diffusion|\bsd\b|imagen/i.test(name)) return "image";
    if (/gpt|claude|gemini|llama|deepseek|qwen|chat|text|reason/i.test(name)) return "text";
    return "image";
}
