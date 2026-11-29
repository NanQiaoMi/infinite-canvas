import type { ReactNode } from "react";
import { AlertCircle, CheckCircle2, Info, LoaderCircle } from "lucide-react";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import type { HostedCapability } from "@workbench/types/hosted";

export const capabilityOrder: HostedCapability[] = ["image", "text", "video", "audio"];

export const capabilityLabels: Record<HostedCapability, string> = {
    image: "图片",
    text: "文本",
    video: "视频",
    audio: "音频",
};

export function Card({ className, children }: { className?: string; children: ReactNode }) {
    return <section className={cn("rounded-2xl border border-border bg-card text-card-foreground shadow-sm", className)}>{children}</section>;
}

export function CardHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
    return <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="min-w-0">
            <h2 className="m-0 text-base font-semibold">{title}</h2>
            {description ? <p className="m-0 mt-1 text-xs leading-5 text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>;
}

export function Field({ label, hint, className, children }: { label: ReactNode; hint?: ReactNode; className?: string; children: ReactNode }) {
    return <label className={cn("grid gap-1.5 text-sm", className)}>
        <span className="font-medium">{label}</span>
        {children}
        {hint ? <span className="text-xs leading-5 text-muted-foreground">{hint}</span> : null}
    </label>;
}

export function StatCard({ label, value, detail, icon }: { label: string; value: ReactNode; detail?: ReactNode; icon?: ReactNode }) {
    return <Card className="p-5">
        <div className="flex items-start justify-between gap-3">
            <div>
                <div className="text-xs font-medium tracking-wide text-muted-foreground">{label}</div>
                <div className="mt-2 text-2xl font-semibold tabular-nums">{value}</div>
                {detail ? <div className="mt-1 text-xs leading-5 text-muted-foreground">{detail}</div> : null}
            </div>
            {icon ? <div className="grid size-9 place-items-center rounded-xl bg-muted text-muted-foreground">{icon}</div> : null}
        </div>
    </Card>;
}

export function Banner({ tone = "error", children }: { tone?: "error" | "success" | "info"; children: ReactNode }) {
    const style = tone === "success"
        ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300"
        : tone === "info"
            ? "border-border bg-muted/70 text-muted-foreground"
            : "border-destructive/30 bg-destructive/5 text-destructive";
    const Icon = tone === "success" ? CheckCircle2 : tone === "info" ? Info : AlertCircle;
    return <div role={tone === "error" ? "alert" : "status"} className={cn("flex items-start gap-2 rounded-xl border px-3 py-2 text-sm leading-6", style)}>
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0">{children}</div>
    </div>;
}

export function Loading({ label = "正在加载…" }: { label?: string }) {
    return <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
        <LoaderCircle aria-hidden className="size-4 animate-spin" />
        {label}
    </div>;
}

export function EmptyState({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
    return <div className="grid place-items-center gap-2 rounded-xl border border-dashed border-border px-6 py-12 text-center">
        <div className="text-sm font-medium">{title}</div>
        {description ? <div className="max-w-md text-xs leading-5 text-muted-foreground">{description}</div> : null}
        {action ? <div className="pt-2">{action}</div> : null}
    </div>;
}

export function formatNumber(value: number) {
    return new Intl.NumberFormat("zh-CN").format(value);
}

export function formatDuration(seconds: number) {
    if (seconds < 60) return `${Math.max(0, Math.floor(seconds))} 秒`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟`;
    if (seconds < 86_400) return `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`;
    return `${Math.floor(seconds / 86_400)} 天 ${Math.floor((seconds % 86_400) / 3600)} 小时`;
}

export function formatDateTime(value: string | number | null) {
    if (value === null) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return date.toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function formatReset(value: string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}
