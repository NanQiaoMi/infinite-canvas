import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BarChart3, Gauge, LayoutDashboard, LogOut, Moon, RefreshCw, Settings2, SlidersHorizontal, Sun, UserRound, Users } from "lucide-react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

import { ADMIN_UNAUTHORIZED_EVENT, adminApi } from "./api";
import { ChannelsPanel } from "./channels";
import { ClientsPanel } from "./clients";
import { OverviewPanel } from "./overview";
import { QuotaPolicyPanel } from "./quota-policy";
import { SettingsPanel } from "./settings";
import type { AdminSession } from "./types";
import { Banner, Field, Loading } from "./ui";
import { UsagePanel } from "./usage";

type Theme = "light" | "dark";
type Tab = "overview" | "usage" | "clients" | "channels" | "quota" | "settings";

const tabs: Array<{ id: Tab; label: string; icon: typeof LayoutDashboard }> = [
    { id: "overview", label: "概览", icon: LayoutDashboard },
    { id: "usage", label: "用量统计", icon: BarChart3 },
    { id: "clients", label: "访客管理", icon: Users },
    { id: "channels", label: "渠道与模型", icon: SlidersHorizontal },
    { id: "quota", label: "额度策略", icon: Gauge },
    { id: "settings", label: "站点设置", icon: Settings2 },
];

export function AdminApp() {
    const [session, setSession] = useState<AdminSession | null>(null);
    const [checking, setChecking] = useState(true);
    const [tab, setTab] = useState<Tab>("overview");
    const [theme, setTheme] = useState<Theme>(() => readTheme());

    useEffect(() => {
        applyTheme(theme);
        persistTheme(theme);
    }, [theme]);

    useEffect(() => {
        let active = true;
        void adminApi.session()
            .then((value) => { if (active) setSession(value); })
            .catch(() => { if (active) setSession(null); })
            .finally(() => { if (active) setChecking(false); });
        return () => { active = false; };
    }, []);

    useEffect(() => {
        const expire = () => {
            setSession(null);
            setChecking(false);
        };
        window.addEventListener(ADMIN_UNAUTHORIZED_EVENT, expire);
        return () => window.removeEventListener(ADMIN_UNAUTHORIZED_EVENT, expire);
    }, []);

    const logout = useCallback(async () => {
        try {
            await adminApi.logout();
        } catch {
            // 会话可能已经过期，本地状态仍然需要清空。
        }
        setSession(null);
        setTab("overview");
    }, []);

    if (checking) return <div className="grid min-h-dvh place-items-center bg-background text-foreground"><Loading label="正在检查管理员会话…" /></div>;
    if (!session) return <LoginScreen theme={theme} onThemeChange={setTheme} onLogin={(value) => { setSession(value); setChecking(false); setTab("overview"); }} />;

    return <div className="min-h-dvh bg-background text-foreground">
        <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(#e5e7eb_1px,transparent_1px)] [background-size:22px_22px] opacity-60 dark:bg-[radial-gradient(rgba(245,245,244,.14)_1px,transparent_1px)]" />
        <header className="sticky top-0 z-20 border-b border-border bg-background/85 backdrop-blur">
            <div className="relative mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div className="flex items-center gap-3">
                    <div className="grid size-9 place-items-center rounded-xl bg-primary text-primary-foreground"><LayoutDashboard className="size-4" /></div>
                    <div>
                        <div className="text-xs text-muted-foreground">无限画布</div>
                        <div className="text-sm font-semibold leading-5">管理后台</div>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline"><UserRound aria-hidden />{session.username}</Badge>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="切换主题" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
                        {theme === "dark" ? <Sun aria-hidden /> : <Moon aria-hidden />}
                    </Button>
                    <Button type="button" variant="outline" size="sm" asChild><a href="/">返回画布</a></Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => void logout()}><LogOut aria-hidden />退出</Button>
                </div>
            </div>
            <div className="relative mx-auto flex max-w-7xl gap-1 overflow-x-auto px-5">
                {tabs.map((item) => {
                    const Icon = item.icon;
                    const active = tab === item.id;
                    return <button
                        key={item.id}
                        type="button"
                        aria-current={active ? "page" : undefined}
                        className={cn(
                            "-mb-px inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-medium transition-colors",
                            active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                        )}
                        onClick={() => setTab(item.id)}
                    >
                        <Icon className="size-4" />{item.label}
                    </button>;
                })}
            </div>
        </header>
        <main className="relative mx-auto max-w-7xl px-5 py-6">
            {tab === "overview" ? <OverviewPanel />
                : tab === "usage" ? <UsagePanel />
                    : tab === "clients" ? <ClientsPanel />
                        : tab === "channels" ? <ChannelsPanel />
                            : tab === "quota" ? <QuotaPolicyPanel />
                                : <SettingsPanel />}
        </main>
    </div>;
}

