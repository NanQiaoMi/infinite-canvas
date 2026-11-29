import type {
    CapabilityCounter, HostedCapability, HostedCapabilityLimits, HostedQuotaLedger, HostedQuotaPolicy, HostedQuotaStatus,
    HostedUsageEvent,
} from "./types.js";
import { hostedCapabilities } from "./types.js";

const DAY_MS = 86_400_000;
const MAX_EVENTS = 10_000;

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
    let value = formatters.get(timeZone);
    if (!value) {
        value = new Intl.DateTimeFormat("en-CA", {
            timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
            hour: "2-digit", minute: "2-digit", second: "2-digit",
        });
        formatters.set(timeZone, value);
    }
    return value;
}

export function isValidTimeZone(timeZone: string) {
    try { formatter(timeZone).format(0); return true; }
    catch { return false; }
}

export function resolveTimeZone(timeZone: string) {
    return isValidTimeZone(timeZone) ? timeZone : "UTC";
}

export function zonedParts(timestamp: number, timeZone: string): ZonedParts {
    const values: Record<string, number> = {};
    for (const part of formatter(resolveTimeZone(timeZone)).formatToParts(new Date(timestamp))) {
        if (part.type !== "literal") values[part.type] = Number(part.value);
    }
    return { year: values.year, month: values.month, day: values.day, hour: values.hour, minute: values.minute, second: values.second };
}

/** 本地墙钟时间与 UTC 的差值；只精确到秒，配额边界本身也按秒计算。 */
function zoneOffsetMs(timestamp: number, timeZone: string) {
    const parts = zonedParts(timestamp, timeZone);
    const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    return wall - Math.floor(timestamp / 1000) * 1000;
}

function boundaryOf(year: number, month: number, day: number, timeZone: string) {
    const wall = Date.UTC(year, month - 1, day);
    const guess = wall - zoneOffsetMs(wall, timeZone);
    return wall - zoneOffsetMs(guess, timeZone);
}

