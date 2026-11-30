import { Hono } from "hono";
import type { AppEnv } from "../types";
import { requireAuth } from "../auth";
import { USER_WITH_BADGE, areFriends, getCollection, getMedalsOf, getUser, type UserWithBadge } from "../db";
import { badgeJson, clampLimit, fail, imageResponse, medalJson, publicUser } from "../lib";

const community = new Hono<AppEnv>();

// ---- Public image endpoints (ids are random and immutable, so they are safe to cache publicly) ----
community.get("/badges/:id/image", async (c) => {
  const row = await c.env.DB.prepare("SELECT mime, image FROM badges WHERE id = ?").bind(c.req.param("id")).first<any>();
  if (!row) fail(404, "not_found", "Badge not found");
  return imageResponse(row);
});

community.get("/medals/:id/image", async (c) => {
  const row = await c.env.DB.prepare("SELECT mime, image FROM medals WHERE id = ?").bind(c.req.param("id")).first<any>();
  if (!row) fail(404, "not_found", "Medal not found");
  return imageResponse(row);
});

// ---- Everything else requires login ----
const authed = requireAuth();
for (const p of ["/users", "/users/*", "/badges", "/medals", "/medals/*"]) {
  community.use(p, async (c, next) => {
    if (c.get("user")) return next(); // already authenticated by an earlier matching pattern
    if (c.req.method === "GET" && /\/(badges|medals)\/[^/]+\/image$/.test(c.req.path)) return next();
    return authed(c, next);
  });
}

/** Opaque cursor = numeric offset. */
function page(cursor: string | undefined) {
  const n = Number(cursor);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

community.get("/users", async (c) => {
  const q = (c.req.query("q") || "").trim();
  const limit = clampLimit(c.req.query("limit"));
  const offset = page(c.req.query("cursor"));
  const where = q ? "WHERE u.status = 'active' AND (u.username LIKE ?1 OR u.display_name LIKE ?1)" : "WHERE u.status = 'active'";
  const stmt = c.env.DB.prepare(`${USER_WITH_BADGE} ${where} ORDER BY u.created_at ASC LIMIT ${limit + 1} OFFSET ${offset}`);
  const { results } = await (q ? stmt.bind(`%${q}%`) : stmt).all<UserWithBadge>();
  const more = results.length > limit;
  return c.json({ items: results.slice(0, limit).map(publicUser), nextCursor: more ? String(offset + limit) : null });
});

community.get("/users/:id", async (c) => {
  const id = c.req.param("id");
  const user = await getUser(c.env, id);
  if (!user || user.status !== "active") fail(404, "not_found", "User not found");
  const me = c.get("user").id;
  const [isFriend, medals, counts] = await Promise.all([
    me === id ? Promise.resolve(false) : areFriends(c.env, me, id),
    getMedalsOf(c.env, id),
    c.env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM friendships WHERE user_id = ?1) AS friends,
              (SELECT COUNT(*) FROM collections WHERE owner_id = ?1) AS collected`,
    )
      .bind(id)
      .first<{ friends: number; collected: number }>(),
  ]);
  return c.json({
    user: publicUser(user),
    isMe: me === id,
    isFriend,
    stats: { friends: counts?.friends ?? 0, collectedBadges: counts?.collected ?? 0, medals: medals.length },
    medals,
  });
});

community.get("/users/:id/collection", async (c) => c.json({ items: await getCollection(c.env, c.req.param("id")) }));
community.get("/users/:id/medals", async (c) => c.json({ items: await getMedalsOf(c.env, c.req.param("id")) }));

/** Badge wall: every member's current badge, plus how many people collected it. */
community.get("/badges", async (c) => {
  const limit = clampLimit(c.req.query("limit"), 60, 200);
  const offset = page(c.req.query("cursor"));
  const { results } = await c.env.DB.prepare(
    `SELECT b.id, b.owner_id, b.name, b.description, b.created_at,
            u.username, u.display_name, u.role, u.bio, u.created_at AS user_created_at,
            (SELECT COUNT(*) FROM collections c WHERE c.badge_id = b.id) AS collected_count
       FROM badges b JOIN users u ON u.id = b.owner_id
      WHERE b.is_current = 1 AND b.hidden = 0 AND u.status = 'active'
      ORDER BY b.created_at DESC LIMIT ${limit + 1} OFFSET ${offset}`,
  ).all<any>();
  const more = results.length > limit;
  return c.json({
    items: results.slice(0, limit).map((r) => ({
      badge: badgeJson(r),
      collectedCount: r.collected_count,
      owner: publicUser({ id: r.owner_id, username: r.username, display_name: r.display_name, role: r.role, bio: r.bio, created_at: r.user_created_at, badge_id: r.id }),
    })),
    nextCursor: more ? String(offset + limit) : null,
  });
});

/** Official medals and how many members hold each one. */
community.get("/medals", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT m.id, m.name, m.description, m.created_at, (SELECT COUNT(*) FROM user_medals um WHERE um.medal_id = m.id) AS holders
       FROM medals m ORDER BY m.created_at DESC`,
  ).all<any>();
  return c.json({ items: results.map((r) => ({ medal: medalJson(r), holders: r.holders })) });
});

community.get("/medals/:id", async (c) => {
  const id = c.req.param("id");
  const medal = await c.env.DB.prepare("SELECT id, name, description, created_at FROM medals WHERE id = ?").bind(id).first<any>();
  if (!medal) fail(404, "not_found", "Medal not found");
  const { results } = await c.env.DB.prepare(
    `${USER_WITH_BADGE} JOIN user_medals um ON um.user_id = u.id WHERE um.medal_id = ? ORDER BY um.awarded_at DESC`,
  )
    .bind(id)
    .all<UserWithBadge>();
  return c.json({ medal: medalJson(medal), holders: results.map(publicUser) });
});

export default community;