function LoginScreen({ theme, onThemeChange, onLogin }: { theme: Theme; onThemeChange: (theme: Theme) => void; onLogin: (session: AdminSession) => void }) {
    const [username, setUsername] = useState("admin");
    const [credential, setCredential] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            const result = await adminApi.login(username.trim(), credential);
            onLogin({ admin: true, username: result.username, expiresAt: result.expiresAt });
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "登录失败");
        } finally {
            setBusy(false);
        }
    };

    return <div className="relative grid min-h-dvh place-items-center overflow-hidden bg-background px-4 text-foreground">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_20%_10%,rgba(120,120,120,.16),transparent_42%),radial-gradient(circle_at_80%_90%,rgba(120,120,120,.12),transparent_40%)]" />
        <div className="relative w-full max-w-sm rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-xl">
            <div className="flex items-start justify-between gap-3">
                <div>
                    <div className="text-xs text-muted-foreground">无限画布</div>
                    <h1 className="m-0 mt-1 text-xl font-semibold">管理后台</h1>
                    <p className="m-0 mt-1 text-xs leading-5 text-muted-foreground">使用管理员账号登录，管理渠道、默认模型与访客额度。</p>
                </div>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="切换主题" onClick={() => onThemeChange(theme === "dark" ? "light" : "dark")}>
                    {theme === "dark" ? <Sun aria-hidden /> : <Moon aria-hidden />}
                </Button>
            </div>
            <form className="mt-6 grid gap-4" onSubmit={(event) => void submit(event)}>
                {error ? <Banner>{error}</Banner> : null}
                <Field label="用户名">
                    <Input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder="admin" required />
                </Field>
                <Field label="密码">
                    <Input type="password" autoComplete="off" value={credential} onChange={(event) => setCredential(event.target.value)} required />
                </Field>
                <Button type="submit" disabled={busy || !username.trim() || !credential}>
                    {busy ? <RefreshCw className="animate-spin" aria-hidden /> : null}{busy ? "登录中…" : "登录"}
                </Button>
            </form>
            <p className="m-0 mt-5 border-t border-border pt-4 text-[11px] leading-5 text-muted-foreground">
                首次部署时生成的初始密码只在服务启动日志中显示一次。忘记密码时可在服务端重新设置管理员密码。
            </p>
        </div>
    </div>;
}

function themeStorageKey() {
    try {
        return Object.keys(localStorage).find((key) => key.endsWith(":theme_store")) ?? "";
    } catch {
        return "";
    }
}

function readTheme(): Theme {
    const key = themeStorageKey();
    if (key) {
        try {
            const raw = JSON.parse(localStorage.getItem(key) || "{}") as { state?: { baseTheme?: unknown; theme?: unknown } };
            const value = raw.state?.baseTheme ?? raw.state?.theme;
            if (value === "light" || value === "dark") return value;
        } catch {
            // 读取失败时使用 DOM 当前主题。
        }
    }
    return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function applyTheme(theme: Theme) {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
}

function persistTheme(theme: Theme) {
    const key = themeStorageKey();
    if (!key) return;
    try {
        const raw = JSON.parse(localStorage.getItem(key) || "{}") as { state?: Record<string, unknown>; version?: number };
        raw.state = { ...raw.state, baseTheme: theme, theme };
        localStorage.setItem(key, JSON.stringify(raw));
    } catch {
        // 主题持久化失败不影响后台使用。
    }
}