function addDays(year: number, month: number, day: number, days: number) {
    const date = new Date(Date.UTC(year, month - 1, day + days));
    return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

export function startOfDay(timestamp: number, timeZone: string) {
    const parts = zonedParts(timestamp, timeZone);
    return boundaryOf(parts.year, parts.month, parts.day, resolveTimeZone(timeZone));
}

export function startOfWeek(timestamp: number, timeZone: string) {
    const parts = zonedParts(timestamp, timeZone);
    const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
    const monday = addDays(parts.year, parts.month, parts.day, -((weekday + 6) % 7));
    return boundaryOf(monday.year, monday.month, monday.day, resolveTimeZone(timeZone));
}

export function nextDayStart(timestamp: number, timeZone: string) {
    const parts = zonedParts(timestamp, timeZone);
    const next = addDays(parts.year, parts.month, parts.day, 1);
    return boundaryOf(next.year, next.month, next.day, resolveTimeZone(timeZone));
}

export function nextWeekStart(timestamp: number, timeZone: string) {
    const parts = zonedParts(timestamp, timeZone);
    const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
    const next = addDays(parts.year, parts.month, parts.day, 7 - ((weekday + 6) % 7));
    return boundaryOf(next.year, next.month, next.day, resolveTimeZone(timeZone));
}

export function isoWithOffset(timestamp: number, timeZone: string) {
    const zone = resolveTimeZone(timeZone);
    const parts = zonedParts(timestamp, zone);
    const offsetMinutes = Math.round(zoneOffsetMs(timestamp, zone) / 60_000);
    const sign = offsetMinutes >= 0 ? "+" : "-";
    const absolute = Math.abs(offsetMinutes);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

export function emptyQuotaLedger(): HostedQuotaLedger {
    return {
        counters: { dayStart: 0, weekStart: 0, clientDay: {}, clientWeek: {}, ipDay: {}, ipWeek: {} },
        events: [],
        nextEventId: 1,
    };
}

/** 跨天/跨周时清空对应维度的计数；写入方必须持有 ledger 的串行锁。 */
export function ensureQuotaWindows(ledger: HostedQuotaLedger, policy: HostedQuotaPolicy, now = Date.now()) {
    const timeZone = resolveTimeZone(policy.timezone);
    const dayStart = startOfDay(now, timeZone), weekStart = startOfWeek(now, timeZone);
    if (ledger.counters.dayStart !== dayStart) {
        ledger.counters.dayStart = dayStart;
        ledger.counters.clientDay = {};
        ledger.counters.ipDay = {};
    }
    if (ledger.counters.weekStart !== weekStart) {
        ledger.counters.weekStart = weekStart;
        ledger.counters.clientWeek = {};
        ledger.counters.ipWeek = {};
    }
    return { dayStart, weekStart };
}

function counter(map: Record<string, CapabilityCounter>, id: string) {
    return map[id] ?? {};
}

function add(map: Record<string, CapabilityCounter>, id: string, capability: HostedCapability, units: number) {
    const values = map[id] ?? (map[id] = {});
    values[capability] = Math.max(0, (values[capability] ?? 0) + units);
}

export function quotaStatusFor(ledger: HostedQuotaLedger, policy: HostedQuotaPolicy, clientId: string, now = Date.now(), exempt = false): HostedQuotaStatus {
    const timeZone = resolveTimeZone(policy.timezone);
    ensureQuotaWindows(ledger, policy, now);
    const capabilities = Object.fromEntries(hostedCapabilities.map((capability) => {
        const limits = policy.capabilities[capability];
        return [capability, {
            dailyUsed: counter(ledger.counters.clientDay, clientId)[capability] ?? 0,
            dailyLimit: limits.daily,
            weeklyUsed: counter(ledger.counters.clientWeek, clientId)[capability] ?? 0,
            weeklyLimit: limits.weekly,
        }];
    })) as HostedQuotaStatus["capabilities"];
    return {
        dailyResetAt: isoWithOffset(nextDayStart(now, timeZone), timeZone),
        weeklyResetAt: isoWithOffset(nextWeekStart(now, timeZone), timeZone),
        exempt,
        capabilities,
    };
}

export type QuotaReservationInput = {
    clientId: string;
    ip: string;
    fingerprint: string;
    capability: HostedCapability;
    model: string;
    endpoint: string;
    units: number;
};

export type QuotaReservation =
    | { ok: true; eventId: number; status: HostedQuotaStatus }
    | { ok: false; scope: "daily" | "weekly" | "ip_daily" | "ip_weekly"; limit: number; used: number; units: number; resetsAt: string };

function exceeds(used: number, limit: number, units: number) {
    return limit > 0 && used + units > limit;
}

export function reserveQuota(ledger: HostedQuotaLedger, policy: HostedQuotaPolicy, input: QuotaReservationInput, now = Date.now(), exempt = false): QuotaReservation {
    ensureQuotaWindows(ledger, policy, now);
    const { capability, clientId, ip } = input;
    const limits = policy.capabilities[capability];
    const units = Math.max(1, Math.min(15, Math.floor(input.units) || 1));
    if (!exempt) {
        const clientDay = counter(ledger.counters.clientDay, clientId)[capability] ?? 0;
        const clientWeek = counter(ledger.counters.clientWeek, clientId)[capability] ?? 0;
        const ipDay = counter(ledger.counters.ipDay, ip)[capability] ?? 0;
        const ipWeek = counter(ledger.counters.ipWeek, ip)[capability] ?? 0;
        const timeZone = resolveTimeZone(policy.timezone);
        if (exceeds(clientDay, limits.daily, units)) return { ok: false, scope: "daily", limit: limits.daily, used: clientDay, units, resetsAt: isoWithOffset(nextDayStart(now, timeZone), timeZone) };
        if (exceeds(clientWeek, limits.weekly, units)) return { ok: false, scope: "weekly", limit: limits.weekly, used: clientWeek, units, resetsAt: isoWithOffset(nextWeekStart(now, timeZone), timeZone) };
        if (exceeds(ipDay, limits.ipDaily, units)) return { ok: false, scope: "ip_daily", limit: limits.ipDaily, used: ipDay, units, resetsAt: isoWithOffset(nextDayStart(now, timeZone), timeZone) };
        if (exceeds(ipWeek, limits.ipWeekly, units)) return { ok: false, scope: "ip_weekly", limit: limits.ipWeekly, used: ipWeek, units, resetsAt: isoWithOffset(nextWeekStart(now, timeZone), timeZone) };
        add(ledger.counters.clientDay, clientId, capability, units);
        add(ledger.counters.clientWeek, clientId, capability, units);
        add(ledger.counters.ipDay, ip, capability, units);
        add(ledger.counters.ipWeek, ip, capability, units);
    }
    const event: HostedUsageEvent = {
        id: ledger.nextEventId++, clientId, ip, fingerprint: input.fingerprint, capability, model: input.model,
        endpoint: input.endpoint, units, state: "reserved", upstreamStatus: null, createdAt: now, settledAt: null,
    };
    ledger.events.push(event);
    if (ledger.events.length > MAX_EVENTS) {
        const index = ledger.events.findIndex((item) => item.state !== "reserved");
        if (index >= 0) ledger.events.splice(index, 1);
    }
    return { ok: true, eventId: event.id, status: quotaStatusFor(ledger, policy, clientId, now, exempt) };
}

/** 请求结束时结算；失败退款时会同步扣回计数，避免失败请求消耗额度。 */
export function settleQuota(ledger: HostedQuotaLedger, eventId: number, outcome: { success: boolean; upstreamStatus?: number | null; refund: boolean }, now = Date.now()) {
    const event = ledger.events.find((item) => item.id === eventId);
    if (!event || event.state !== "reserved") return null;
    event.state = outcome.success || !outcome.refund ? "committed" : "released";
    event.upstreamStatus = outcome.upstreamStatus ?? null;
    event.settledAt = now;
    if (event.state === "released") {
        add(ledger.counters.clientDay, event.clientId, event.capability, -event.units);
        add(ledger.counters.clientWeek, event.clientId, event.capability, -event.units);
        add(ledger.counters.ipDay, event.ip, event.capability, -event.units);
        add(ledger.counters.ipWeek, event.ip, event.capability, -event.units);
    }
    return event;
}

export function resetUsage(ledger: HostedQuotaLedger, scope: "client" | "ip" | "all", window: "daily" | "weekly" | "both", clientId?: string, capability?: HostedCapability) {
    let changed = 0;
    const clear = (map: Record<string, CapabilityCounter>, id?: string) => {
        const ids = id ? [id] : Object.keys(map);
        for (const key of ids) {
            if (!map[key]) continue;
            if (capability) {
                if (map[key][capability]) { delete map[key][capability]; changed += 1; }
            } else if (Object.keys(map[key]).length) {
                map[key] = {};
                changed += 1;
            }
        }
    };
    const counters = ledger.counters;
    if (scope !== "ip" && (window === "daily" || window === "both")) clear(counters.clientDay, clientId);
    if (scope !== "ip" && (window === "weekly" || window === "both")) clear(counters.clientWeek, clientId);
    if (scope !== "client" && (window === "daily" || window === "both")) clear(counters.ipDay);
    if (scope !== "client" && (window === "weekly" || window === "both")) clear(counters.ipWeek);
    return changed;
}

export function usageTotals(ledger: HostedQuotaLedger, since = 0, until = Date.now(), clientId?: string) {
    const byCapability = Object.fromEntries(hostedCapabilities.map((capability) => [capability, { requests: 0, units: 0 }])) as Record<HostedCapability, { requests: number; units: number }>;
    let requests = 0, units = 0;
    for (const event of ledger.events) {
        if (event.state === "released" || event.createdAt < since || event.createdAt > until) continue;
        if (clientId && event.clientId !== clientId) continue;
        byCapability[event.capability].requests += 1;
        byCapability[event.capability].units += event.units;
        requests += 1;
        units += event.units;
    }
    return { requests, units, byCapability };
}

export function usageEvents(ledger: HostedQuotaLedger, since = 0, limit = 200) {
    return ledger.events.filter((event) => event.createdAt >= since).slice(-Math.max(1, limit)).reverse();
}

export function cleanupUsageEvents(ledger: HostedQuotaLedger, retentionDays: number, now = Date.now()) {
    const cutoff = now - Math.max(1, retentionDays) * DAY_MS;
    const before = ledger.events.length;
    ledger.events = ledger.events.filter((event) => event.state === "reserved" || event.createdAt >= cutoff);
    return before - ledger.events.length;
}

export function hasQuotaLimits(policy: HostedQuotaPolicy, capability: HostedCapability) {
    const limits: HostedCapabilityLimits = policy.capabilities[capability];
    return limits.daily > 0 || limits.weekly > 0 || limits.ipDaily > 0 || limits.ipWeekly > 0;
}
