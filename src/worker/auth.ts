import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AppEnv, Env, UserRow } from "./types";
import { fail, now, randomToken, sha256Hex } from "./lib";

export const SESSION_COOKIE = "scc_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export async function createSession(c: Context<AppEnv>, user: UserRow, client: "web" | "app") {
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const created = now();
  const expires = created + SESSION_TTL_MS;
  await c.env.DB.prepare(
    "INSERT INTO sessions (id, user_id, client, user_agent, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, user.id, client, c.req.header("user-agent")?.slice(0, 200) ?? null, created, expires)
    .run();
  if (client === "web") {
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      secure: new URL(c.req.url).protocol === "https:",
      sameSite: "Lax",
      path: "/",
      maxAge: SESSION_TTL_MS / 1000,
    });
  }
  return { token, expiresAt: expires };
}

export function clearSessionCookie(c: Context<AppEnv>) {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

/** Extracts the raw token from `Authorization: Bearer`, the session cookie, or `?token=` (WebSocket only). */
function extractToken(c: Context<AppEnv>, allowQuery: boolean): { token: string | null; viaCookie: boolean } {
  const auth = c.req.header("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return { token: auth.slice(7).trim(), viaCookie: false };
  const cookie = getCookie(c, SESSION_COOKIE);
  if (cookie) return { token: cookie, viaCookie: true };
  if (allowQuery) {
    const q = c.req.query("token");
    if (q) return { token: q, viaCookie: false };
  }
  return { token: null, viaCookie: false };
}

export async function resolveUser(env: Env, token: string): Promise<{ user: UserRow; sessionId: string } | null> {
  const sessionId = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?`,
  )
    .bind(sessionId, now())
    .first<UserRow>();
  if (!row) return null;
  return { user: row, sessionId };
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function requireAuth(opts: { allowQueryToken?: boolean } = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const { token, viaCookie } = extractToken(c, !!opts.allowQueryToken);
    if (!token) fail(401, "unauthorized", "Login required");
    // CSRF protection for cookie based sessions: state changing requests must come from our own origin.
    if (viaCookie && !SAFE_METHODS.has(c.req.method)) {
      const origin = c.req.header("origin");
      if (origin && origin !== new URL(c.req.url).origin) fail(403, "bad_origin", "Cross-origin request rejected");
    }
    const found = await resolveUser(c.env, token);
    if (!found) fail(401, "unauthorized", "Session expired or invalid");
    if (found.user.status !== "active") fail(403, "account_disabled", "This account has been disabled");
    c.set("user", found.user);
    c.set("sessionId", found.sessionId);
    // Touch last_seen at most once a minute.
    if (!found.user.last_seen_at || now() - found.user.last_seen_at > 60_000) {
      c.executionCtx.waitUntil(
        c.env.DB.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").bind(now(), found.user.id).run(),
      );
    }
    await next();
  };
}

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("user").role !== "admin") fail(403, "forbidden", "Admin only");
  await next();
};
