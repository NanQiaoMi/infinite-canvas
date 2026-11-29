import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { HttpError } from "./http.js";

const SCRYPT_OPTIONS = { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const AES_AAD = Buffer.from("infinite-canvas-hosted-v1");

export function sha256(value: string) {
    return createHash("sha256").update(value).digest("hex");
}

export function randomToken(bytes = 32) {
    return randomBytes(bytes).toString("base64url");
}

/** Cookie 使用 `<payload>.<hmac>`，payload 为 base64url，无需额外转义。 */
export function signValue(secret: string, value: string) {
    const payload = Buffer.from(value).toString("base64url");
    return `${payload}.${hmac(secret, payload)}`;
}

export function verifySignedValue(secret: string, token: string | undefined | null) {
    if (!token) return null;
    const index = token.lastIndexOf(".");
    if (index <= 0) return null;
    const payload = token.slice(0, index), signature = token.slice(index + 1);
    const expected = hmac(secret, payload);
    const a = Buffer.from(signature), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try { return Buffer.from(payload, "base64url").toString("utf8"); }
    catch { return null; }
}

function hmac(secret: string, value: string) {
    return createHmac("sha256", secret).update(value).digest("base64url");
}

export function hashPassword(secret: string) {
    const salt = randomBytes(16);
    const hash = scryptSync(secret, salt, 64, SCRYPT_OPTIONS);
    return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export function verifyPassword(secret: string, stored: string) {
    const [scheme, salt, expected] = stored.split("$");
    if (scheme !== "scrypt" || !salt || !expected) return false;
    try {
        const actual = scryptSync(secret, Buffer.from(salt, "base64url"), 64, SCRYPT_OPTIONS);
        const target = Buffer.from(expected, "base64url");
        return actual.length === target.length && timingSafeEqual(actual, target);
    } catch {
        return false;
    }
}

export function encryptSecret(key: Buffer, value: string) {
    if (!value) return "";
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(AES_AAD);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptSecret(key: Buffer, value: string) {
    if (!value) return "";
    const [version, iv, tag, encrypted] = value.split(".");
    if (version !== "v1" || !iv || !tag || !encrypted) throw new Error("CHANNEL_KEY_INVALID");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    decipher.setAAD(AES_AAD);
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
}

/** 固定窗口限流；单进程内存实现，够挡住暴力登录和单客户端刷接口。 */
export class RateLimiter {
    private buckets = new Map<string, { count: number; resetAt: number }>();
    constructor(private readonly windowMs: number, private readonly limit: number) {}

    take(key: string, now = Date.now()) {
        const bucket = this.buckets.get(key);
        if (!bucket || bucket.resetAt <= now) {
            this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
            return true;
        }
        if (bucket.count >= this.limit) return false;
        bucket.count += 1;
        return true;
    }

    clear() {
        this.buckets.clear();
    }
}

const localHostnames = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]", "host.docker.internal"]);
const privateHostSuffixes = [".localhost", ".local", ".internal", ".localdomain"];

export function isLocalHostname(hostname: string) {
    const value = hostname.toLowerCase();
    return localHostnames.has(value) || privateHostSuffixes.some((suffix) => value.endsWith(suffix));
}

export function isPrivateIp(ip: string): boolean {
    const value = ip.toLowerCase().replace(/^\[|\]$/g, "");
    if (value === "::1" || value === "::") return true;
    if (value.includes(":")) {
        if (/^f[cd][0-9a-f]{2}:/.test(value)) return true;
        if (/^fe[89ab][0-9a-f]:/.test(value)) return true;
        const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
        return mapped ? isPrivateIp(mapped[1]) : false;
    }
    const parts = value.split(".").map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
    const [a, b] = parts;
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
        || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
        || a >= 224;
}

export function isPrivateHostname(hostname: string) {
    return isLocalHostname(hostname) || isPrivateIp(hostname);
}

/** 媒体中转只允许公网 http(s)，避免被上游响应诱导访问内网服务。 */
export function assertPublicHost(hostname: string) {
    if (!hostname || isPrivateHostname(hostname)) throw new HttpError(400, "不允许访问内网地址。");
}

export function normalizeBaseUrl(input: string) {
    const text = input.trim();
    if (!text) throw new HttpError(400, "渠道地址不能为空。");
    let url: URL;
    try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`); }
    catch { throw new HttpError(400, "渠道地址格式不正确。"); }
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new HttpError(400, "渠道地址必须以 http:// 或 https:// 开头。");
    if (url.username || url.href.slice(url.protocol.length + 2).split(/[/?#]/, 1)[0].includes("@")) throw new HttpError(400, "渠道地址不能包含用户名或密码。");
    if (url.search || url.hash) throw new HttpError(400, "渠道地址不能包含查询参数或锚点。");
    return url.toString().replace(/\/+$/, "");
}

export function isUrlUnderBase(target: URL, base: string) {
    let baseUrl: URL;
    try { baseUrl = new URL(base); }
    catch { return false; }
    if (target.origin !== baseUrl.origin) return false;
    const basePath = baseUrl.pathname.replace(/\/+$/, "");
    return !basePath || target.pathname === basePath || target.pathname.startsWith(`${basePath}/`);
}

const runningInDocker = existsSync("/.dockerenv") || /docker|containerd/i.test(process.env.container ?? "");

/** Docker 内的上游渠道常把 localhost 指向宿主机；与 fork 的行为保持一致。 */
export function rewriteUrlForDocker(url: URL) {
    if (!runningInDocker || !isLocalHostname(url.hostname)) return url;
    const next = new URL(url);
    next.hostname = "host.docker.internal";
    return next;
}
