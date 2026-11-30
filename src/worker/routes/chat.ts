import { Hono } from "hono";
import type { AppEnv, Env } from "../types";
import { requireAuth } from "../auth";
import { clampLimit, fail, now, publicUser, readJson, str } from "../lib";

export const chatRoom = (env: Env) => env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName("global"));

const MESSAGE_SELECT = `SELECT m.id, m.content, m.client_id, m.created_at, m.user_id,
  u.username, u.display_name, u.role, u.bio, u.created_at AS user_created_at,
  (SELECT b.id FROM badges b WHERE b.owner_id = u.id AND b.is_current = 1 AND b.hidden = 0) AS badge_id
  FROM messages m JOIN users u ON u.id = m.user_id`;

export function messageJson(r: any) {
  return {
    id: r.id,
    content: r.content,
    clientId: r.client_id ?? null,
    createdAt: r.created_at,
    user: publicUser({ id: r.user_id, username: r.username, display_name: r.display_name, role: r.role, bio: r.bio, created_at: r.user_created_at, badge_id: r.badge_id }),
  };
}

const chat = new Hono<AppEnv>();

/** WebSocket for realtime events. Browsers authenticate with the cookie; native apps may pass ?token=. */
chat.get("/ws", requireAuth({ allowQueryToken: true }), async (c) => {
  if (c.req.header("upgrade") !== "websocket") fail(400, "upgrade_required", "Expected a WebSocket upgrade");
  const headers = new Headers(c.req.raw.headers);
  headers.set("x-user-id", c.get("user").id);
  return chatRoom(c.env).fetch(new Request(c.req.url, { headers }));
});

chat.use("/messages", requireAuth());
chat.use("/messages/*", requireAuth());

/** History, newest last. Pass `before=<id>` to page backwards. */
chat.get("/messages", async (c) => {
  const limit = clampLimit(c.req.query("limit"), 50, 100);
  const before = Number(c.req.query("before"));
  const after = Number(c.req.query("after"));
  let stmt: D1PreparedStatement;
  if (Number.isFinite(after) && after > 0) {
    stmt = c.env.DB.prepare(`${MESSAGE_SELECT} WHERE m.deleted = 0 AND m.id > ? ORDER BY m.id ASC LIMIT ?`).bind(after, limit);
  } else if (Number.isFinite(before) && before > 0) {
    stmt = c.env.DB.prepare(`${MESSAGE_SELECT} WHERE m.deleted = 0 AND m.id < ? ORDER BY m.id DESC LIMIT ?`).bind(before, limit);
  } else {
    stmt = c.env.DB.prepare(`${MESSAGE_SELECT} WHERE m.deleted = 0 ORDER BY m.id DESC LIMIT ?`).bind(limit);
  }
  const { results } = await stmt.all();
  const items = results.map(messageJson);
  if (!(after > 0)) items.reverse();
  return c.json({ items, hasMore: results.length === limit });
});

chat.post("/messages", async (c) => {
  const body = await readJson(c.req.raw);
  const content = str(body.content, "content", { min: 1, max: 2000 });
  const clientId = str(body.clientId, "clientId", { max: 64, optional: true }) || null;
  const u = c.get("user");
  const row = await c.env.DB.prepare(
    "INSERT INTO messages (user_id, content, client_id, created_at) VALUES (?, ?, ?, ?) RETURNING id",
  )
    .bind(u.id, content, clientId, now())
    .first<{ id: number }>();
  const full = await c.env.DB.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).bind(row!.id).first();
  const message = messageJson(full);
  c.executionCtx.waitUntil(chatRoom(c.env).broadcast({ type: "message", message }));
  return c.json({ message }, 201);
});

chat.delete("/messages/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const u = c.get("user");
  const msg = await c.env.DB.prepare("SELECT user_id FROM messages WHERE id = ? AND deleted = 0").bind(id).first<{ user_id: string }>();
  if (!msg) fail(404, "not_found", "Message not found");
  if (msg.user_id !== u.id && u.role !== "admin") fail(403, "forbidden", "You can only delete your own messages");
  await c.env.DB.prepare("UPDATE messages SET deleted = 1 WHERE id = ?").bind(id).run();
  c.executionCtx.waitUntil(chatRoom(c.env).broadcast({ type: "message_deleted", id }));
  return c.json({ ok: true });
});

export default chat;
