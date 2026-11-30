import { Hono } from "hono";
import type { AppEnv, Env, UserRow } from "../types";
import { clearSessionCookie, createSession, requireAuth } from "../auth";
import { fail, hashPassword, newFriendCode, newId, now, privateUser, readJson, str, verifyPassword } from "../lib";

export const USERNAME_RE = /^[a-zA-Z0-9_]{3,24}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isConfiguredAdmin(env: Env, username: string) {
  return (env.ADMIN_USERNAMES || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .includes(username.toLowerCase());
}

function clientOf(body: Record<string, unknown>): "web" | "app" {
  return body.client === "app" ? "app" : "web";
}

const auth = new Hono<AppEnv>();

auth.post("/register", async (c) => {
  const body = await readJson(c.req.raw);
  const username = str(body.username, "username", { min: 3, max: 24, pattern: USERNAME_RE });
  const password = str(body.password, "password", { min: 8, max: 128 });
  const displayName = str(body.displayName, "displayName", { max: 40, optional: true }) || username;
  const email = str(body.email, "email", { max: 120, optional: true, pattern: EMAIL_RE }) || null;

  const exists = await c.env.DB.prepare("SELECT 1 FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?)")
    .bind(username, email)
    .first();
  if (exists) fail(409, "already_exists", "Username or email is already taken");

  const id = newId();
  const forceAdmin = isConfiguredAdmin(c.env, username) ? 1 : 0;
  // The very first account becomes admin automatically.
  await c.env.DB.prepare(
    `INSERT INTO users (id, username, display_name, email, password_hash, role, friend_code, created_at)
     VALUES (?, ?, ?, ?, ?, CASE WHEN ? = 1 OR (SELECT COUNT(*) FROM users) = 0 THEN 'admin' ELSE 'member' END, ?, ?)`,
  )
    .bind(id, username, displayName, email, await hashPassword(password), forceAdmin, newFriendCode(), now())
    .run();

  const user = (await c.env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRow>())!;
  const session = await createSession(c, user, clientOf(body));
  return c.json({ token: session.token, expiresAt: session.expiresAt, user: privateUser(user) }, 201);
});

auth.post("/login", async (c) => {
  const body = await readJson(c.req.raw);
  const login = str(body.login ?? body.username, "login", { max: 120 });
  const password = str(body.password, "password", { max: 128 });
  let user = await c.env.DB.prepare("SELECT * FROM users WHERE username = ? OR email = ?")
    .bind(login, login)
    .first<UserRow>();
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    fail(401, "invalid_credentials", "Wrong username or password");
  }
  if (user.status !== "active") fail(403, "account_disabled", "This account has been disabled");
  if (user.role !== "admin" && isConfiguredAdmin(c.env, user.username)) {
    await c.env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?").bind(user.id).run();
    user = { ...user, role: "admin" };
  }
  const session = await createSession(c, user, clientOf(body));
  return c.json({ token: session.token, expiresAt: session.expiresAt, user: privateUser(user) });
});

auth.post("/logout", requireAuth(), async (c) => {
  await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(c.get("sessionId")).run();
  clearSessionCookie(c);
  return c.json({ ok: true });
});

export default auth;
