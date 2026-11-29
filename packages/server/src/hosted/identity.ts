import type { HostedConfig } from "./config.js";
import { parseCookies, serializeCookie } from "./http.js";
import { signValue, verifySignedValue } from "./security.js";
import type { RegisterClientInput, HostedStore } from "./store.js";
import type { HostedClient } from "./types.js";

export const CLIENT_COOKIE = "ic_client";
export const ADMIN_COOKIE = "ic_admin";
const CLIENT_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

export function clientIdFromCookie(cookieHeader: string | null | undefined, config: HostedConfig) {
    return verifySignedValue(config.sessionSecret, parseCookies(cookieHeader)[CLIENT_COOKIE]);
}

export function clientCookie(id: string, config: HostedConfig, secure: boolean) {
    return serializeCookie(CLIENT_COOKIE, signValue(config.sessionSecret, id), {
        maxAge: CLIENT_COOKIE_MAX_AGE, secure, sameSite: "Lax",
    });
}

export function adminCookie(token: string, config: HostedConfig, secure: boolean) {
    return serializeCookie(ADMIN_COOKIE, signValue(config.sessionSecret, token), {
        maxAge: 12 * 60 * 60, secure, sameSite: "Strict",
    });
}

export function clearAdminCookie(config: HostedConfig) {
    return serializeCookie(ADMIN_COOKIE, "", { maxAge: 0, httpOnly: true, sameSite: "Strict" });
}

export function adminTokenFromCookie(cookieHeader: string | null | undefined, config: HostedConfig) {
    return verifySignedValue(config.sessionSecret, parseCookies(cookieHeader)[ADMIN_COOKIE]);
}

/** 访客身份：优先沿用签名 Cookie；没有时按浏览器指纹合并，仍找不到就新建。 */
export async function identifyClient(store: HostedStore, config: HostedConfig, cookieHeader: string | null | undefined, input: Omit<RegisterClientInput, "cookieId">) {
    const cookieId = clientIdFromCookie(cookieHeader, config);
    const client = await store.registerClient({ ...input, cookieId: cookieId ?? undefined });
    return client;
}

export async function clientFromCookie(store: HostedStore, config: HostedConfig, cookieHeader: string | null | undefined): Promise<HostedClient | null> {
    const id = clientIdFromCookie(cookieHeader, config);
    if (!id) return null;
    return store.client(id);
}

export async function adminSessionFromCookie(store: HostedStore, config: HostedConfig, cookieHeader: string | null | undefined) {
    const token = adminTokenFromCookie(cookieHeader, config);
    if (!token) return null;
    const session = await store.adminSession(token);
    return session ? { token, session } : null;
}
