import { Hono } from "hono";
import type { AppEnv } from "../types";
import { requireAdmin, requireAuth } from "../auth";
import { USER_WITH_BADGE, getUser, type UserWithBadge } from "../db";
import { badgeJson, clampLimit, fail, hashPassword, medalJson, newFriendCode, newId, now, privateUser, publicUser, randomToken, readImage, readJson, str } from "../lib";
import { chatRoom, messageJson } from "./chat";

const admin = new Hono<AppEnv>();
admin.use("*", requireAuth(), requireAdmin);

admin.get("/stats", async (c) => {
  const dayAgo = now() - 24 * 3600 * 1000;
  const r = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM users) AS users,
            (SELECT COUNT(*) FROM users WHERE status = 'disabled') AS disabled_users,
            (SELECT COUNT(*) FROM users WHERE last_seen_at > ?1) AS active_24h,
            (SELECT COUNT(*) FROM users WHERE created_at > ?1) AS new_24h,
            (SELECT COUNT(*) FROM messages WHERE deleted = 0) AS messages,
            (SELECT COUNT(*) FROM messages WHERE created_at > ?1) AS messages_24h,
            (SELECT COUNT(*) FROM badges WHERE is_current = 1) AS badges,
            (SELECT COUNT(*) FROM collections) AS exchanges,
            (SELECT COUNT(*) FROM friendships) / 2 AS friendships,
            (SELECT COUNT(*) FROM medals) AS medals,
            (SELECT COUNT(*) FROM user_medals) AS medals_awarded`,
  )
    .bind(dayAgo)
    .first<Record<string, number>>();
  return c.json({ stats: r });
});

// ---------- Users ----------
admin.get("/users", async (c) => {
  const q = (c.req.query("q") || "").trim();
  const limit = clampLimit(c.req.query("limit"), 50, 200);
  const offset = Math.max(0, Number(c.req.query("cursor")) || 0);
  const where = q ? "WHERE u.username LIKE ?1 OR u.display_name LIKE ?1 OR u.email LIKE ?1" : "";
  const stmt = c.env.DB.prepare(`${USER_WITH_BADGE} ${where} ORDER BY u.created_at DESC LIMIT ${limit + 1} OFFSET ${offset}`);
  const { results } = await (q ? stmt.bind(`%${q}%`) : stmt).all<UserWithBadge>();
  return c.json({
    items: results.slice(0, limit).map(privateUser),
    nextCursor: results.length > limit ? String(offset + limit) : null,
  });
});

admin.patch("/users/:id", async (c) => {
  const id = c.req.param("id");
  const body = await readJson(c.req.raw);
  const target = await getUser(c.env, id);
  if (!target) fail(404, "not_found", "User not found");
  const role = body.role ?? target.role;
  const status = body.status ?? target.status;
  if (role !== "admin" && role !== "member") fail(422, "validation_error", "role must be admin or member");
  if (status !== "active" && status !== "disabled") fail(422, "validation_error", "status must be active or disabled");
  if (id === c.get("user").id && (role !== "admin" || status !== "active")) fail(422, "self_demote", "You cannot demote or disable yourself");
  const displayName = body.displayName !== undefined ? str(body.displayName, "displayName", { min: 1, max: 40 }) : target.display_name;
  const bio = body.bio !== undefined ? str(body.bio, "bio", { max: 280, optional: true }) : target.bio;
  const stmts = [c.env.DB.prepare("UPDATE users SET role = ?, status = ?, display_name = ?, bio = ? WHERE id = ?").bind(role, status, displayName, bio, id)];
  if (status === "disabled") stmts.push(c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id));
  await c.env.DB.batch(stmts);
  if (status === "disabled") c.executionCtx.waitUntil(chatRoom(c.env).kick(id));
  return c.json({ user: privateUser((await getUser(c.env, id))!) });
});

admin.post("/users/:id/reset-password", async (c) => {
  const id = c.req.param("id");
  if (!(await getUser(c.env, id))) fail(404, "not_found", "User not found");
  const temp = randomToken(9);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(temp), id),
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id),
  ]);
  return c.json({ temporaryPassword: temp });
});

admin.post("/users/:id/rotate-friend-code", async (c) => {
  const code = newFriendCode();
  await c.env.DB.prepare("UPDATE users SET friend_code = ? WHERE id = ?").bind(code, c.req.param("id")).run();
  return c.json({ code });
});

admin.delete("/users/:id", async (c) => {
  const id = c.req.param("id");
  if (id === c.get("user").id) fail(422, "self_delete", "You cannot delete yourself");
  await c.env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id).run();
  c.executionCtx.waitUntil(chatRoom(c.env).kick(id));
  return c.json({ ok: true });
});

// ---------- Badges ----------
admin.get("/badges", async (c) => {
  const limit = clampLimit(c.req.query("limit"), 100, 200);
  const offset = Math.max(0, Number(c.req.query("cursor")) || 0);
  const scope = c.req.query("scope") === "all" ? "" : "WHERE b.is_current = 1";
  const { results } = await c.env.DB.prepare(
    `SELECT b.id, b.owner_id, b.name, b.description, b.created_at, b.is_current, b.hidden,
            u.username, u.display_name, u.role, u.bio, u.created_at AS user_created_at,
            (SELECT COUNT(*) FROM collections c WHERE c.badge_id = b.id) AS collected_count
       FROM badges b JOIN users u ON u.id = b.owner_id ${scope}
      ORDER BY b.created_at DESC LIMIT ${limit + 1} OFFSET ${offset}`,
  ).all<any>();
  return c.json({
    items: results.slice(0, limit).map((r) => ({
      badge: badgeJson(r),
      collectedCount: r.collected_count,
      owner: publicUser({ id: r.owner_id, username: r.username, display_name: r.display_name, role: r.role, bio: r.bio, created_at: r.user_created_at }),
    })),
    nextCursor: results.length > limit ? String(offset + limit) : null,
  });
});

admin.patch("/badges/:id", async (c) => {
  const body = await readJson(c.req.raw);
  if (typeof body.hidden !== "boolean") fail(422, "validation_error", "hidden must be a boolean");
  const r = await c.env.DB.prepare("UPDATE badges SET hidden = ? WHERE id = ?").bind(body.hidden ? 1 : 0, c.req.param("id")).run();
  if (!r.meta.changes) fail(404, "not_found", "Badge not found");
  return c.json({ ok: true });
});

admin.delete("/badges/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM badges WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ ok: true });
});

// ---------- Chat moderation ----------
admin.get("/messages", async (c) => {
  const limit = clampLimit(c.req.query("limit"), 100, 200);
  const q = (c.req.query("q") || "").trim();
  const before = Number(c.req.query("before")) || 0;
  const conds = [] as string[];
  const binds = [] as unknown[];
  if (q) {
    conds.push("m.content LIKE ?");
    binds.push(`%${q}%`);
  }
  if (before > 0) {
    conds.push("m.id < ?");
    binds.push(before);
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const { results } = await c.env.DB.prepare(
    `SELECT m.id, m.content, m.client_id, m.created_at, m.user_id, m.deleted,
            u.username, u.display_name, u.role, u.bio, u.created_at AS user_created_at, NULL AS badge_id
       FROM messages m JOIN users u ON u.id = m.user_id ${where} ORDER BY m.id DESC LIMIT ${limit}`,
  )
    .bind(...binds)
    .all<any>();
  return c.json({ items: results.map((r) => ({ ...messageJson(r), deleted: !!r.deleted })), hasMore: results.length === limit });
});

admin.delete("/messages/:id", async (c) => {
  const id = Number(c.req.param("id"));
  await c.env.DB.prepare("UPDATE messages SET deleted = 1 WHERE id = ?").bind(id).run();
  c.executionCtx.waitUntil(chatRoom(c.env).broadcast({ type: "message_deleted", id }));
  return c.json({ ok: true });
});

/** Post a system announcement into the group chat as the current admin. */
admin.post("/announce", async (c) => {
  const body = await readJson(c.req.raw);
  const content = str(body.content, "content", { min: 1, max: 2000 });
  const row = await c.env.DB.prepare("INSERT INTO messages (user_id, content, created_at) VALUES (?, ?, ?) RETURNING id")
    .bind(c.get("user").id, `📢 ${content}`, now())
    .first<{ id: number }>();
  const u = c.get("user");
  const message = messageJson({ id: row!.id, content: `📢 ${content}`, created_at: now(), user_id: u.id, username: u.username, display_name: u.display_name, role: u.role, bio: u.bio, user_created_at: u.created_at });
  c.executionCtx.waitUntil(chatRoom(c.env).broadcast({ type: "message", message }));
  return c.json({ message }, 201);
});

// ---------- Official medals ----------
admin.post("/medals", async (c) => {
  const form = await c.req.formData().catch(() => fail(400, "invalid_form", "Expected multipart/form-data"));
  const name = str(form.get("name"), "name", { min: 1, max: 40 });
  const description = str(form.get("description"), "description", { max: 200, optional: true });
  const img = await readImage(form.get("image"));
  const id = newId();
  const t = now();
  await c.env.DB.prepare("INSERT INTO medals (id, name, description, mime, image, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, name, description, img.mime, img.bytes, t)
    .run();
  return c.json({ medal: medalJson({ id, name, description, created_at: t }) }, 201);
});

admin.patch("/medals/:id", async (c) => {
  const body = await readJson(c.req.raw);
  const id = c.req.param("id");
  const m = await c.env.DB.prepare("SELECT id, name, description, created_at FROM medals WHERE id = ?").bind(id).first<any>();
  if (!m) fail(404, "not_found", "Medal not found");
  const name = body.name !== undefined ? str(body.name, "name", { min: 1, max: 40 }) : m.name;
  const description = body.description !== undefined ? str(body.description, "description", { max: 200, optional: true }) : m.description;
  await c.env.DB.prepare("UPDATE medals SET name = ?, description = ? WHERE id = ?").bind(name, description, id).run();
  return c.json({ medal: medalJson({ ...m, name, description }) });
});

admin.delete("/medals/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM medals WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ ok: true });
});

admin.post("/medals/:id/award", async (c) => {
  const body = await readJson(c.req.raw);
  const medalId = c.req.param("id");
  const userIds = Array.isArray(body.userIds) ? body.userIds : [body.userId];
  if (!userIds.length || userIds.some((x) => typeof x !== "string" || !x)) fail(422, "validation_error", "userId or userIds is required");
  const note = str(body.note, "note", { max: 200, optional: true });
  if (!(await c.env.DB.prepare("SELECT 1 FROM medals WHERE id = ?").bind(medalId).first())) fail(404, "not_found", "Medal not found");
  const t = now();
  const res = await c.env.DB.batch(
    (userIds as string[]).map((uid) =>
      c.env.DB.prepare("INSERT OR IGNORE INTO user_medals (user_id, medal_id, awarded_by, note, awarded_at) SELECT id, ?, ?, ?, ? FROM users WHERE id = ?").bind(
        medalId,
        c.get("user").id,
        note,
        t,
        uid,
      ),
    ),
  );
  return c.json({ awarded: res.reduce((n, r) => n + (r.meta.changes || 0), 0) });
});

admin.delete("/medals/:id/award/:userId", async (c) => {
  await c.env.DB.prepare("DELETE FROM user_medals WHERE medal_id = ? AND user_id = ?").bind(c.req.param("id"), c.req.param("userId")).run();
  return c.json({ ok: true });
});

export default admin;
